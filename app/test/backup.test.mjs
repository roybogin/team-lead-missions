import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freshCopy } from './helpers.mjs';
import { backupIfDue } from '../lib/backup.mjs';

const parents = [];
after(async () => { for (const p of parents) await fs.rm(p, { recursive: true, force: true }); });

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'missions.mjs');

// A data folder inside its own temp parent, so "backups" lands beside it and is cleaned up with it.
async function setup() {
  const copy = await freshCopy();
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'missions-bk-'));
  parents.push(parent);
  const data = path.join(parent, 'data');
  await fs.rename(copy, data).catch(async () => { await fs.cp(copy, data, { recursive: true }); });
  await fs.writeFile(path.join(data, 'changes.jsonl'), '{"time":"2026-11-01T00:00:00.000Z","by":"cli","lines":[],"files":{}}\n');
  await fs.writeFile(path.join(data, 'missions', 'M-003', 'mails', 'all-bytes.msg'), Buffer.from(Array.from({ length: 256 }, (_, i) => i)));
  return { data, parent, backups: path.join(parent, 'backups') };
}

async function files(dir) {
  const out = new Map();
  async function walk(abs, rel) {
    for (const e of await fs.readdir(abs, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { out.set(r + '/', null); await walk(path.join(abs, e.name), r); } else out.set(r, await fs.readFile(path.join(abs, e.name)));
    }
  }
  await walk(dir, '');
  return out;
}

test('first run copies every file byte for byte', async () => {
  const { data, backups } = await setup();
  const r = await backupIfDue(data, { today: '2026-11-25' });
  assert.equal(r.ok, true);
  assert.equal(r.made, path.join(backups, '2026-11-25'));
  assert.deepEqual(r.removed, []);
  const a = await files(data), b = await files(r.made);
  assert.ok(a.size > 20 && a.has('changes.jsonl') && a.has('missions/M-003/mails/2026-11-09-questionnaire.eml'));
  assert.deepEqual([...b.keys()].sort(), [...a.keys()].sort());
  for (const [k, v] of a) if (v) assert.ok(v.equals(b.get(k)), k);
  assert.equal(b.get('missions/M-003/mails/all-bytes.msg').length, 256);
  assert.deepEqual((await fs.readdir(backups)).sort(), ['2026-11-25']);
});

test('a second run the same day does nothing', async () => {
  const { data, backups } = await setup();
  await backupIfDue(data, { today: '2026-11-25' });
  await fs.writeFile(path.join(data, 'order.txt'), 'M-001\n');
  const r = await backupIfDue(data, { today: '2026-11-25' });
  assert.deepEqual(r, { ok: true, made: null, removed: [] });
  assert.notEqual(await fs.readFile(path.join(backups, '2026-11-25', 'order.txt'), 'utf8'), 'M-001\n');
});

test('a new day beyond keep removes only the oldest dated folder', async () => {
  const { data, backups } = await setup();
  for (let d = 1; d <= 14; d++) await fs.mkdir(path.join(backups, `2026-11-${String(d).padStart(2, '0')}`), { recursive: true });
  const r = await backupIfDue(data, { today: '2026-11-25' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.removed, [path.join(backups, '2026-11-01')]);
  const left = await fs.readdir(backups);
  assert.equal(left.length, 14);
  assert.ok(left.includes('2026-11-25') && left.includes('2026-11-02') && !left.includes('2026-11-01'));
});

test('folders that are not dates are never deleted; a leftover temporary folder is ignored', async () => {
  const { data, backups } = await setup();
  await fs.mkdir(path.join(backups, 'notes'), { recursive: true });
  await fs.mkdir(path.join(backups, '2026-13-45'), { recursive: true });
  await fs.mkdir(path.join(backups, 'old-2026-01-01'), { recursive: true });
  await fs.mkdir(path.join(backups, '.incomplete-2026-11-25-999-abc'), { recursive: true });
  await fs.writeFile(path.join(backups, '.incomplete-2026-11-25-999-abc', 'half.txt'), 'x');
  for (let d = 1; d <= 14; d++) await fs.mkdir(path.join(backups, `2026-10-${String(d).padStart(2, '0')}`));
  const r = await backupIfDue(data, { today: '2026-11-25' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.removed, [path.join(backups, '2026-10-01')]);
  const left = (await fs.readdir(backups)).sort();
  for (const n of ['notes', '2026-13-45', 'old-2026-01-01', '.incomplete-2026-11-25-999-abc', '2026-11-25']) assert.ok(left.includes(n), n);
  assert.equal(left.filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n) && n !== '2026-13-45').length, 14);
});

test('a backup folder inside the data folder is refused; a bad keep is refused', async () => {
  const { data } = await setup();
  const before = await files(data);
  const r = await backupIfDue(data, { backupDir: path.join(data, 'backups'), today: '2026-11-25' });
  assert.equal(r.ok, false);
  assert.match(r.error, /inside the data folder/);
  assert.equal((await backupIfDue(data, { backupDir: data, today: '2026-11-25' })).ok, false);
  assert.deepEqual([...(await files(data)).keys()], [...before.keys()]);
  assert.equal((await backupIfDue(data, { keep: 0, today: '2026-11-25' })).ok, false);
});

test('an unreadable backup folder returns ok:false and does not throw', async () => {
  const { data, parent } = await setup();
  const blocker = path.join(parent, 'blocker');
  await fs.writeFile(blocker, 'a file, not a folder');
  const r = await backupIfDue(data, { backupDir: path.join(blocker, 'sub'), today: '2026-11-25' });
  assert.equal(r.ok, false);
  assert.ok(r.error);
  assert.equal((await backupIfDue(path.join(parent, 'missing'), { today: '2026-11-25' })).ok, false);
});

test('the backup sub-command prints one sentence and exits 0', async () => {
  const { data, backups } = await setup();
  const env = { ...process.env, MISSIONS_TODAY: '2026-11-25' };
  delete env.MISSIONS_DATA;
  const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env });
  const a = run(['--data', data, 'backup']);
  assert.equal(a.status, 0);
  assert.match(a.stdout, /^Backup made at .*2026-11-25\.\n$/);
  const b = run(['--data', data, 'backup']);
  assert.equal(b.status, 0);
  assert.match(b.stdout, /already exists/);
  const c = run(['--data', data, 'backup', '--to', path.join(backups, 'other'), '--keep', '3']);
  assert.equal(c.status, 0);
  assert.match(c.stdout, /other/);
  const bad = run(['--data', data, 'backup', '--to', path.join(data, 'in')]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /inside the data folder/);
});
