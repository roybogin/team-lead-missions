// The local mission-board server: node:http only, bound to 127.0.0.1.
//   node app/server.mjs [--data <dir>] [--port 4173]

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readState, readLog, applyChanges, undoLast, attachMail, resolveDataDir } from './lib/store.mjs';
import { parseChangeText } from './lib/changes.mjs';
import { ID_PATTERN } from './lib/format.mjs';
import { MAIL_FILE_LIMIT } from './lib/mailfile.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');
const HOST = '127.0.0.1';
const BODY_LIMIT = 2 * 1024 * 1024;
const LOG_LIMIT = 50;
const DEBOUNCE_MS = 200;
const KEEPALIVE_MS = 25000;
const POLL_MS = 1000;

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

// ---- watching the data folder ----

async function folderSignature(dir) {
  const parts = [];
  async function walk(abs) {
    let entries;
    try { entries = await fsp.readdir(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(abs, e.name);
      if (e.isDirectory()) { parts.push(`d:${p}`); await walk(p); } else {
        try { const st = await fsp.stat(p); parts.push(`${p}:${st.mtimeMs}:${st.size}`); } catch { /* gone meanwhile */ }
      }
    }
  }
  await walk(dir);
  return parts.join('\n');
}

function watchFolder(dir, onChange) {
  let watcher = null;
  let poll = null;
  let closed = false;
  const startPolling = () => {
    if (poll || closed) return;
    let last = null;
    let busy = false;
    poll = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const sig = await folderSignature(dir);
        if (last !== null && sig !== last) onChange();
        last = sig;
      } finally { busy = false; }
    }, POLL_MS);
  };
  try {
    watcher = fs.watch(dir, { recursive: true }, () => onChange());
    watcher.on('error', () => { try { watcher.close(); } catch { /* already closed */ } watcher = null; startPolling(); });
  } catch {
    watcher = null;
    startPolling();
  }
  return () => {
    closed = true;
    if (watcher) { try { watcher.close(); } catch { /* ignore */ } }
    if (poll) clearInterval(poll);
  };
}

// ---- the server ----

export async function startServer({ dataDir, port = 4173, host = HOST } = {}) {
  void host; // always 127.0.0.1: the parameter exists so callers need not care
  const dir = resolveDataDir(dataDir);
  let st = null;
  try { st = await fsp.stat(dir); } catch { /* reported next */ }
  if (!st || !st.isDirectory()) throw new Error('There is no data folder at the given --data path.');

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
    return { ...state, log };
  };

  const answer = async (res, r) => {
    if (!r.ok) return sendError(res, 400, scrub(r.error));
    const mail = r.file ? { id: r.id, mail: r.mail, file: r.file } : {};
    return sendJson(res, 200, { ok: true, lines: r.lines, created: r.created || [], ...mail, state: await stateBody() });
  };

  async function handle(req, res) {
    const ownPort = server.address().port;
    const hosts = [`localhost:${ownPort}`, `127.0.0.1:${ownPort}`];
    if (!hosts.includes(String(req.headers.host || '').toLowerCase())) throw new HttpError(403, 'This server only answers requests addressed to localhost.');
    const method = req.method;
    if (method === 'POST') {
      const origin = req.headers.origin;
      if (origin !== undefined && !hosts.map((h) => `http://${h}`).includes(String(origin).toLowerCase())) throw new HttpError(403, 'Requests from other sites are refused.');
    }

    const rawPath = (req.url || '/').split('?')[0].split('#')[0];
    if (!rawPath.startsWith('/')) throw new HttpError(400, 'That address is not valid.');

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
      const client = { res, ping: setInterval(() => res.write(': keep-alive\n\n'), KEEPALIVE_MS) };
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
