// Keeps AGENT-GUIDE.md true: runs every example command in it, in order, on one copy of the sample data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SAMPLE } from './helpers.mjs';
import { parseChangeLine } from '../lib/changes.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PREFIX = 'node app/missions.mjs';
const MAIL_FILE = path.join(ROOT, 'app', 'test', 'fixtures', 'plain-ascii.eml');

// Split a command into words the way cmd.exe does for these examples: double quotes group, backslashes are literal.
function words(cmd) {
  const out = [];
  let cur = '', open = false, any = false;
  for (const ch of cmd) {
    if (ch === '"') { open = !open; any = true; } else if (!open && /\s/.test(ch)) { if (any) out.push(cur); cur = ''; any = false; } else { cur += ch; any = true; }
  }
  assert.ok(!open, `unbalanced quotes in: ${cmd}`);
  if (any) out.push(cur);
  return out;
}

// Every line starting with the program, from fenced blocks; a block opened with ```refused must be refused.
function examples(md) {
  const found = [];
  let fence = null;
  for (const line of md.split(/\r?\n/)) {
    const f = /^```(\w*)\s*$/.exec(line);
    if (f) { fence = fence === null ? f[1] : null; continue; }
    if (fence !== null && line.startsWith(PREFIX)) found.push({ cmd: line.trim(), refused: fence === 'refused' });
  }
  return found;
}

test('every command in AGENT-GUIDE.md runs against a copy of the sample data', async () => {
  const md = await fs.readFile(path.join(ROOT, 'AGENT-GUIDE.md'), 'utf8');
  const list = examples(md);
  assert.ok(list.length >= 25, 'the guide should show many commands');
  assert.ok(list.some((e) => e.refused), 'the guide should mark at least one refused example');
  for (const c of ['people', 'person', 'away']) assert.ok(list.some((e) => words(e.cmd)[4] === c), `the guide shows no ${c} command`);
  assert.ok(list.some((e) => words(e.cmd)[4] === 'away' && words(e.cmd).includes('--days')), 'the guide shows no away --days command');
  assert.ok(list.some((e) => words(e.cmd)[4] === 'person' && words(e.cmd).includes('--json')), 'the guide shows no person --json command');

  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'missions-guide-'));
  try {
    const data = path.join(parent, 'data');
    await fs.cp(SAMPLE, data, { recursive: true });
    const env = { ...process.env, MISSIONS_TODAY: '2026-11-25' };
    delete env.MISSIONS_DATA;
    for (const { cmd, refused } of list) {
      const w = words(cmd).map((x) => (x === 'DATA_FOLDER' ? data : x.replace('MAIL_FILE', MAIL_FILE)));
      assert.ok(w.includes(data), `the example names no data folder: ${cmd}`);
      const r = spawnSync(process.execPath, w.slice(1), { cwd: ROOT, encoding: 'utf8', env });
      assert.equal(r.status, refused ? 1 : 0, `${cmd}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
      if (refused) assert.ok(r.stderr.trim(), `a refused example should say why: ${cmd}`);
    }
    const check = spawnSync(process.execPath, ['app/missions.mjs', '--data', data, 'check'], { cwd: ROOT, encoding: 'utf8', env });
    assert.equal(check.status, 0, check.stderr);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test('AGENT-GUIDE.md shows a line for every kind of change', async () => {
  const md = await fs.readFile(path.join(ROOT, 'AGENT-GUIDE.md'), 'utf8');
  const kinds = new Set();
  for (const { cmd, refused } of examples(md)) {
    const w = words(cmd);
    if (refused || w[2] !== '--data' || w[4] !== 'apply') continue;
    for (const line of w.slice(5).filter((x, i, a) => !x.startsWith('--') && a[i - 1] !== '--by')) {
      const r = parseChangeLine(line);
      assert.equal(r.ok, true, `${line}: ${r.error}`);
      for (const c of r.changes) kinds.add(c.type === 'notes' ? (c.find ? 'notes edit' : 'notes replace') : c.type);
    }
  }
  for (const k of ['set', 'move', 'rank', 'person', 'note', 'notes edit', 'notes replace', 'period', 'link', 'mail', 'attach', 'new', 'person-new', 'person-entry', 'person-set']) {
    assert.ok(kinds.has(k), `the guide shows no line for ${k}`);
  }
});
