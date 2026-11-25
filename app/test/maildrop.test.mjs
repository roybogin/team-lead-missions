// Dropped mail files: the store's attachMail and the two upload routes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server.mjs';
import { attachMail, undoLast, readState, applyChanges, checkData } from '../lib/store.mjs';
import { freshCopy, read, exists, tree, logEntries, file, TODAY } from './helpers.mjs';
import { buildMsg } from './cfb.mjs';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const opts = { by: 'test', today: TODAY };
const noon = (y, m, d) => new Date(Date.UTC(y, m - 1, d, 12));
const msgBytes = () => Buffer.from(buildMsg({ subject: 'Laptop order for Noa', senderName: 'Dana Example', senderSmtp: 'dana@example.org', body: 'Please order the laptop.', submitTime: noon(2026, 11, 20) }));

async function withServer(fn) {
  const dir = await freshCopy();
  const s = await startServer({ dataDir: dir, port: 0 });
  try { return await fn(s, dir); } finally { await s.close(); }
}
function req(s, p, { method = 'POST', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: s.port, path: p, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, text, json }); });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}
const upload = (s, p, name, bytes, headers = {}) => req(s, `${p}?name=${encodeURIComponent(name)}`, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length, ...headers }, body: bytes });

test('POST /api/missions/<id>/mails saves the original and a mail file, logs one group, and undo removes both', () => withServer(async (s, dir) => {
  const before = await tree(dir);
  const bytes = await fs.readFile(path.join(FIX, 'hebrew-utf8.eml'));
  const r = await upload(s, '/api/missions/M-006/mails', 'תשובה לשאלון.eml', bytes);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.id, 'M-006');
  assert.equal(r.json.file, 'תשובה לשאלון.eml');
  assert.equal(r.json.mail, '2026-11-18-תשובה-לשאלון-הביקורת.md');
  assert.deepEqual(r.json.lines, ['M-006 mail added: תשובה לשאלון הביקורת']);
  const saved = await fs.readFile(file(dir, 'missions/M-006/mails/תשובה לשאלון.eml'));
  assert.ok(saved.equals(bytes), 'the original bytes are kept');
  const md = await read(dir, 'missions/M-006/mails/' + r.json.mail);
  assert.match(md, /^---\nsubject: תשובה לשאלון הביקורת\nfrom: נועה <noa@example\.org>\ndate: 2026-11-18\nfile: תשובה לשאלון\.eml\n---\nשלום,\n/);
  const m6 = r.json.state.missions.find((m) => m.id === 'M-006');
  assert.equal(m6.mails.length, 1);
  assert.equal(m6.mails[0].file, 'תשובה לשאלון.eml');

  const log = await logEntries(dir);
  assert.equal(log.length, 1);
  assert.equal(log[0].by, 'board');
  assert.deepEqual(Object.keys(log[0].files), ['missions/M-006/mails/' + r.json.mail]);
  const orig = log[0].originals['missions/M-006/mails/תשובה לשאלון.eml'];
  assert.equal(orig.size, bytes.length);
  assert.match(orig.sha256, /^[0-9a-f]{64}$/);
  assert.equal((await checkData(dir)).ok, true);

  const u = await req(s, '/api/undo');
  assert.equal(u.status, 200, u.text);
  const after = await tree(dir);
  delete before['changes.jsonl']; delete after['changes.jsonl'];
  delete before['/']; delete after['/'];
  for (const k of Object.keys(after)) if (k.endsWith('/')) { delete after[k].mtime; if (before[k]) delete before[k].mtime; }
  assert.deepEqual(after, before, 'undo leaves the folder as it was');
  const ulog = await logEntries(dir);
  assert.deepEqual(ulog[1].removed, ['missions/M-006/mails/תשובה לשאלון.eml']);
}));

