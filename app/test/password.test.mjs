// The board's password: the command, the file, and the server's lock. See docs/DESIGN.md, "Protection".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server.mjs';
import { hashPassword, verifyPassword } from '../lib/password.mjs';
import { backupIfDue } from '../lib/backup.mjs';
import { applyChanges, undoLast, checkData } from '../lib/store.mjs';
import { freshCopy, read, exists, logEntries, setTestPassword, loginCookie, TEST_PASSWORD } from './helpers.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'missions.mjs');
const PIPED = 'piped test secret';

function runPassword(dir, input) {
  const env = { ...process.env };
  delete env.MISSIONS_DATA;
  const r = spawnSync(process.execPath, [SCRIPT, '--data', dir, 'password'], { encoding: 'utf8', input, env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

async function withLocked(fn) {
  const dir = await freshCopy();
  await setTestPassword(dir);
  const s = await startServer({ dataDir: dir, port: 0 });
  try { return await fn(s, dir); } finally { await s.close(); }
}
function req(s, p, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: s.port, path: p, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}
const login = (s, password, headers = {}) => req(s, '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ password }) });

test('a hash is scrypt:<N>:<salt>:<hash>, salted, and only the right password verifies', async () => {
  const a = await hashPassword('one secret');
  const b = await hashPassword('one secret');
  assert.match(a, /^scrypt:\d+:[0-9a-f]{32}:[0-9a-f]{64}$/);
  assert.notEqual(a, b);
  assert.equal(await verifyPassword('one secret', a), true);
  assert.equal(await verifyPassword('one secret', b), true);
  assert.equal(await verifyPassword('One secret', a), false);
  assert.equal(await verifyPassword('', a), false);
  assert.equal(await verifyPassword('one secret', 'plain text'), false);
  assert.equal(await verifyPassword('one secret', a.replace(/^scrypt:\d+/, 'scrypt:3')), false);
});

test('the password command writes a valid hash from two piped lines and never prints them', async () => {
  const dir = await freshCopy();
  const r = runPassword(dir, `${PIPED}\n${PIPED}\n`);
  assert.equal(r.code, 0, r.err);
  assert.ok(!(r.out + r.err).includes(PIPED));
  const text = await read(dir, 'password.txt');
  assert.match(text, /^scrypt:\d+:[0-9a-f]+:[0-9a-f]+\n$/);
  assert.ok(!text.includes(PIPED));
  assert.equal(await verifyPassword(PIPED, text), true);
  // a reset needs no old password and replaces the hash; Windows line ends are tolerated
  const again = runPassword(dir, 'next one\r\nnext one\r\n');
  assert.equal(again.code, 0, again.err);
  const next = await read(dir, 'password.txt');
  assert.equal(await verifyPassword('next one', next), true);
  assert.equal(await verifyPassword(PIPED, next), false);
});

test('the password command refuses two different lines, an empty one and a missing folder, and changes nothing', async () => {
  const dir = await freshCopy();
  const differ = runPassword(dir, 'abc\nabd\n');
  assert.equal(differ.code, 1);
  assert.match(differ.err, /differ/);
  assert.ok(!differ.err.includes('abc'));
  assert.equal(runPassword(dir, '\n\n').code, 1);
  assert.equal(runPassword(dir, '').code, 1);
  assert.equal(await exists(dir, 'password.txt'), false);
  assert.equal(runPassword(path.join(dir, 'nope'), 'a\na\n').code, 1);
});

test('the server refuses to start without password.txt and names the command', async () => {
  const dir = await freshCopy();
  await assert.rejects(startServer({ dataDir: dir, port: 0 }), (e) => /missions\.mjs .*password/.test(e.message) && e.message.includes(dir));
});

test('without a session, the API and mail files answer 401 and pages go to /login', () => withLocked(async (s) => {
  for (const p of ['/api/state', '/api/events', '/files/M-003/mails/2026-11-09-questionnaire.eml', '/api/nothing']) {
    const r = await req(s, p);
    assert.equal(r.status, 401, p);
    assert.ok(!/Set-Cookie/i.test(JSON.stringify(r.headers)));
  }
  for (const p of ['/api/apply', '/api/undo', '/api/open', '/api/logout', '/api/mails/new?name=a.eml']) {
    assert.equal((await req(s, p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${s.port}` }, body: '{}' })).status, 401, p);
  }
  for (const p of ['/', '/index.html', '/board.js', '/timelines.js', '/lib/format.mjs', '/login.html', '/nothing']) {
    const r = await req(s, p);
    assert.equal(r.status, 302, p);
    assert.equal(r.headers.location, '/login');
    assert.ok(!r.text.includes('Mission board'));
  }
  assert.equal((await req(s, '/api/state', { headers: { Cookie: 'board_session=' + '0'.repeat(64) } })).status, 401);
}));

test('the login page and its own files are open, plain and need nothing from outside', () => withLocked(async (s) => {
  const page = await req(s, '/login');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /text\/html/);
  assert.match(page.text, /type="password"/);
  assert.match(page.text, /reset/i);
  assert.match(page.text, /missions\.mjs password/);
  assert.ok(!/(https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(page.text.replace(/<\/?[a-z][^>]*>/gi, (t) => t.replace(/xmlns="[^"]*"/, ''))), 'no external address in the text');
  assert.ok(!/src="https?:|href="https?:/.test(page.text));
  for (const p of ['/login.js', '/board.css']) assert.equal((await req(s, p)).status, 200, p);
  assert.match((await req(s, '/board.css')).text, /prefers-color-scheme: dark/);
}));

test('a right password sets an HttpOnly, SameSite=Strict session cookie and opens the board', () => withLocked(async (s) => {
  const r = await login(s, TEST_PASSWORD);
  assert.equal(r.status, 200);
  const cookie = r.headers['set-cookie'][0];
  assert.match(cookie, /^board_session=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/$/);
  assert.ok(!/expires|max-age/i.test(cookie));
  const c = cookie.split(';')[0];
  assert.equal((await req(s, '/api/state', { headers: { Cookie: c } })).status, 200);
  assert.equal((await req(s, '/', { headers: { Cookie: c } })).status, 200);
  assert.equal((await req(s, '/files/M-003/mails/2026-11-09-questionnaire.eml', { headers: { Cookie: c } })).status, 200);
  const other = (await login(s, TEST_PASSWORD)).headers['set-cookie'][0].split(';')[0];
  assert.notEqual(other, c);
}));

test('a wrong password is a 401 after about a second and gives no session', () => withLocked(async (s) => {
  const t = Date.now();
  const r = await login(s, 'not the password');
  assert.equal(r.status, 401);
  assert.ok(Date.now() - t >= 900, 'answered after ' + (Date.now() - t) + ' ms');
  assert.equal(r.headers['set-cookie'], undefined);
  assert.equal((await login(s, 12345)).status, 401);
  assert.equal((await req(s, '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await req(s, '/api/login')).status, 405);
}));

test('login follows the Origin rule of other POSTs', () => withLocked(async (s) => {
  assert.equal((await login(s, TEST_PASSWORD, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await login(s, TEST_PASSWORD, { Host: 'evil.example' })).status, 403);
  assert.equal((await login(s, TEST_PASSWORD, { Origin: `http://localhost:${s.port}` })).status, 200);
}));

test('logout ends the session and its event stream', () => withLocked(async (s) => {
  const cookie = await loginCookie(s.port);
  const ended = new Promise((resolve, reject) => {
    const r = http.get({ host: '127.0.0.1', port: s.port, path: '/api/events', headers: { Cookie: cookie }, agent: false }, (res) => {
      assert.equal(res.statusCode, 200);
      res.resume();
      res.on('end', resolve);
      res.on('close', resolve);
      r.setTimeout(5000, () => reject(new Error('the event stream stayed open')));
    });
    r.on('error', reject);
  });
  await new Promise((r) => setTimeout(r, 100));
  const out = await req(s, '/api/logout', { method: 'POST', headers: { Cookie: cookie } });
  assert.equal(out.status, 200);
  assert.match(out.headers['set-cookie'][0], /^board_session=;.*Max-Age=0/);
  await ended;
  assert.equal((await req(s, '/api/state', { headers: { Cookie: cookie } })).status, 401);
  assert.equal((await req(s, '/', { headers: { Cookie: cookie } })).status, 302);
  assert.equal((await req(s, '/api/logout', { method: 'POST', headers: { Cookie: cookie } })).status, 401);
}));

test('a restarted server forgets every session', async () => {
  const dir = await freshCopy();
  await setTestPassword(dir);
  const first = await startServer({ dataDir: dir, port: 0 });
  const cookie = await loginCookie(first.port);
  await first.close();
  const second = await startServer({ dataDir: dir, port: 0 });
  try {
    assert.equal((await req(second, '/api/state', { headers: { Cookie: cookie } })).status, 401);
  } finally { await second.close(); }
});

test('a reset password counts at once, without restarting the board', () => withLocked(async (s, dir) => {
  const r = runPassword(dir, 'brand new\nbrand new\n');
  assert.equal(r.code, 0, r.err);
  assert.equal((await login(s, TEST_PASSWORD)).status, 401);
  assert.equal((await login(s, 'brand new')).status, 200);
}));

test('password.txt is never logged, untouched by undo, ignored by check, and copied by the backup', async () => {
  const dir = await freshCopy();
  await setTestPassword(dir);
  const before = await read(dir, 'password.txt');
  const r = await applyChanges(dir, [{ type: 'move', id: 'M-013', where: 'above', other: 'M-009' }], { by: 'test' });
  assert.ok(r.ok, r.error);
  assert.ok(!(await logEntries(dir)).some((e) => JSON.stringify(e).includes('password')));
  assert.ok((await undoLast(dir, { by: 'test' })).ok);
  assert.equal(await read(dir, 'password.txt'), before);
  const c = await checkData(dir);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.warnings, []);
  const b = await backupIfDue(dir, { backupDir: path.join(dir, '..', path.basename(dir) + '-backups'), today: '2026-11-25' });
  assert.ok(b.ok && b.made, b.error);
  assert.equal(await read(b.made, 'password.txt'), before);
});
