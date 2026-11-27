// The local mission-board server: node:http only, bound to 127.0.0.1.
//   node app/server.mjs [--data <dir>] [--port 4173]

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cp from 'node:child_process';
import crypto from 'node:crypto';
import { readState, readLog, applyChanges, undoLast, attachMail, resolveDataDir } from './lib/store.mjs';
import { parseChangeText } from './lib/changes.mjs';
import { ID_PATTERN, localDate } from './lib/format.mjs';
import { MAIL_FILE_LIMIT } from './lib/mailfile.mjs';
import { readPasswordFile, verifyPassword, PASSWORD_FILE } from './lib/password.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');
const LIB_DIR = path.join(HERE, 'lib');
// The only library files the board loads in the browser.
const BROWSER_LIB = new Set(['history.mjs', 'format.mjs']);
const HOST = '127.0.0.1';
const BODY_LIMIT = 2 * 1024 * 1024;
const LOG_LIMIT = 50;
const DEBOUNCE_MS = 200;
const KEEPALIVE_MS = 25000;
const POLL_MS = 1000;
const WRONG_PASSWORD_MS = 1000;
const COOKIE = 'board_session';
// What anyone may fetch without logging in: the login page and the two files it uses.
const LOGIN_ASSETS = new Set(['/login', '/login.js', '/board.css']);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': buf.length, ...headers });
  res.end(buf);
}
const sendJson = (res, status, obj) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });
const sendError = (res, status, message) => sendJson(res, status, { ok: false, error: message });

