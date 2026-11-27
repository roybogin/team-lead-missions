// The file store: reads the data folder fresh on every call, writes through one change function,
// keeps the change log and undoes from it. Holds nothing in memory between calls.

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import * as F from './format.mjs';
import * as C from './changes.mjs';
import { parseMailFile, safeFileName, uniqueFileName } from './mailfile.mjs';

const LOG = 'changes.jsonl';
const ORDER = 'order.txt';
const MISSIONS = 'missions';
const PEOPLE = 'people';
const REL_OK = /^(order\.txt|missions\/M-\d{3,}\/mission\.md|missions\/M-\d{3,}\/mails\/[^/\\]+\.md|people\/[^/\\.][^/\\]*\/person\.md)$/;
// An original mail file (a dropped .msg or .eml) that a change group created.
const ORIGINAL_OK = /^missions\/M-\d{3,}\/mails\/[^./\\][^/\\]*\.(msg|eml)$/i;
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

// --data flag, then MISSIONS_DATA, then ./data.
export function resolveDataDir(flag, env = process.env) {
  return path.resolve(flag || env.MISSIONS_DATA || 'data');
}

const toAbs = (dataDir, rel) => path.join(dataDir, ...rel.split('/'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function todayFrom(opts) {
  if (opts.today) return opts.today;
  if (opts.now) return F.localDate(typeof opts.now === 'function' ? opts.now() : opts.now);
  if (process.env.MISSIONS_TODAY) return process.env.MISSIONS_TODAY;
  return F.localDate(new Date());
}
function timeFrom(opts) {
  const d = opts.now ? (typeof opts.now === 'function' ? opts.now() : opts.now) : new Date();
  return new Date(d).toISOString();
}

// ---- reading ----

async function readRaw(p) {
  try { return await fs.readFile(p); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR' || e.code === 'EISDIR') return null; throw e; }
}
async function readText(p) {
  const buf = await readRaw(p);
  return buf == null ? null : buf.toString('utf8');
}
async function readDir(p) {
  try { return await fs.readdir(p, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return []; throw e; }
}

async function ensureDataDir(dataDir) {
  let st = null;
  try { st = await fs.stat(dataDir); } catch { /* reported below */ }
  if (!st || !st.isDirectory()) throw new Error(`There is no data folder at ${dataDir}.`);
}

function parseLog(text) {
  const entries = [];
  if (!text) return entries;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { const e = JSON.parse(line); if (e && typeof e === 'object') entries.push(e); } catch { /* checkData reports it */ }
  }
  return entries;
}

async function loadSnapshot(dataDir) {
  await ensureDataDir(dataDir);
  const files = {};
  const badEncoding = [];
  const take = async (rel) => {
    const buf = await readRaw(toAbs(dataDir, rel));
    if (buf == null) return;
    const text = buf.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(buf)) badEncoding.push(rel);
    files[rel] = text;
  };
  await take(ORDER);
  const folders = [];
  for (const ent of await readDir(path.join(dataDir, MISSIONS))) {
    if (!ent.isDirectory() || !F.ID_PATTERN.test(ent.name) || F.normalizeId(ent.name) !== ent.name) continue;
    folders.push(ent.name);
    await take(C.missionRel(ent.name));
    for (const me of await readDir(path.join(dataDir, MISSIONS, ent.name, 'mails'))) {
      if (me.isFile() && /\.md$/i.test(me.name) && !me.name.startsWith('.')) await take(C.mailsPrefix(ent.name) + me.name);
    }
  }
  const peopleFolders = [];
  for (const ent of await readDir(path.join(dataDir, PEOPLE))) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    if ((await readRaw(toAbs(dataDir, C.personRel(ent.name)))) == null) continue;
    peopleFolders.push(ent.name);
    await take(C.personRel(ent.name));
  }
  const logText = await readText(path.join(dataDir, LOG));
  const log = parseLog(logText);
  let maxNumber = 0;
  for (const id of folders) maxNumber = Math.max(maxNumber, F.idNumber(id));
  for (const e of log) {
    for (const rel of Object.keys(e.files || {})) {
      const m = /^missions\/M-(\d{3,})\//.exec(rel);
      if (m) maxNumber = Math.max(maxNumber, parseInt(m[1], 10));
    }
  }
  return { files, folders, peopleFolders, maxNumber, badEncoding, log, logText };
}

export async function readState(dataDir) {
  return C.buildState(await loadSnapshot(dataDir));
}

// Newest first. Without a limit, every entry.
export async function readLog(dataDir, limit) {
  await ensureDataDir(dataDir);
  const entries = parseLog(await readText(path.join(dataDir, LOG))).reverse();
  return limit == null ? entries : entries.slice(0, Math.max(0, limit));
}

// ---- writing ----

async function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try { return await fs.rename(from, to); } catch (e) {
      // Windows: a reader or a virus scanner can hold the target for a moment.
      if (i >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      await sleep(25 * (i + 1));
    }
  }
}