test('POST /api/mails/new starts a mission from a .msg: start, short, title = subject; undo removes the mission', () => withServer(async (s, dir) => {
  const r = await upload(s, '/api/mails/new', 'Laptop order.msg', msgBytes());
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.id, 'M-016');
  assert.deepEqual(r.json.created, ['M-016']);
  assert.deepEqual(r.json.lines, ['M-016 new: Laptop order for Noa', 'M-016 mail added: Laptop order for Noa']);
  const mission = await read(dir, 'missions/M-016/mission.md');
  assert.match(mission, /^title: Laptop order for Noa$/m);
  assert.match(mission, /^status: start$/m);
  assert.match(mission, /^length: short$/m);
  assert.ok(await exists(dir, 'missions/M-016/mails/Laptop order.msg'));
  const md = await read(dir, 'missions/M-016/mails/2026-11-20-laptop-order-for-noa.md');
  assert.match(md, /^from: Dana Example <dana@example\.org>$/m);
  assert.match(md, /^file: Laptop order\.msg$/m);
  assert.match(md, /Please order the laptop\.\n$/);
  assert.equal(r.json.state.order[r.json.state.order.length - 1], 'M-016');
  const log = await logEntries(dir);
  assert.equal(log.length, 1);
  assert.deepEqual(Object.keys(log[0].originals), ['missions/M-016/mails/Laptop order.msg']);

  // A second file goes to the new mission; the same name gets a suffix.
  const r2 = await upload(s, '/api/missions/M-016/mails', 'Laptop order.msg', msgBytes());
  assert.equal(r2.json.file, 'Laptop order-2.msg');
  assert.equal(r2.json.mail, '2026-11-20-laptop-order-for-noa-2.md');
  assert.equal((await logEntries(dir)).length, 2);

  assert.equal((await req(s, '/api/undo')).status, 200);
  assert.equal(await exists(dir, 'missions/M-016/mails/Laptop order-2.msg'), false);
  assert.ok(await exists(dir, 'missions/M-016/mails/Laptop order.msg'));
  assert.equal((await req(s, '/api/undo')).status, 200);
  assert.equal(await exists(dir, 'missions/M-016'), false, 'the mission folder is gone');
  assert.equal((await readState(dir)).missions.length, 15);
  // The undone number is not reused.
  const r3 = await upload(s, '/api/mails/new', 'again.eml', await fs.readFile(path.join(FIX, 'plain-ascii.eml')));
  assert.equal(r3.json.id, 'M-017');
}));

test('refusals: wrong extension, damaged file, 26 MB, traversal names, unknown mission, foreign Origin, wrong type', () => withServer(async (s, dir) => {
  const before = await tree(dir);
  const pdf = await upload(s, '/api/missions/M-006/mails', 'budget.pdf', Buffer.from('%PDF-1.4'));
  assert.equal(pdf.status, 400);
  assert.match(pdf.json.error, /"budget\.pdf" is not a mail/);

  const broken = await upload(s, '/api/missions/M-006/mails', 'broken.msg', msgBytes().subarray(0, 700));
  assert.equal(broken.status, 400);
  assert.match(broken.json.error, /damaged/);

  const big = Buffer.alloc(26 * 1024 * 1024, 0x41);
  const tooBig = await upload(s, '/api/missions/M-006/mails', 'big.eml', big);
  assert.equal(tooBig.status, 400);
  assert.match(tooBig.json.error, /too large \(the limit is 25 MB\)/);
  // Without a Content-Length (chunked), the limit is counted while reading.
  const chunked = await req(s, '/api/mails/new?name=big.eml', { headers: { 'Content-Type': 'application/octet-stream' }, body: big });
  assert.equal(chunked.status, 400);
  assert.match(chunked.json.error, /too large/);

  for (const name of ['../../order.txt.eml', '..\\..\\x.eml', 'a/b.eml', '..', 'x\u0000.eml', 'C:evil.eml']) {
    const r = await upload(s, '/api/missions/M-006/mails', name, msgBytes());
    assert.equal(r.status, 400, name);
    assert.match(r.json.error, /file name is not allowed/, name);
  }
  assert.equal((await req(s, '/api/missions/M-006/mails', { headers: { 'Content-Type': 'application/octet-stream' }, body: 'x' })).status, 400, 'no name');
  for (const p of ['/api/missions/..%2F..%2Fx/mails', '/api/missions/M-3/mails', '/api/missions/nope/mails']) {
    assert.equal((await upload(s, p, 'a.msg', msgBytes())).status, 400, p);
  }
  const unknown = await upload(s, '/api/missions/M-099/mails', 'a.msg', msgBytes());
  assert.equal(unknown.status, 400);
  assert.match(unknown.json.error, /There is no mission M-099\./);

  const foreign = await upload(s, '/api/mails/new', 'a.msg', msgBytes(), { Origin: 'http://evil.example' });
  assert.equal(foreign.status, 403);
  assert.equal((await upload(s, '/api/missions/M-006/mails', 'a.msg', msgBytes(), { Origin: 'null' })).status, 403);
  assert.equal((await upload(s, '/api/missions/M-006/mails', 'a.msg', msgBytes(), { Host: 'evil.example' })).status, 403);
  assert.equal((await upload(s, '/api/missions/M-006/mails', 'a.msg', msgBytes(), { 'Content-Type': 'text/plain' })).status, 400);
  assert.equal((await req(s, '/api/mails/new?name=a.msg', { method: 'GET' })).status, 405);

  assert.deepEqual(await tree(dir), before, 'nothing was written');
  // The JSON routes keep their 2 MB limit.
  const json = await req(s, '/api/apply', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'x'.repeat(3 * 1024 * 1024) }) });
  assert.equal(json.status, 400);
  assert.match(json.json.error, /2 MB/);
  // A same-origin upload still works after all that.
  assert.equal((await upload(s, '/api/missions/M-006/mails', 'a.msg', msgBytes(), { Origin: `http://localhost:${s.port}` })).status, 200);
}));

