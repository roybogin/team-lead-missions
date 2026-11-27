// Shared test helpers: every test works on a fresh copy of sample-data/ under the temp folder.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after } from 'node:test';
import { writePasswordFile } from '../lib/password.mjs';

export const SAMPLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'sample-data');
export const TODAY = '2026-11-25';
export const SAMPLE_ORDER = ['M-009', 'M-001', 'M-003', 'M-002', 'M-006', 'M-014', 'M-005', 'M-012', 'M-004', 'M-008', 'M-011', 'M-010', 'M-007', 'M-013'];

const made = [];
after(async () => { for (const d of made) await fs.rm(d, { recursive: true, force: true }); });

export async function freshCopy() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'missions-test-'));
  made.push(dir);
  await fs.cp(SAMPLE, dir, { recursive: true });
  return dir;
}

// An invented password for the temporary copies; the tests log in with it for real.
export const TEST_PASSWORD = 'sample pass 123';
export const setTestPassword = (dir, password = TEST_PASSWORD) => writePasswordFile(dir, password);

// Log in to a running server; returns the value for a Cookie header.
export async function loginCookie(port, password = TEST_PASSWORD) {
  const res = await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  if (res.status !== 200) throw new Error('test login failed with ' + res.status);
  return res.headers.get('set-cookie').split(';')[0];
}

export const file = (dir, rel) => path.join(dir, ...rel.split('/'));
export const read = (dir, rel) => fs.readFile(file(dir, rel), 'utf8');
export const write = (dir, rel, text) => fs.writeFile(file(dir, rel), text);
export async function exists(dir, rel) {
  try { await fs.stat(file(dir, rel)); return true; } catch { return false; }
}

// Every file and folder with its content, inode and modification time: a rewrite changes the inode.
export async function tree(dir) {
  const out = {};
  async function walk(abs, rel) {
    const st = await fs.stat(abs, { bigint: true });
    if (st.isDirectory()) {
      const names = (await fs.readdir(abs)).sort();
      out[rel + '/'] = { names: names.join('|'), mtime: String(st.mtimeNs) };
      for (const n of names) await walk(path.join(abs, n), rel ? rel + '/' + n : n);
    } else {
      out[rel] = { text: await fs.readFile(abs, 'utf8'), ino: String(st.ino), mtime: String(st.mtimeNs), size: String(st.size) };
    }
  }
  await walk(dir, '');
  return out;
}

export async function logEntries(dir) {
  const text = await fs.readFile(path.join(dir, 'changes.jsonl'), 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