async function writeAtomic(file, text) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    const fh = await fs.open(tmp, 'wx');
    try { await fh.writeFile(text, 'utf8'); await fh.sync(); } finally { await fh.close(); }
    await renameRetry(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

async function removeFile(dataDir, rel) {
  await fs.rm(toAbs(dataDir, rel), { force: true });
  const m = /^missions\/(M-\d{3,})\/mission\.md$/.exec(rel);
  if (m) {
    // The mission itself is gone: drop its folders when nothing else is in them.
    for (const dir of [path.join(dataDir, MISSIONS, m[1], 'mails'), path.join(dataDir, MISSIONS, m[1])]) {
      await fs.rmdir(dir).catch(() => {});
    }
  }
  const p = /^people\/([^/]+)\/person\.md$/.exec(rel);
  if (p) {
    await fs.rmdir(path.join(dataDir, PEOPLE, p[1])).catch(() => {});
    await fs.rmdir(path.join(dataDir, PEOPLE)).catch(() => {});
  }
}

// Write every file of a change; on a failure put back the ones already written.
async function commit(dataDir, writes) {
  const done = [];
  const put = (rel, text) => (text == null ? removeFile(dataDir, rel) : writeAtomic(toAbs(dataDir, rel), text));
  const rels = Object.keys(writes).sort((a, b) => (writes[a].after == null) - (writes[b].after == null));
  for (const rel of rels) {
    try {
      await put(rel, writes[rel].after);
    } catch (e) {
      for (const back of done.reverse()) await put(back, writes[back].before).catch(() => {});
      throw new Error(`Could not write ${rel}: ${e.message}. Nothing was changed.`);
    }
    done.push(rel);
  }
}

async function appendLog(dataDir, snapshot, entry, opts) {
  let time = timeFrom(opts);
  const last = snapshot.log[snapshot.log.length - 1];
  if (last && typeof last.time === 'string' && time <= last.time) time = new Date(Date.parse(last.time) + 1).toISOString();
  const full = { time, ...entry };
  const prefix = snapshot.logText && !snapshot.logText.endsWith('\n') ? '\n' : '';
  await fs.appendFile(path.join(dataDir, LOG), prefix + JSON.stringify(full) + '\n', 'utf8');
  return full;
}

// One change at a time per data folder, across processes (board server and command line).
// The lock lives in the temp folder so the data folder is not touched by it.
async function withLock(dataDir, fn) {
  let key = path.resolve(dataDir);
  if (process.platform === 'win32') key = key.toLowerCase();
  const lock = path.join(os.tmpdir(), `mission-board-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 16)}.lock`);
  const start = Date.now();
  for (;;) {
    try {
      const fh = await fs.open(lock, 'wx');
      await fh.writeFile(String(process.pid));
      await fh.close();
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const st = await fs.stat(lock);
        if (Date.now() - st.mtimeMs > 15000) { await fs.rm(lock, { force: true }); continue; }
      } catch { continue; }
      if (Date.now() - start > 5000) throw new Error('Another change to this data folder is still running; try again in a moment.');
      await sleep(20);
    }
  }
  try { return await fn(); } finally { await fs.rm(lock, { force: true }).catch(() => {}); }
}

async function guarded(fn) {
  try { return await fn(); } catch (e) { return { ok: false, error: e.message }; }
}