// A path segment from the URL: decoded once, and nothing that could climb out of a folder.
function cleanSegment(raw) {
  let s;
  try { s = decodeURIComponent(raw); } catch { throw new HttpError(400, 'That address is not valid.'); }
  if (!s || s === '.' || s === '..' || /[\\/\0<>:"|?*\u0001-\u001f]/.test(s)) throw new HttpError(400, 'That address is not valid.');
  return s;
}

function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function realInside(parent, file) {
  const [p, f] = await Promise.all([fsp.realpath(parent), fsp.realpath(file)]);
  return inside(p, f) ? f : null;
}

async function serveFile(res, dir, segments, { download }) {
  const abs = path.join(dir, ...segments);
  if (!inside(dir, abs)) throw new HttpError(400, 'That address is not valid.');
  let real;
  try {
    real = await realInside(dir, abs);
    if (!real || !(await fsp.stat(real)).isFile()) throw new HttpError(404, 'Not found.');
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(404, 'Not found.');
  }
  const body = await fsp.readFile(real);
  const name = segments[segments.length - 1];
  const headers = { 'Content-Type': download ? 'application/octet-stream' : (TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream') };
  if (download) {
    const ascii = name.replace(/[^\x20-\x7e]|["%;\\]/g, '_');
    headers['Content-Disposition'] = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  }
  send(res, 200, body, headers);
}

function readBytes(req, limit = BODY_LIMIT, tooLarge = 'The request is too large (the limit is 2 MB).') {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (declared > limit) { req.resume(); reject(new HttpError(400, tooLarge)); return; }
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (c) => {
      if (failed) return;
      size += c.length;
      if (size > limit) { failed = true; chunks.length = 0; reject(new HttpError(400, tooLarge)); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!failed) resolve(Buffer.concat(chunks)); });
    req.on('error', (e) => { if (!failed) reject(e); });
  });
}
const readBody = async (req) => (await readBytes(req)).toString('utf8');

// The `name` parameter of a mail upload: one plain file name, decoded once.
function fileNameParam(url) {
  const q = String(url || '').indexOf('?');
  const query = q < 0 ? '' : url.slice(q + 1).split('#')[0];
  const raw = query.split('&').find((p) => p.startsWith('name='));
  if (raw === undefined) throw new HttpError(400, 'Say the name of the mail file: add ?name=<file name> to the address.');
  try { return cleanSegment(raw.slice(5)); } catch { throw new HttpError(400, 'That file name is not allowed; rename the file and drop it again.'); }
}

async function readJson(req) {
  const text = await readBody(req);
  let body;
  try { body = JSON.parse(text); } catch { throw new HttpError(400, 'The request body is not valid JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'The request body must be a JSON object.');
  return body;
}

// ---- opening files with the system's default program ----

// Never opened from the board: programs, scripts, shortcuts and installers.
const BLOCKED_EXTENSIONS = new Set(['exe', 'com', 'bat', 'cmd', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'msi', 'msp', 'scr', 'lnk', 'hta', 'cpl', 'jar', 'reg', 'pif', 'url', 'dll', 'sys', 'application', 'gadget', 'appref-ms']);
const BLOCKED_MESSAGE = 'This kind of file is not opened from the board; copy the path and open it yourself.';
const STAT_WAIT_MS = 2000;

// The extension Windows would see: the last name in the path, without trailing dots and spaces, lower case.
function blockedExtension(target) {
  const parts = String(target).split(/[\\/]+/).filter((p) => p !== '');
  const last = (parts[parts.length - 1] || '').replace(/[. ]+$/, '');
  const dot = last.lastIndexOf('.');
  return dot < 0 ? '' : last.slice(dot + 1).toLowerCase();
}
const isUnc = (t) => /^\\\\[^\\/]/.test(t);
const isDrivePath = (t) => /^[A-Za-z]:\\/.test(t);

// Returns a sentence when the board must not open this target, else null.
function refuseTarget(target, platform) {
  if (typeof target !== 'string' || !target) return 'There is no path to open.';
  if (/^https?:/i.test(target)) return 'Web links open in the browser; the board does not open them here.';
  if (/[\u0000-\u001f\u007f]/.test(target)) return 'That path contains characters that cannot be opened from the board.';
  let ok = false;
  if (isUnc(target)) {
    const m = /^\\\\([^\\/]+)\\([^\\/]+)/.exec(target);
    ok = !!m && m[1] !== '.' && m[1] !== '?';
  } else if (isDrivePath(target)) ok = true;
  else if (platform !== 'win32' && target.startsWith('/')) ok = true;
  if (!ok) return 'Only a full path such as \\\\server\\share\\file or C:\\folder\\file can be opened from the board.';
  if (target.slice(isDrivePath(target) ? 2 : 0).includes(':')) return 'That path contains a ":" after the drive letter and cannot be opened from the board.';
  if (BLOCKED_EXTENSIONS.has(blockedExtension(target))) return BLOCKED_MESSAGE;
  return null;
}

// True when `target` appears in `notes` as a whole path, not as a piece of a longer one.
function inNotes(notes, target) {
  const before = (c) => c === undefined || /[\s(\[<"'`,;:]/.test(c);
  const after = (c, next) => c === undefined || /[\s,;:!?)\]"'`<>]/.test(c) || (c === '.' && (next === undefined || /\s/.test(next)));
  let from = 0;
  for (;;) {
    const i = notes.indexOf(target, from);
    if (i < 0) return false;
    const end = i + target.length;
    if (before(notes[i - 1]) && after(notes[end], notes[end + 1])) return true;
    from = i + 1;
  }
}

// The real opener. `spawn` and `platform` can be replaced by tests. No shell, one argument.
export function makeOpener({ spawn, platform = process.platform } = {}) {
  return (target) => new Promise((resolve, reject) => {
    const [command, args] = platform === 'win32' ? ['explorer.exe', [target]] : platform === 'darwin' ? ['open', [target]] : ['xdg-open', [target]];
    let child;
    try {
      child = (spawn || cp.spawn)(command, args, { shell: false, detached: true, stdio: 'ignore' });
    } catch (e) { reject(e); return; }
    child.once('error', reject);
    child.once('spawn', () => resolve());
    child.unref();
  });
}

// Does a local path exist? Answers 'unknown' when the disk takes too long, so the open goes ahead.
async function pathState(p) {
  const wait = new Promise((resolve) => { setTimeout(() => resolve('unknown'), STAT_WAIT_MS).unref(); });
  const look = fsp.stat(p).then(() => 'yes', (e) => (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? 'no' : 'unknown'));
  return Promise.race([look, wait]);
}

// ---- watching the data folder ----

async function folderSignature(dir) {
  const parts = [];
  async function walk(abs) {
    let entries;
    try { entries = await fsp.readdir(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(abs, e.name);
      if (e.isDirectory()) { parts.push(`d:${p}`); await walk(p); } else if (abs === dir && e.name === PASSWORD_FILE) { /* a reset is not a board change */ } else {
        try { const st = await fsp.stat(p); parts.push(`${p}:${st.mtimeMs}:${st.size}`); } catch { /* gone meanwhile */ }
      }
    }
  }
  await walk(dir);
  return parts.join('\n');
}

// Two detectors run together.
// 1. One fs.watch per folder (not per file, not `recursive`). Node's recursive watch on Linux is a set of
//    per-file inode watches: once a file is replaced by rename (an atomic write, as the app and CLI do)
//    the watch stays on the dead inode and later writes to the new file go unseen, in place or by rename.
//    A watch on the folder itself sees both, on Linux (inotify) and on Windows. Folders that appear later
//    get their own watch when any event arrives.
// 2. A slow signature poll (name, mtime, size of every file) as a backstop for anything the watches miss
//    (a folder created and filled between two events, a share that sends no events). A poll hit after a
//    watch hit only gives a second event, which the debounce in the server merges.
function watchFolder(dir, onChange) {
  const watchers = new Map(); // folder path -> FSWatcher
  let poll = null;
  let closed = false;
  let last = null;
  let busy = false;

  const attach = async (abs) => {
    if (closed || watchers.has(abs)) return;
    let w;
    try {
      w = fs.watch(abs, (kind, name) => {
        if (!(abs === dir && name === PASSWORD_FILE)) { onChange(); rebase(); }
        scan();
      });
    } catch { return; } // gone meanwhile, or no watching here: the poll carries on
    watchers.set(abs, w);
    w.on('error', () => { try { w.close(); } catch { /* already closed */ } watchers.delete(abs); });
    let entries = [];
    try { entries = await fsp.readdir(abs, { withFileTypes: true }); } catch { /* gone meanwhile */ }
    for (const e of entries) if (e.isDirectory()) await attach(path.join(abs, e.name));
  };
  let scanning = false;
  const scan = async () => {
    if (scanning || closed) return;
    scanning = true;
    try {
      for (const [abs, w] of watchers) {
        try { await fsp.stat(abs); } catch { try { w.close(); } catch { /* ignore */ } watchers.delete(abs); }
      }
      await attach(dir);
      // attach() stops at known folders, so look one level at a time for new ones
      const walk = async (abs) => {
        let entries = [];
        try { entries = await fsp.readdir(abs, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          if (!e.isDirectory()) continue;
          const p = path.join(abs, e.name);
          if (!watchers.has(p)) await attach(p);
          await walk(p);
        }
      };
      await walk(dir);
    } finally { scanning = false; }
  };

  // A change the watches saw is folded into the poll's baseline, so the poll does not report it again.
  let rebaseTimer = null;
  const rebase = () => {
    if (rebaseTimer || closed) return;
    rebaseTimer = setTimeout(async () => {
      rebaseTimer = null;
      if (closed || busy) return;
      busy = true;
      try { last = await folderSignature(dir); } finally { busy = false; }
    }, 300);
    rebaseTimer.unref();
  };

  const tick = async () => {
    if (busy || closed) return;
    busy = true;
    try {
      const sig = await folderSignature(dir);
      if (last !== null && sig !== last) onChange();
      last = sig;
      scan();
    } finally { busy = false; }
  };
  scan();
  tick(); // the baseline, taken now so an edit just after start is seen
  poll = setInterval(tick, POLL_MS);
  poll.unref();
  return () => {
    closed = true;
    clearTimeout(rebaseTimer);
    for (const w of watchers.values()) { try { w.close(); } catch { /* ignore */ } }
    watchers.clear();
    clearInterval(poll);
  };
}

// ---- the server ----

export async function startServer({ dataDir, port = 4173, host = HOST, opener = makeOpener(), platform = process.platform } = {}) {
  void host; // always 127.0.0.1: the parameter exists so callers need not care
  const dir = resolveDataDir(dataDir);
  let st = null;
  try { st = await fsp.stat(dir); } catch { /* reported next */ }
  if (!st || !st.isDirectory()) throw new Error('There is no data folder at the given --data path.');
  if ((await readPasswordFile(dir)) === null) throw new Error(`The board has no password yet. Set one with: node app/missions.mjs --data "${dir}" password`);

  // Logged-in browsers: session token -> true. Kept in memory, so a restart logs everyone out.
  const sessions = new Set();
  const tokenOf = (req) => {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
    }
    return null;
  };

  const clients = new Set();
  let timer = null;
  const broadcast = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      for (const c of clients) c.res.write('event: changed\ndata: {}\n\n');
    }, DEBOUNCE_MS);
  };
  const stopWatching = watchFolder(dir, broadcast);

  // Writes run one at a time.
  let queue = Promise.resolve();
  const enqueue = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  const scrub = (msg) => String(msg).split(dir).join('the data folder');

  const stateBody = async () => {
    const state = await readState(dir);
    const log = (await readLog(dir, LOG_LIMIT)).map(({ files, ...rest }) => rest);
    return { ...state, today: process.env.MISSIONS_TODAY || localDate(new Date()), log };
  };

  const answer = async (res, r) => {
    if (!r.ok) return sendJson(res, 400, { ok: false, error: scrub(r.error), ...(r.code ? { code: r.code, notes: r.notes } : {}) });
    const mail = r.file ? { id: r.id, mail: r.mail, file: r.file } : {};
    return sendJson(res, 200, { ok: true, lines: r.lines, created: r.created || [], ...mail, state: await stateBody() });
  };

  const rawPathOf = (req) => (req.url || '/').split('?')[0].split('#')[0];

  // What the board asked to open, looked up in the mission's current data. Returns {path} or {error}.
  async function openTarget(body) {
    const kinds = ['link', 'mail', 'note'].filter((k) => body[k] !== undefined);
    if (typeof body.id !== 'string' || kinds.length !== 1) return { error: 'Send {"id":"M-003"} with exactly one of "link" (a number), "mail" (a file name) or "note" (a path from the notes).' };
    const id = body.id;
    const m = ID_PATTERN.test(id) ? (await readState(dir)).missions.find((x) => x.id === id) : null;
    if (!m) return { error: 'There is no mission ' + id.slice(0, 40).replace(/[^\w. -]/g, '?') + '.' };
    const kind = kinds[0];
    let target;
    if (kind === 'link') {
      const i = body.link;
      if (!Number.isInteger(i) || i < 0 || i >= m.links.length) return { error: 'Mission ' + id + ' has no link number ' + (Number.isInteger(i) ? i : '?') + '.' };
      target = m.links[i].target;
    } else if (kind === 'note') {
      if (typeof body.note !== 'string' || !body.note || !inNotes(m.notes || '', body.note)) return { error: 'That path is not in the notes of ' + id + '.' };
      target = body.note;
    } else {
      const name = body.mail;
      if (typeof name !== 'string' || !name || !m.mails.some((x) => x.file === name)) return { error: 'Mission ' + id + ' has no mail file with that name.' };
      let clean;
      try { clean = cleanSegment(encodeURIComponent(name)); } catch { return { error: 'That mail file name is not allowed.' }; }
      if (clean !== name) return { error: 'That mail file name is not allowed.' };
      const mailsDir = path.join(dir, 'missions', id, 'mails');
      const abs = path.join(mailsDir, name);
      if (BLOCKED_EXTENSIONS.has(blockedExtension(name))) return { error: BLOCKED_MESSAGE };
      let real = null;
      try { real = await realInside(mailsDir, abs); if (real && !(await fsp.stat(real)).isFile()) real = null; } catch { real = null; }
      if (!real) return { error: 'The original of that mail is not in the mission folder any more.' };
      return { path: abs };
    }
    const why = refuseTarget(target, platform);
    if (why) return { error: why };
    // Only paths of this machine are looked at, and never a network share (a slow share must not hold the request).
    if (!isUnc(target) && (platform === 'win32' ? isDrivePath(target) : target.startsWith('/'))) {
      if ((await pathState(target)) === 'no') return { error: 'That file or folder does not exist: ' + target };
    }
    return { path: target };
  }

  async function handle(req, res) {
    const ownPort = server.address().port;
    const hosts = [`localhost:${ownPort}`, `127.0.0.1:${ownPort}`];
    if (!hosts.includes(String(req.headers.host || '').toLowerCase())) throw new HttpError(403, 'This server only answers requests addressed to localhost.');
    const method = req.method;
    if (method === 'POST') {
      const origin = req.headers.origin;
      if (rawPathOf(req) === '/api/open' && origin === undefined) throw new HttpError(403, 'This request must come from the board page; it carries no Origin.');
      if (origin !== undefined && !hosts.map((h) => `http://${h}`).includes(String(origin).toLowerCase())) throw new HttpError(403, 'Requests from other sites are refused.');
    }

    const rawPath = (req.url || '/').split('?')[0].split('#')[0];
    if (!rawPath.startsWith('/')) throw new HttpError(400, 'That address is not valid.');

    if (rawPath === '/api/login') {
      if (method !== 'POST') throw new HttpError(405, 'Use POST for this address.');
      const body = await readJson(req);
      const stored = await readPasswordFile(dir);
      if (typeof body.password !== 'string' || stored === null || !(await verifyPassword(body.password, stored))) {
        await new Promise((resolve) => { setTimeout(resolve, WRONG_PASSWORD_MS).unref(); });
        throw new HttpError(401, 'That password is not right.');
      }
      const token = crypto.randomBytes(32).toString('hex');
      sessions.add(token);
      return send(res, 200, JSON.stringify({ ok: true }), { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/` });
    }

    // Everything below needs a session.
    const token = tokenOf(req);
    const loggedIn = token !== null && sessions.has(token);
    if (!loggedIn && !((method === 'GET' || method === 'HEAD') && LOGIN_ASSETS.has(rawPath))) {
      if (rawPath.startsWith('/api/') || rawPath.startsWith('/files/') || (method !== 'GET' && method !== 'HEAD')) throw new HttpError(401, 'The board is locked. Log in at /login.');
      return send(res, 302, '', { Location: '/login' });
    }

    if (rawPath === '/api/logout') {
      if (method !== 'POST') throw new HttpError(405, 'Use POST for this address.');
      await readBody(req);
      sessions.delete(token);
      for (const c of clients) if (c.token === token) { clearInterval(c.ping); clients.delete(c); try { c.res.end(); } catch { /* gone */ } }
      return send(res, 200, JSON.stringify({ ok: true }), { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
    }
    if (rawPath === '/api/state') {
      if (method !== 'GET') throw new HttpError(405, 'Use GET for this address.');
      return sendJson(res, 200, await stateBody());
    }
    if (rawPath === '/api/apply' || rawPath === '/api/undo') {
      if (method !== 'POST') throw new HttpError(405, 'Use POST for this address.');
      // Undo takes no input, so an empty body is fine; the body is still read so the size limit applies.
      if (rawPath === '/api/undo') { await readBody(req); return enqueue(async () => answer(res, await undoLast(dir, { by: 'board' }))); }
      const body = await readJson(req);
      return enqueue(async () => {
        let changes;
        if (Array.isArray(body.changes)) {
          if (!body.changes.every((c) => c && typeof c === 'object' && !Array.isArray(c))) return sendError(res, 400, '"changes" must be a list of change objects.');
          changes = body.changes;
        } else if (typeof body.text === 'string') {
          const parsed = parseChangeText(body.text, await readState(dir));
          if (!parsed.ok) return sendError(res, 400, scrub(parsed.error));
          changes = parsed.changes;
        } else {
          return sendError(res, 400, 'Send {"changes":[…]} or {"text":"…"}.');
        }
        return answer(res, await applyChanges(dir, changes, { by: 'board' }));
      });
    }
    if (rawPath === '/api/open') {
      if (method !== 'POST') throw new HttpError(405, 'Use POST for this address.');
      const body = await readJson(req);
      const found = await openTarget(body);
      if (found.error) return sendError(res, 400, scrub(found.error));
      try { await opener(found.path); } catch { return sendError(res, 400, 'The system could not open that file or folder.'); }
      return sendJson(res, 200, { ok: true, opened: found.path });
    }
    // A dropped mail file, sent as its raw bytes: attach it to a mission, or start a new mission with it.
    const mailRoute = /^\/api\/missions\/([^/]+)\/mails$/.exec(rawPath);
    if (mailRoute || rawPath === '/api/mails/new') {
      if (method !== 'POST') throw new HttpError(405, 'Use POST for this address.');
      let id = null;
      if (mailRoute) {
        id = cleanSegment(mailRoute[1]);
        if (!ID_PATTERN.test(id)) throw new HttpError(400, 'That is not a mission id like M-003.');
      }
      const name = fileNameParam(req.url);
      const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (type !== 'application/octet-stream') throw new HttpError(400, 'Send the mail file itself, as application/octet-stream.');
      const bytes = await readBytes(req, MAIL_FILE_LIMIT, 'The file is too large (the limit is 25 MB).');
      return enqueue(async () => answer(res, await attachMail(dir, { id, name, bytes }, { by: 'board' })));
    }
    if (rawPath === '/api/events') {
      if (method !== 'GET') throw new HttpError(405, 'Use GET for this address.');
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Content-Type-Options': 'nosniff' });
      res.write('retry: 2000\n: connected\n\n');
      const client = { res, token, ping: setInterval(() => res.write(': keep-alive\n\n'), KEEPALIVE_MS) };
      clients.add(client);
      req.on('close', () => { clearInterval(client.ping); clients.delete(client); });
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Use GET for this address.');
    const segments = rawPath.split('/').slice(1);
    if (segments[segments.length - 1] === '') segments.pop();

    if (segments[0] === 'files') {
      if (segments.length !== 4 || segments[2] !== 'mails') throw new HttpError(404, 'Not found.');
      const id = cleanSegment(segments[1]);
      if (!ID_PATTERN.test(id)) throw new HttpError(400, 'That is not a mission id like M-003.');
      const name = cleanSegment(segments[3]);
      return serveFile(res, path.join(dir, 'missions', id, 'mails'), [name], { download: true });
    }

    if (segments[0] === 'lib') {
      if (segments.length !== 2) throw new HttpError(404, 'Not found.');
      const name = cleanSegment(segments[1]);
      if (!BROWSER_LIB.has(name)) throw new HttpError(404, 'Not found.');
      return serveFile(res, LIB_DIR, [name], { download: false });
    }

    if (rawPath === '/login') return serveFile(res, PUBLIC_DIR, ['login.html'], { download: false });

    const parts = segments.length ? segments.map(cleanSegment) : ['index.html'];
    return serveFile(res, PUBLIC_DIR, parts, { download: false });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!req.complete) req.resume(); // a refused upload: drain it so the answer gets through
      if (res.headersSent) { res.end(); return; }
      if (e instanceof HttpError) return sendError(res, e.status, e.message);
      console.error('Request failed:', scrub(e && e.stack ? e.stack : e));
      sendError(res, 500, 'Something went wrong on the server.');
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => { server.off('error', reject); resolve(); });
  }).catch((e) => { stopWatching(); throw e; });

  const actual = server.address().port;
  return {
    server,
    port: actual,
    url: `http://localhost:${actual}/`,
    async close() {
      stopWatching();
      if (timer) { clearTimeout(timer); timer = null; }
      for (const c of clients) { clearInterval(c.ping); try { c.res.end(); } catch { /* gone */ } }
      clients.clear();
      const closed = new Promise((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
      await queue;
    },
  };
}

// ---- running directly ----

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const m = /^--(data|port)=(.*)$/.exec(a);
    if (m) out[m[1]] = m[2];
    else if (a === '--data' || a === '--port') out[a.slice(2)] = argv[++i];
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const port = args.port === undefined ? 4173 : Number(args.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`"${args.port}" is not a valid port number.`);
    process.exit(1);
  }
  try {
    const s = await startServer({ dataDir: args.data, port });
    console.log(`Mission board running at ${s.url}  (data: ${resolveDataDir(args.data)})`);
    const stop = () => s.close().finally(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (e) {
    if (e.code === 'EADDRINUSE') console.error(`Port ${port} is already in use; pick another with --port.`);
    else console.error(e.message);
    process.exit(1);
  }
}
