import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startServer } from '../server.mjs';
import { freshCopy, read, write, tree, logEntries, SAMPLE } from './helpers.mjs';

async function withServer(fn) {
  const dir = await freshCopy();
  const s = await startServer({ dataDir: dir, port: 0 });
  try { return await fn(s, dir); } finally { await s.close(); }
}

// Raw request so tests control the path, Host and Origin exactly.
function req(s, p, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: s.port, path: p, method, headers, agent: false }, (res) => {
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
    const r = http.get({ host: '127.0.0.1', port: s.port, path: '/api/events', agent: false }, (res) => {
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
  assert.match(r.text, /not ported yet/);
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
  const s = await startServer({ dataDir: dir, port: 0 });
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
  const srv = await startServer({ dataDir: dir, port: 0 });
  try {
    const post = (path, body) => fetch(srv.url.replace(/\/$/, '') + path, { method: 'POST', body });
    assert.equal((await post('/api/apply', JSON.stringify({ text: 'M-013 to top' }))).status, 200);
    const res = await post('/api/undo', undefined);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).state.order[0], 'M-009');
  } finally { await srv.close(); }
});