// A new binary file, written beside its final name and renamed into place. Never replaces a file.
async function writeNewFile(file, bytes) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    const fh = await fs.open(tmp, 'wx');
    try { await fh.writeFile(bytes); await fh.sync(); } finally { await fh.close(); }
    if (await fs.stat(file).catch(() => null)) throw new Error(`${path.basename(file)} already exists`);
    await renameRetry(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

// Remove an original mail file, then the mails and mission folders if that left them empty.
async function removeOriginal(dataDir, rel) {
  await fs.rm(toAbs(dataDir, rel), { force: true });
  const id = rel.split('/')[1];
  await fs.rmdir(path.join(dataDir, MISSIONS, id, 'mails')).catch(() => {});
  if ((await readRaw(path.join(dataDir, MISSIONS, id, 'mission.md'))) == null) await fs.rmdir(path.join(dataDir, MISSIONS, id)).catch(() => {});
}

// Write a checked change group (and any new original files), then log it. On a failure, put
// everything back. originals: [{ rel, bytes }].
async function commitGroup(dataDir, snapshot, r, opts, originals = []) {
  const placed = [];
  try {
    for (const o of originals) { await writeNewFile(toAbs(dataDir, o.rel), o.bytes); placed.push(o.rel); }
  } catch (e) {
    for (const rel of placed) await removeOriginal(dataDir, rel).catch(() => {});
    throw new Error(`Could not save ${originals[placed.length].rel.split('/').pop()}: ${e.message}. Nothing was changed.`);
  }
  try {
    await commit(dataDir, r.writes);
  } catch (e) {
    for (const rel of placed) await removeOriginal(dataDir, rel).catch(() => {});
    throw e;
  }
  const entry = { by: opts.by || 'cli', lines: r.lines, files: r.writes };
  if (originals.length) entry.originals = Object.fromEntries(originals.map((o) => [o.rel, { size: o.bytes.length, sha256: sha256(o.bytes) }]));
  try {
    return await appendLog(dataDir, snapshot, entry, opts);
  } catch (e) {
    for (const [rel, w] of Object.entries(r.writes)) {
      await (w.before == null ? removeFile(dataDir, rel) : writeAtomic(toAbs(dataDir, rel), w.before)).catch(() => {});
    }
    for (const rel of placed) await removeOriginal(dataDir, rel).catch(() => {});
    throw new Error(`Could not add to ${LOG}: ${e.message}. Nothing was changed.`);
  }
}

// Turn each `attach` change into a `mail` add plus the original to save beside it. A name already
// taken in the mission's mails folder, or earlier in the group, gets a suffix.
// Returns { changes, originals: [{ rel, bytes }] } or { error }.
async function expandAttachments(dataDir, changes) {
  const list = Array.isArray(changes) ? changes : [changes];
  const out = [], originals = [], taken = new Map();
  for (const c of list) {
    if (!c || typeof c !== 'object' || C.changeType(c) !== 'attach') { out.push(c); continue; }
    const id = F.normalizeId(c.id);
    if (!id) return { error: c.id ? `"${c.id}" is not a mission id; write it like M-003.` : 'Say which mission the mail belongs to, for example M-003.' };
    if (!(c.bytes instanceof Uint8Array)) {
      return { error: 'Attaching a mail file needs the file itself: drop it on the board, or use "attach:" with its path on the command line.' };
    }
    const parsed = parseMailFile(c.name, c.bytes);
    if (!parsed.ok) return { error: parsed.error };
    if (!taken.has(id)) taken.set(id, new Set((await readDir(path.join(dataDir, MISSIONS, id, 'mails'))).map((e) => e.name.toLowerCase())));
    const names = taken.get(id);
    const file = uniqueFileName(safeFileName(c.name), names);
    names.add(file.toLowerCase());
    const subject = parsed.subject || file.replace(/\.[^.]*$/, '');
    out.push({ type: 'mail', id, add: { subject, from: parsed.from, date: parsed.date, body: parsed.body, file } });
    originals.push({ rel: C.mailsPrefix(id) + file, bytes: Buffer.from(c.bytes.buffer, c.bytes.byteOffset, c.bytes.byteLength) });
  }
  return { changes: out, originals };
}

// Check and write one group while holding the lock. Returns the applyToSnapshot result plus
// { state, entry }, or { ok: false, error }.
async function applyLocked(dataDir, changes, opts) {
  const snapshot = await loadSnapshot(dataDir);
  const x = await expandAttachments(dataDir, changes);
  if (x.error) return { ok: false, error: x.error };
  const r = C.applyToSnapshot(snapshot, x.changes, { today: todayFrom(opts) });
  if (!r.ok) return r;
  const state = C.buildState(r.snapshot);
  if (!Object.keys(r.writes).length) return { ...r, lines: [], state, created: [] };
  const entry = await commitGroup(dataDir, snapshot, r, opts, x.originals);
  return { ...r, state, entry };
}

// Apply one group of changes. All are checked before anything is written.
// opts: { by, today: 'YYYY-MM-DD', now: Date | () => Date }
// Returns { ok: true, lines, state, created, time } or { ok: false, error }.
export async function applyChanges(dataDir, changes, opts = {}) {
  return guarded(() => withLock(dataDir, async () => {
    const r = await applyLocked(dataDir, changes, opts);
    if (!r.ok) return r;
    return { ok: true, lines: r.lines, state: r.state, created: r.created, ...(r.entry ? { time: r.entry.time } : {}) };
  }));
}

// Attach a dropped mail file (.msg or .eml) to a mission, or with id null start a new mission
// (status start, length short, title = the subject) with it: one `attach` change, after a `new`
// one when there is no mission yet.
// Returns { ok: true, id, mail, file, lines, state, created, time } or { ok: false, error }.
export async function attachMail(dataDir, { id = null, name, bytes }, opts = {}) {
  return guarded(async () => {
    const parsed = parseMailFile(name, bytes);
    if (!parsed.ok) return parsed;
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return withLock(dataDir, async () => {
      const target = id == null ? C.nextMissionId(await loadSnapshot(dataDir)) : F.normalizeId(id);
      if (!target) return { ok: false, error: `"${id}" is not a mission id; write it like M-003.` };
      const changes = [];
      if (id == null) changes.push({ type: 'new', title: parsed.subject || safeFileName(name).replace(/\.[^.]*$/, '') });
      changes.push({ type: 'attach', id: target, name, bytes: u8 });
      const r = await applyLocked(dataDir, changes, opts);
      if (!r.ok) return r;
      if (id == null && r.created[0] !== target) throw new Error('The new mission did not get the expected number; nothing was changed.');
      const pre = C.mailsPrefix(target);
      const mail = Object.keys(r.writes).find((k) => k.startsWith(pre) && k.endsWith('.md') && r.writes[k].before == null).slice(pre.length);
      const file = F.parseMail(mail, r.writes[pre + mail].after).file;
      return { ok: true, id: target, mail, file, lines: r.lines, state: r.state, created: r.created, time: r.entry.time };
    });
  });
}

const fileLabel = (rel) => { const m = /^missions\/(M-\d{3,})\//.exec(rel) || /^(people\/[^/]+)\//.exec(rel); return m ? m[1] : rel; };

// Undo the newest change that is not an undo and has not been undone.
// Returns { ok: true, lines, state, time } or { ok: false, error }.
export async function undoLast(dataDir, opts = {}) {
  return guarded(() => withLock(dataDir, async () => {
    const snapshot = await loadSnapshot(dataDir);
    const undone = new Set(snapshot.log.filter((e) => e.undo).map((e) => e.undo));
    const target = [...snapshot.log].reverse().find((e) => !e.undo && !undone.has(e.time));
    if (!target) return { ok: false, error: 'There is nothing to undo.' };
    const files = target.files && typeof target.files === 'object' ? target.files : {};
    const writes = {};
    for (const [rel, f] of Object.entries(files)) {
      if (!REL_OK.test(rel) || !f || typeof f !== 'object') return { ok: false, error: `The last change names a file "${rel}" that undo will not touch; undo it by hand.` };
      const now = await readText(toAbs(dataDir, rel));
      const after = f.after == null ? null : f.after;
      if (now !== after) return { ok: false, error: `${fileLabel(rel)} was changed since; undo it by hand.` };
      writes[rel] = { before: after, after: f.before == null ? null : f.before };
    }
    // Original mail files the change saved: removed when they are still as saved; gone already is fine.
    const originals = target.originals && typeof target.originals === 'object' ? target.originals : {};
    const remove = [];
    for (const [rel, o] of Object.entries(originals)) {
      if (!ORIGINAL_OK.test(rel)) return { ok: false, error: `The last change names a file "${rel}" that undo will not touch; undo it by hand.` };
      const now = await readRaw(toAbs(dataDir, rel));
      if (now == null) continue;
      if (!o || typeof o !== 'object' || now.length !== o.size || sha256(now) !== o.sha256) return { ok: false, error: `${fileLabel(rel)} was changed since; undo it by hand.` };
      remove.push(rel);
    }
    await commit(dataDir, writes);
    for (const rel of remove) await removeOriginal(dataDir, rel);
    const lines = (target.lines || []).map((l) => 'undo: ' + l);
    const entry = await appendLog(dataDir, snapshot, { by: opts.by || 'cli', undo: target.time, lines, files: writes, ...(remove.length ? { removed: remove } : {}) }, opts);
    return { ok: true, lines, state: await readState(dataDir), time: entry.time };
  }));
}

// ---- checking ----

// Report problems and warnings without throwing. Returns { ok, problems: [sentences], warnings: [sentences] }.
// Problems are states no change writes. Warnings are states normal use produces and the lead may want
// to act on. `ok` depends on problems only. opts: { today }.
export async function checkData(dataDir, opts = {}) {
  const problems = [], warnings = [];
  const say = (where, what) => problems.push(`${where}: ${what}`);
  const warn = (where, what) => warnings.push(`${where}: ${what}`);
  try {
    let st = null;
    try { st = await fs.stat(dataDir); } catch { /* below */ }
    if (!st || !st.isDirectory()) return { ok: false, problems: [`There is no data folder at ${dataDir}.`], warnings: [] };

    const today = todayFrom(opts);
    const statusOf = new Map();
    const onMissions = []; // { id, status, people[] }
    for (const ent of await readDir(path.join(dataDir, MISSIONS))) {
      if (ent.name.startsWith('.')) continue;
      const where = `missions/${ent.name}`;
      if (!ent.isDirectory()) { say(where, 'is a file; only mission folders belong in missions/.'); continue; }
      if (!F.ID_PATTERN.test(ent.name) || F.normalizeId(ent.name) !== ent.name) { say(where, 'is not a mission id like M-003; the folder is ignored.'); continue; }
      const rel = C.missionRel(ent.name);
      const buf = await readRaw(toAbs(dataDir, rel));
      if (buf == null) { say(where, 'mission.md is missing; the mission is ignored.'); continue; }
      const text = buf.toString('utf8');
      if (!Buffer.from(text, 'utf8').equals(buf)) say(rel, 'is not saved as UTF-8.');
      const doc = F.parseDoc(text);
      for (const p of F.missionProblems(doc)) say(rel, p);
      statusOf.set(ent.name, F.missionStatus(doc));
      onMissions.push({ id: ent.name, rel, status: F.missionStatus(doc), people: F.parsePeople(F.getValue(doc, 'people')), periods: F.parsePeriods(F.getValue(doc, 'periods')).periods });
      for (const me of await readDir(path.join(dataDir, MISSIONS, ent.name, 'mails'))) {
        if (!me.isFile() || !/\.md$/i.test(me.name) || me.name.startsWith('.')) continue;
        const mrel = C.mailsPrefix(ent.name) + me.name;
        const mtext = await readText(toAbs(dataDir, mrel));
        const mail = F.parseMail(me.name, mtext);
        if (!F.parseDoc(mtext).closed) say(mrel, 'has no --- header.');
        if (!mail.subject) say(mrel, 'has no subject.');
        if (mail.date && !F.isDate(mail.date)) say(mrel, `date "${mail.date}" is not a real date (YYYY-MM-DD).`);
        if (mail.file && (await readRaw(path.join(dataDir, MISSIONS, ent.name, 'mails', mail.file))) == null) say(mrel, `names the original file "${mail.file}", which is not there.`);
      }
    }

    // People: one folder each with a person.md.
    const team = []; // { name, folder, person }
    const names = new Map();
    for (const ent of await readDir(path.join(dataDir, PEOPLE))) {
      if (ent.name.startsWith('.')) continue;
      const where = `people/${ent.name}`;
      if (!ent.isDirectory()) { say(where, 'is a file; only person folders belong in people/.'); continue; }
      const rel = C.personRel(ent.name);
      const buf = await readRaw(toAbs(dataDir, rel));
      if (buf == null) { say(where, 'person.md is missing; the person is ignored.'); continue; }
      const text = buf.toString('utf8');
      if (!Buffer.from(text, 'utf8').equals(buf)) say(rel, 'is not saved as UTF-8.');
      const doc = F.parsePersonDoc(text);
      for (const p of F.personProblems(doc)) say(rel, p);
      const person = F.personFromDoc(ent.name, doc);
      if (!person.name) continue;
      const key = person.name.toLowerCase();
      if (names.has(key)) say(rel, `the name ${person.name} is already used by ${names.get(key)}; names must be different, ignoring case.`);
      else names.set(key, rel);
      team.push({ ...person, rel });
    }
    for (const p of team) {
      const sorted = p.away.slice().sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
      const end = (a) => a.to || '9999-12-31';
      for (let i = 1; i < sorted.length; i++) {
        const prev = sorted.slice(0, i).reduce((x, y) => (end(y) > end(x) ? y : x));
        if (sorted[i].from <= end(prev)) warn(p.rel, `the absences ${F.formatAway(prev)} and ${F.formatAway(sorted[i])} overlap.`);
      }
      for (const a of p.away) {
        if (!a.to && a.from < today && F.workdaysBetween(a.from, today) > 5) warn(p.rel, `${p.name} has been away since ${a.from} with no return date; set the end or remove the absence.`);
      }
    }
    for (const m of onMissions) {
      for (const n of m.people) {
        const r = F.reserveName(n);
        if (r) { if (!r.name) warn(m.rel, `"${n}" needs the real name after it, written like reserve/Yossi.`); continue; }
        const p = team.find((x) => x.name.toLowerCase() === n.toLowerCase());
        if (!p) { warn(m.rel, `${n} has no person file; add them with "person new: ${n}".`); continue; }
        if (p.left && m.status !== 'done') warn(m.rel, `${p.name} ${p.left < today ? 'left on' : 'leaves on'} ${F.shortDate(p.left)} and is still on ${m.id}.`);
      }
      const named = new Set(m.people.map((n) => n.toLowerCase()));
      for (const pe of m.periods) {
        for (const n of pe.people || []) {
          const key = n.toLowerCase();
          if (named.has(key)) continue;
          named.add(key);
          if (F.reserveName(n)) continue;
          if (!team.some((x) => x.name.toLowerCase() === key)) warn(m.rel, `${n} has no person file; add them with "person new: ${n}".`);
        }
      }
    }

    const orderText = await readText(path.join(dataDir, ORDER));
    if (orderText != null) {
      const seen = new Set();
      orderText.split(/\r?\n/).forEach((line, i) => {
        const t = line.trim();
        if (!t) return;
        const id = F.parseOrder(t)[0];
        const where = `order.txt line ${i + 1}`;
        if (!id) say(where, `"${t}" is not a mission id.`);
        else if (seen.has(id)) say(where, `${id} is listed twice; the first one counts.`);
        else if (!statusOf.has(id)) say(where, `there is no mission ${id}; the line is skipped.`);
        else if (statusOf.get(id) === 'done') say(where, `${id} is done and does not belong in the order.`);
        if (id) seen.add(id);
      });
      for (const [id, s] of [...statusOf].sort((a, b) => F.compareIds(a[0], b[0]))) {
        if (s !== 'done' && !seen.has(id)) say('order.txt', `${id} is open but not listed; it counts as last.`);
      }
    }

    const logText = await readText(path.join(dataDir, LOG));
    if (logText) {
      logText.split(/\r?\n/).forEach((line, i) => {
        if (!line.trim()) return;
        try { JSON.parse(line); } catch { say(`${LOG} line ${i + 1}`, 'is not valid JSON.'); }
      });
    }
  } catch (e) {
    problems.push(`The check stopped early: ${e.message}`);
  }
  return { ok: problems.length === 0, problems, warnings };
}
