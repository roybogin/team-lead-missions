import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startServer } from '../server.mjs';
import { setTestPassword, loginCookie, freshCopy, read, write, tree, logEntries, SAMPLE } from './helpers.mjs';

// Starts a server on the copy with a password set, and logs in; `s.cookie` is what the requests below send.
async function start(dir, opts = {}) {
  await setTestPassword(dir);
  const s = await startServer({ dataDir: dir, port: 0, ...opts });
  s.cookie = await loginCookie(s.port);
  return s;
}

async function withServer(fn) {
  const dir = await freshCopy();
  const s = await start(dir);
  try { return await fn(s, dir); } finally { await s.close(); }
}

// Raw request so tests control the path, Host and Origin exactly.
function req(s, p, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: s.port, path: p, method, headers: { ...(s.cookie ? { Cookie: s.cookie } : {}), ...headers }, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks), text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}
const post = (s, p, obj, headers = {}) => req(s, p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof obj === 'string' ? obj : JSON.stringify(obj) });
const json = (r) => JSON.parse(r.text);

// Opens /api/events; resolves helpers to wait for the next `changed` event.
function openEvents(s) {
  return new Promise((resolve, reject) => {
    const r = http.get({ host: '127.0.0.1', port: s.port, path: '/api/events', headers: { Cookie: s.cookie }, agent: false }, (res) => {
      let seen = 0;
      let buf = '';
      const waiters = [];
      res.setEncoding('utf8');
      res.on('data', (d) => {
        buf += d;
        const n = buf.split('event: changed').length - 1;
        if (n > seen) { seen = n; waiters.splice(0).forEach((w) => w()); }
      });
      resolve({
        res,
        status: res.statusCode,
        type: res.headers['content-type'],
        count: () => seen,
        next: (ms = 3000) => new Promise((ok, no) => {
          const t = setTimeout(() => no(new Error('no changed event within ' + ms + ' ms')), ms);
          waiters.push(() => { clearTimeout(t); ok(); });
        }),
        close: () => r.destroy(),
      });
    });
    r.on('error', reject);
  });
}

test('state: 15 missions, 14 in order, a log array', () => withServer(async (s) => {
  const r = await req(s, '/api/state');
  assert.equal(r.status, 200);
  assert.match(r.headers['cache-control'], /no-store/);
  const b = json(r);
  assert.equal(b.missions.length, 15);
  assert.equal(b.order.length, 14);
  assert.ok(Array.isArray(b.log));
}));

test('apply with text moves a mission, answers with lines and state, and writes order.txt', () => withServer(async (s, dir) => {
  const r = await post(s, '/api/apply', { text: 'M-013 above M-009' });
  assert.equal(r.status, 200);
  const b = json(r);
  assert.equal(b.ok, true);
  assert.ok(b.lines.length > 0);
  assert.equal(b.state.order[0], 'M-013');
  assert.ok(Array.isArray(b.state.log));
  assert.equal(b.state.log[0].by, 'board');
  assert.equal(b.state.log[0].files, undefined);
  assert.equal((await read(dir, 'order.txt')).split(/\r?\n/).filter(Boolean)[0], 'M-013');
  const again = json(await req(s, '/api/state'));
  assert.equal(again.order[0], 'M-013');
}));

test('apply with a change list works; an invalid change is a 400 and changes nothing', () => withServer(async (s, dir) => {
  const ok = await post(s, '/api/apply', { changes: [{ type: 'rank', id: 'M-010', to: 'top' }, { type: 'set', id: 'M-010', field: 'length', value: 'long' }] });
  assert.equal(ok.status, 200);
  assert.equal(json(ok).state.order[0], 'M-010');
  assert.equal((await logEntries(dir)).length, 1);

  const before = await tree(dir);
  const bad = await post(s, '/api/apply', { changes: [{ type: 'rank', id: 'M-001', to: 'top' }, { type: 'set', id: 'M-099', field: 'status', value: 'done' }] });
  assert.equal(bad.status, 400);
  const b = json(bad);
  assert.equal(b.ok, false);
  assert.match(b.error, /M-099/);
  assert.match(b.error, /\.$/);
  assert.deepEqual(await tree(dir), before);

  const badText = await post(s, '/api/apply', { text: 'blah blah' });
  assert.equal(badText.status, 400);
  assert.equal((await post(s, '/api/apply', { nothing: 1 })).status, 400);
  assert.deepEqual(await tree(dir), before);
}));