test('attachMail: reserved names are renamed; a mail without a subject is named after its file; date falls back to today', async () => {
  const dir = await freshCopy();
  const r = await attachMail(dir, { id: 'M-3', name: 'CON.msg', bytes: buildMsg({ body: 'no subject here' }) }, opts);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.id, 'M-003');
  assert.equal(r.file, '_CON.msg');
  assert.equal(r.mail, `${TODAY}-con.md`);
  const md = await read(dir, `missions/M-003/mails/${TODAY}-con.md`);
  assert.match(md, /^subject: _CON$/m);
  assert.match(md, new RegExp(`^date: ${TODAY}$`, 'm'));
  // An existing original of the same name is never replaced.
  const sample = await fs.readFile(file(dir, 'missions/M-003/mails/2026-11-09-questionnaire.eml'));
  const r2 = await attachMail(dir, { id: 'M-003', name: '2026-11-09-questionnaire.eml', bytes: await fs.readFile(path.join(FIX, 'plain-ascii.eml')) }, opts);
  assert.equal(r2.file, '2026-11-09-questionnaire-2.eml');
  assert.ok((await fs.readFile(file(dir, 'missions/M-003/mails/2026-11-09-questionnaire.eml'))).equals(sample));
});

test('undo refuses when the saved original was changed since, and tolerates one already deleted', async () => {
  const dir = await freshCopy();
  const r = await attachMail(dir, { id: 'M-006', name: 'a.msg', bytes: msgBytes() }, opts);
  assert.equal(r.ok, true);
  await fs.writeFile(file(dir, 'missions/M-006/mails/a.msg'), 'changed by hand');
  const u = await undoLast(dir, opts);
  assert.equal(u.ok, false);
  assert.match(u.error, /M-006 was changed since; undo it by hand\./);
  assert.ok(await exists(dir, `missions/M-006/mails/${r.mail}`), 'nothing was undone');
  await fs.rm(file(dir, 'missions/M-006/mails/a.msg'));
  const u2 = await undoLast(dir, opts);
  assert.equal(u2.ok, true, u2.error);
  assert.equal(await exists(dir, `missions/M-006/mails/${r.mail}`), false);
});

test('a refused group writes no original: a mail change that fails leaves no file behind', async () => {
  const dir = await freshCopy();
  const before = await tree(dir);
  const r = await attachMail(dir, { id: 'M-099', name: 'a.msg', bytes: msgBytes() }, opts);
  assert.equal(r.ok, false);
  assert.deepEqual(await tree(dir), before);
  // The ordinary change functions still work beside it.
  assert.equal((await applyChanges(dir, { type: 'rank', id: 'M-013', to: 'top' }, opts)).ok, true);
});