test('undo reverts the last change', () => withServer(async (s, dir) => {
  const orderBefore = await read(dir, 'order.txt');
  await post(s, '/api/apply', { text: 'M-013 above M-009' });
  assert.notEqual(await read(dir, 'order.txt'), orderBefore);
  const r = await post(s, '/api/undo', {});
  assert.equal(r.status, 200);
  const b = json(r);
  assert.equal(b.ok, true);
  assert.equal(b.state.order[0], 'M-009');
  assert.equal(await read(dir, 'order.txt'), orderBefore);
  const again = await post(s, '/api/undo', {});
  assert.equal(again.status, 400);
  assert.equal(json(again).ok, false);
}));

test('Host and Origin checks', () => withServer(async (s) => {
  assert.equal((await req(s, '/api/state', { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await req(s, '/api/state', { headers: { Host: 'localhost' } })).status, 403);
  assert.equal((await req(s, '/api/state', { headers: { Host: `localhost:${s.port + 1}` } })).status, 403);
  assert.equal((await req(s, '/api/state', { headers: { Host: `localhost:${s.port}` } })).status, 200);
  assert.equal((await req(s, '/api/state', { headers: { Host: `127.0.0.1:${s.port}` } })).status, 200);

  assert.equal((await post(s, '/api/apply', { text: 'M-013 above M-009' }, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await post(s, '/api/apply', { text: 'M-013 above M-009' }, { Origin: 'null' })).status, 403);
  assert.equal((await post(s, '/api/apply', { text: 'M-013 above M-009' }, { Origin: `http://localhost:${s.port + 1}` })).status, 403);
  assert.equal(json(await req(s, '/api/state')).order[0], 'M-009', 'refused posts changed nothing');
  assert.equal((await post(s, '/api/apply', { text: 'M-013 above M-009' }, { Origin: `http://localhost:${s.port}` })).status, 200);
  assert.equal((await post(s, '/api/apply', { text: 'M-013 below M-009' })).status, 200);
}));

test('path attacks are refused and never return outside content', () => withServer(async (s) => {
  const secretAgents = await fs.readFile(path.join(SAMPLE, '..', 'AGENTS.md'), 'utf8');
  const attacks = [
    '/files/M-003/mails/..%2F..%2F..%2Forder.txt',
    '/files/M-003/mails/..%5C..%5C..%5Corder.txt',
    '/files/M-003/mails/../../../order.txt',
    '/files/..%2F..%2Fetc/mails/x',
    '/files/M-003/mails/%2e%2e',
    '/files/not-an-id/mails/x',
    '/files/M-3/mails/x',
    '/files/M-003/mails/a%00b',
    '/..%2f..%2fAGENTS.md',
    '/%2e%2e/AGENTS.md',
    '/%2e%2e%2fAGENTS.md',
    '/..%5cAGENTS.md',
    '/sub%5c..%5c..%5cAGENTS.md',
    '/sub\\..\\..\\AGENTS.md',
    '//AGENTS.md',
    '/%',
  ];
  for (const p of attacks) {
    const r = await req(s, p);
    assert.ok(r.status === 400 || r.status === 404, `${p} gave ${r.status}`);
    assert.ok(!r.text.includes('M-001') && !r.text.includes(secretAgents.slice(0, 40)), `${p} leaked content`);
  }
  // The strict ones must be 400, not merely absent.
  for (const p of ['/files/M-003/mails/..%2F..%2F..%2Forder.txt', '/files/..%2F..%2Fetc/mails/x', '/..%2f..%2fAGENTS.md', '/%2e%2e/AGENTS.md', '/sub%5cx', '/files/not-an-id/mails/x']) {
    assert.equal((await req(s, p)).status, 400, p);
  }
}));

test('a mail file is served as a download with its bytes', () => withServer(async (s) => {
  const bytes = await fs.readFile(path.join(SAMPLE, 'missions', 'M-003', 'mails', '2026-11-09-questionnaire.eml'));
  const r = await req(s, '/files/M-003/mails/2026-11-09-questionnaire.eml');
  assert.equal(r.status, 200);
  assert.ok(r.buf.equals(bytes));
  assert.match(r.headers['content-disposition'], /^attachment/);
  assert.equal((await req(s, '/files/M-003/mails/nope.eml')).status, 404);
  assert.equal((await req(s, '/files/M-099/mails/x.eml')).status, 404);
}));

test('static files and unknown routes', () => withServer(async (s) => {
  const r = await req(s, '/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /^text\/html/);
  assert.match(r.headers['cache-control'], /no-store/);
  assert.match(r.text, /Mission board/);
  assert.equal((await req(s, '/index.html')).status, 200);
  assert.equal((await req(s, '/nothing-here.js')).status, 404);
  assert.equal((await req(s, '/api/nothing')).status, 404);
  assert.equal((await req(s, '/api/state', { method: 'DELETE' })).status, 405);
  const e = await req(s, '/nothing-here.js');
  assert.equal(json(e).ok, false);
  assert.ok(!/at .*\.mjs|node:internal/.test(e.text));
}));

test('events: a changed event after an edit on disk and after an API apply', () => withServer(async (s, dir) => {
  const ev = await openEvents(s);
  try {
    assert.equal(ev.status, 200);
    assert.match(ev.type, /text\/event-stream/);
    const first = ev.next();
    const md = await read(dir, 'missions/M-001/mission.md');
    await write(dir, 'missions/M-001/mission.md', md.replace(/^title: .*/m, 'title: Edited by hand'));
    await first;
    const n = ev.count();
    const second = ev.next();
    await post(s, '/api/apply', { text: 'M-013 above M-009' });
    await second;
    assert.ok(ev.count() > n);
  } finally { ev.close(); }
}));

test('events: an in-place edit after an atomic (rename) write still refreshes the board', () => withServer(async (s, dir) => {
  const ev = await openEvents(s);
  try {
    const f = path.join(dir, 'missions/M-001/mission.md');
    const md = await fs.readFile(f, 'utf8');
    // atomic write, as the app does: temp file then rename over the original
    const first = ev.next();
    await fs.writeFile(f + '.tmp', md.replace(/^title: .*/m, 'title: Atomic'));
    await fs.rename(f + '.tmp', f);
    await first;
    await new Promise((r) => setTimeout(r, 600)); // let the debounce settle
    // an editor that writes in place: same inode, no rename
    for (let i = 0; i < 3; i++) {
      const n = ev.count();
      const next = ev.next(4000);
      await fs.writeFile(f, md.replace(/^title: .*/m, 'title: In place ' + i));
      await next;
      assert.ok(ev.count() > n);
      await new Promise((r) => setTimeout(r, 600));
    }
  } finally { ev.close(); }
}));

test('oversized body and invalid JSON are 400; simultaneous applies both succeed', () => withServer(async (s, dir) => {
  const big = await post(s, '/api/apply', JSON.stringify({ text: 'x'.repeat(2 * 1024 * 1024 + 10) }));
  assert.equal(big.status, 400);
  assert.match(json(big).error, /too large/);
  const bad = await post(s, '/api/apply', '{not json');
  assert.equal(bad.status, 400);
  assert.match(json(bad).error, /JSON/);
  assert.equal((await post(s, '/api/apply', '[1,2]')).status, 400);
  assert.equal((await logEntries(dir)).length, 0);

  const [a, b] = await Promise.all([
    post(s, '/api/apply', { text: 'M-013 above M-009' }),
    post(s, '/api/apply', { text: 'M-010 to top' }),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const log = await logEntries(dir);
  assert.equal(log.length, 2);
  const lines = log.flatMap((e) => e.lines).join('\n');
  assert.match(lines, /M-013/);
  assert.match(lines, /M-010/);
}));

test('close() ends event streams and frees the port', async () => {
  const dir = await freshCopy();
  const s = await start(dir);
  const ev = await openEvents(s);
  await s.close();
  await new Promise((r) => (ev.res.destroyed || ev.res.readableEnded ? r() : ev.res.once('close', r).once('end', r)));
  await assert.rejects(req(s, '/api/state'));
  const again = await startServer({ dataDir: dir, port: s.port });
  await again.close();
  await assert.rejects(startServer({ dataDir: path.join(dir, 'nope'), port: 0 }), /no data folder/);
});

test('undo works with an empty request body', async () => {
  const dir = await freshCopy();
  const srv = await start(dir);
  try {
    const post = (path, body) => fetch(srv.url.replace(/\/$/, '') + path, { method: 'POST', body, headers: { Cookie: srv.cookie } });
    assert.equal((await post('/api/apply', JSON.stringify({ text: 'M-013 to top' }))).status, 200);
    const res = await post('/api/undo', undefined);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).state.order[0], 'M-009');
  } finally { await srv.close(); }
});

// ---- POST /api/open ----

import { makeOpener } from '../server.mjs';
import { EventEmitter } from 'node:events';

async function withOpenServer(fn, { opts = {} } = {}) {
  const dir = await freshCopy();
  const calls = [];
  const opener = async (p) => { calls.push(p); };
  const s = await start(dir, { opener, ...opts });
  try { return await fn(s, dir, calls); } finally { await s.close(); }
}
const own = (s) => ({ Origin: `http://localhost:${s.port}`, Host: `localhost:${s.port}` });
const open = (s, body, headers) => post(s, '/api/open', body, headers ?? own(s));

// Gives M-003 extra links, a note with paths, and a mail original, then returns nothing.
async function seedOpen(dir, links, notes) {
  const f = 'missions/M-003/mission.md';
  let text = await read(dir, f);
  text = text.replace(/^(link: .*\r?\n)+/m, links.map((l) => `link: ${l}\n`).join(''));
  text = text.replace(/\n---\r?\n[\s\S]*$/, '\n---\n' + notes + '\n');
  await write(dir, f, text);
}

test('open: a link, a mail original and a note path each reach the opener exactly', () => withOpenServer(async (s, dir, calls) => {
  const r1 = await open(s, { id: 'M-003', link: 1 });
  assert.equal(r1.status, 200);
  assert.deepEqual(json(r1), { ok: true, opened: '\\\\share\\missions\\M-003' });
  const r2 = await open(s, { id: 'M-003', mail: '2026-11-09-questionnaire.eml' });
  assert.equal(r2.status, 200);
  const mailPath = path.join(dir, 'missions', 'M-003', 'mails', '2026-11-09-questionnaire.eml');
  assert.equal(json(r2).opened, mailPath);
  const r3 = await open(s, { id: 'M-003', note: '\\\\share\\missions\\M-003\\answers-v3.docx' });
  assert.equal(r3.status, 200);
  assert.deepEqual(calls, ['\\\\share\\missions\\M-003', mailPath, '\\\\share\\missions\\M-003\\answers-v3.docx']);
}));

test('open: things that are not in the mission are refused and nothing is opened', () => withOpenServer(async (s, dir, calls) => {
  await seedOpen(dir, ['Web | https://example.org/a', 'Rel | folder\\file.docx', 'Ok | \\\\share\\a\\b.docx'], 'Path: \\\\share\\a\\b.docx.exe and C:\\work\\plan.docx.');
  const bodies = [
    { id: 'M-003', link: 3 }, { id: 'M-003', link: -1 }, { id: 'M-003', link: 1.5 }, { id: 'M-003', link: '2' },
    { id: 'M-003', link: 0 }, { id: 'M-003', link: 1 },            // web and relative
    { id: 'M-003', mail: 'nope.msg' }, { id: 'M-003', mail: '2026-11-09-questionnaire.md' }, { id: 'M-003', mail: '../mission.md' },
    { id: 'M-003', mail: '..\\..\\mission.md' }, { id: 'M-003', mail: 5 },
    { id: 'M-003', note: 'D:\\not\\there.docx' },
    { id: 'M-003', note: '\\\\share\\a\\b' },           // only the start of a longer path
    { id: 'M-003', note: 'C:\\work\\plan' },            // prefix
    { id: 'M-003', note: '' }, { id: 'M-003', note: 7 },
    { id: 'M-099', link: 0 }, { id: '../M-003', link: 0 }, { link: 0 }, { id: 'M-003' },
    { id: 'M-003', link: 2, note: 'C:\\work\\plan.docx' },
  ].filter(Boolean);
  for (const b of bodies) {
    const r = await open(s, b);
    assert.equal(r.status, 400, JSON.stringify(b));
    assert.equal(json(r).ok, false);
    assert.match(json(r).error, /\S+ \S+/, 'a sentence');
  }
  assert.equal((await open(s, { id: 'M-003', link: 0 })).status, 400);
  assert.deepEqual(calls, []);
}));

test('open: http targets, relative paths and odd shapes are refused', () => withOpenServer(async (s, dir, calls) => {
  const targets = ['https://example.org/a', 'http://example.org/b', 'folder\\file.docx', 'file.docx', './x.docx', 'C:file.docx', 'C:/work/file.docx', '\\\\server', '\\\\?\\C\\x', '\\\\.\\pipe\\x', 'mailto:a@b.c', 'file:///etc/passwd'];
  await seedOpen(dir, targets.map((t, i) => `T${i} | ${t}`), 'x');
  for (let i = 0; i < targets.length; i++) {
    const r = await open(s, { id: 'M-003', link: i });
    assert.equal(r.status, 400, targets[i]);
  }
  assert.deepEqual(calls, []);
}));

test('open: every blocked extension is refused, in every disguise', () => withOpenServer(async (s, dir, calls) => {
  const exts = 'exe com bat cmd ps1 psm1 vbs vbe js jse wsf wsh msi msp scr lnk hta cpl jar reg pif url dll sys application gadget appref-ms'.split(' ');
  const targets = [];
  for (const e of exts) targets.push(`C:\\work\\f.${e}`, `\\\\share\\x\\f.${e.toUpperCase()}`, `C:\\work\\f.${e}.`, `C:\\work\\f.${e} `, `C:\\work\\f.${e}. . `, `\\\\share\\x\\f.${e}\\`);
  targets.push('C:\\work\\file.txt:evil.exe', 'C:\\work\\file.txt:stream', '\\\\share\\x\\file.txt:evil', 'C:\\work\\f.EXE', 'C:\\work\\f.Exe.', 'C:\\a\tb.docx', 'C:\\a\u0000b.docx', 'C:\\a\u001bb.docx');
  const links = targets.map((t, i) => `T${i} | ${t}`).filter((l) => !/[\u0000-\u001f]/.test(l));
  await seedOpen(dir, links, 'x');
  const stored = (await json(await req(s, '/api/state')).missions.find((m) => m.id === 'M-003')).links;
  assert.equal(stored.length, links.length);
  for (let i = 0; i < stored.length; i++) {
    const r = await open(s, { id: 'M-003', link: i });
    assert.equal(r.status, 400, stored[i].target);
  }
  // The same through a note, including control characters sent straight in the body.
  for (const t of ['C:\\work\\f.exe', 'C:\\work\\f.bat.', 'C:\\work\\a.txt:evil.exe']) {
    await write(dir, 'missions/M-003/mission.md', (await read(dir, 'missions/M-003/mission.md')) + '\n' + t + '\n');
    assert.equal((await open(s, { id: 'M-003', note: t })).status, 400, t);
  }
  for (const t of ['C:\\a\tb.docx', 'C:\\a\u0000b.docx', 'C:\\a\nb.docx']) assert.equal((await open(s, { id: 'M-003', note: t })).status, 400);
  const blocked = await open(s, { id: 'M-003', link: 0 });
  assert.equal(json(blocked).error, 'This kind of file is not opened from the board; copy the path and open it yourself.');
  assert.deepEqual(calls, []);
}));

test('open: a blocked extension on a mail original is refused too', () => withOpenServer(async (s, dir, calls) => {
  await write(dir, 'missions/M-003/mails/2026-11-20-bad.md', 'subject: Bad\nfrom: x\ndate: 2026-11-20\nfile: bad.exe\n\nbody\n');
  await write(dir, 'missions/M-003/mails/bad.exe', 'MZ');
  const r = await open(s, { id: 'M-003', mail: 'bad.exe' });
  assert.equal(r.status, 400);
  assert.deepEqual(calls, []);
}));

test('open: missing Origin, foreign Origin, wrong Host, GET and bad JSON are refused', () => withOpenServer(async (s, dir, calls) => {
  const body = { id: 'M-003', link: 1 };
  const good = own(s);
  assert.equal((await open(s, body, { Host: good.Host })).status, 403, 'no Origin');
  assert.equal((await open(s, body, { Host: good.Host, Origin: 'http://evil.example' })).status, 403);
  assert.equal((await open(s, body, { Host: good.Host, Origin: `http://localhost:${s.port + 1}` })).status, 403);
  assert.equal((await open(s, body, { Host: good.Host, Origin: 'null' })).status, 403);
  assert.equal((await open(s, body, { Host: good.Host, Origin: `https://localhost:${s.port}` })).status, 403);
  assert.equal((await open(s, body, { Host: 'evil.example', Origin: good.Origin })).status, 403);
  assert.equal((await open(s, body, { Host: `localhost:${s.port + 1}`, Origin: good.Origin })).status, 403);
  assert.equal((await req(s, '/api/open', { headers: good })).status, 405);
  assert.equal((await req(s, '/api/open', { method: 'PUT', headers: good, body: JSON.stringify(body) })).status, 405);
  for (const bad of ['{nope', '', '[]', '"x"', 'null']) assert.equal((await open(s, bad)).status, 400, bad);
  assert.deepEqual(calls, []);
  // And the same request with a proper Origin works, with either host spelling.
  assert.equal((await open(s, body, { Host: `127.0.0.1:${s.port}`, Origin: `http://127.0.0.1:${s.port}` })).status, 200);
  assert.equal(calls.length, 1);
}));

test('open: awkward characters reach the opener byte for byte as one argument', () => withOpenServer(async (s, dir, calls) => {
  const nasty = [
    '\\\\srv\\sh\\a b & c %PATH% ^x "q" \'s\' ; `id` $(id) ü ñ שלום.docx',
    'C:\\My Docs\\a&b|c<d>e;f`g$(h).xlsx',
    '\\\\srv\\sh\\%USERPROFILE%\\100%\\^&.pdf',
    '/tmp/a b/c&d;e`f$(g) é.txt',
  ];
  await seedOpen(dir, nasty.map((t, i) => `N${i} | ${t}`), 'x');
  for (let i = 0; i < nasty.length; i++) {
    if (nasty[i].startsWith('/tmp')) continue; // does not exist: checked below
    assert.equal((await open(s, { id: 'M-003', link: i })).status, 200, nasty[i]);
  }
  assert.deepEqual(calls, nasty.filter((t) => !t.startsWith('/tmp')));
  assert.equal((await open(s, { id: 'M-003', link: 3 })).status, 400, 'a missing local file is reported');
  const real = path.join(dir, 'weird name & `x` $(y) ü.txt');
  await fs.writeFile(real, 'hi');
  await seedOpen(dir, [`Real | ${real}`], `see ${real}`);
  calls.length = 0;
  assert.equal((await open(s, { id: 'M-003', link: 0 })).status, 200);
  assert.equal((await open(s, { id: 'M-003', note: real })).status, 200);
  assert.deepEqual(calls, [real, real]);
}));

test('open: a note path is matched as a whole path', () => withOpenServer(async (s, dir, calls) => {
  await seedOpen(dir, ['A | \\\\share\\a'], 'Plan (\\\\share\\folder\\my plan.docx), and C:\\work\\sheet.xlsx.\n- \\\\nas\\team\\list.txt');
  for (const p of ['\\\\share\\folder\\my plan.docx', 'C:\\work\\sheet.xlsx', '\\\\nas\\team\\list.txt']) assert.equal((await open(s, { id: 'M-003', note: p })).status, 200, p);
  for (const p of ['\\\\share\\folder\\my plan', 'C:\\work\\sheet', 'work\\sheet.xlsx', ':\\work\\sheet.xlsx']) assert.equal((await open(s, { id: 'M-003', note: p })).status, 400, p);
  assert.equal(calls.length, 3);
}));

test('open: a network path is never looked at; a Windows server refuses POSIX paths; an opener failure is a sentence', async () => {
  await withOpenServer(async (s, dir, calls) => {
    await seedOpen(dir, ['U | \\\\no-such-host\\share\\file.docx', 'P | /etc/hostname'], 'x');
    assert.equal((await open(s, { id: 'M-003', link: 0 })).status, 200);
    assert.equal((await open(s, { id: 'M-003', link: 1 })).status, 400);
    assert.deepEqual(calls, ['\\\\no-such-host\\share\\file.docx']);
  }, { opts: { platform: 'win32' } });
  const dir = await freshCopy();
  const s = await start(dir, { opener: async () => { throw new Error('boom ' + dir); } });
  try {
    const r = await open(s, { id: 'M-003', link: 1 });
    assert.equal(r.status, 400);
    assert.match(json(r).error, /could not open/);
    assert.ok(!r.text.includes(dir));
  } finally { await s.close(); }
});

test('default opener: one explorer.exe / xdg-open / open call, no shell, one path argument', async () => {
  const target = '\\\\srv\\sh\\a b & c %PATH% ^x "q".docx';
  const seen = {};
  for (const [platform, command] of [['win32', 'explorer.exe'], ['linux', 'xdg-open'], ['darwin', 'open']]) {
    const log = [];
    const fake = (cmd, args, options) => {
      const child = new EventEmitter();
      child.unref = () => log.push('unref');
      log.push({ cmd, args, options });
      process.nextTick(() => child.emit('spawn'));
      return child;
    };
    await makeOpener({ spawn: fake, platform })(target);
    assert.deepEqual(log[0], { cmd: command, args: [target], options: { shell: false, detached: true, stdio: 'ignore' } });
    assert.deepEqual(log[1], 'unref');
    assert.equal(log.length, 2);
    seen[platform] = command;
  }
  // A program that cannot be started rejects instead of crashing the server.
  const failing = (cmd) => { const c = new EventEmitter(); c.unref = () => {}; process.nextTick(() => c.emit('error', new Error('ENOENT'))); return c; };
  await assert.rejects(makeOpener({ spawn: failing, platform: 'linux' })('/x'));
  await assert.rejects(makeOpener({ spawn: () => { throw new Error('nope'); }, platform: 'linux' })('/x'));
  // Without an injected spawn it uses child_process.spawn, looked up when called.
  const cp = (await import('node:child_process')).default;
  const original = cp.spawn;
  const calls = [];
  cp.spawn = (...a) => { calls.push(a); const c = new EventEmitter(); c.unref = () => {}; process.nextTick(() => c.emit('spawn')); return c; };
  try { await makeOpener({ platform: 'win32' })('C:\\x\\y.docx'); } finally { cp.spawn = original; }
  assert.deepEqual(calls, [['explorer.exe', ['C:\\x\\y.docx'], { shell: false, detached: true, stdio: 'ignore' }]]);
});

test('a notes change whose expect is out of date is a 400 with a code and the current notes', () => withServer(async (s, dir) => {
  await post(s, '/api/apply', { changes: [{ type: 'note', id: 'M-005', text: 'agent line' }] });
  const before = await tree(dir);
  const r = await post(s, '/api/apply', { changes: [{ type: 'notes', id: 'M-005', text: 'mine', expect: 'what the editor started from' }] });
  assert.equal(r.status, 400);
  const body = json(r);
  assert.equal(body.ok, false);
  assert.equal(body.code, 'notes-changed');
  assert.match(body.error, /changed by someone else/);
  assert.ok(body.notes.endsWith('agent line\n'));
  assert.deepEqual(await tree(dir), before);
}));

test('the board gets people and today from /api/state, and only history.mjs and format.mjs from /lib', async () => {
  await withServer(async (s) => {
    const state = json(await req(s, '/api/state'));
    assert.ok(Array.isArray(state.people) && state.people.some((p) => p.name === 'Amir'));
    assert.match(state.today, /^\d{4}-\d{2}-\d{2}$/);
    for (const name of ['history.mjs', 'format.mjs']) {
      const r = await req(s, '/lib/' + name);
      assert.equal(r.status, 200);
      assert.match(r.headers['content-type'], /javascript/);
    }
    assert.equal((await req(s, '/lib/store.mjs')).status, 404);
    assert.equal((await req(s, '/lib/changes.mjs')).status, 404);
    assert.equal((await req(s, '/lib/')).status, 404);
    assert.equal((await req(s, '/lib/history.mjs/x')).status, 404);
    assert.equal((await req(s, '/lib/..%2Fserver.mjs')).status, 400);
    assert.equal((await req(s, '/lib/%2e%2e/server.mjs')).status, 404);
  });
});
