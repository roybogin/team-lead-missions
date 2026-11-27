// The board's password: a salted scrypt hash in <data>/password.txt. See docs/DESIGN.md, "Protection".
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const PASSWORD_FILE = 'password.txt';
const COST = 16384; // scrypt N; r = 8 and p = 1 are fixed
const KEY_BYTES = 32;
const SALT_BYTES = 16;
export const PASSWORD_LIMIT = 1000; // longer input is refused before any hashing

function scrypt(password, salt, n) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(Buffer.from(password, 'utf8'), salt, KEY_BYTES, { N: n, r: 8, p: 1, maxmem: 128 * n * 8 * 2 }, (e, key) => (e ? reject(e) : resolve(key)));
  });
}

// "scrypt:<N>:<salt hex>:<hash hex>"
export async function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = await scrypt(password, salt, COST);
  return `scrypt:${COST}:${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const m = /^scrypt:(\d+):([0-9a-f]+):([0-9a-f]+)$/.exec(String(stored).trim());
  if (!m || typeof password !== 'string' || password.length > PASSWORD_LIMIT) return false;
  const n = Number(m[1]);
  if (!Number.isInteger(n) || n < 2 || n > 1 << 20 || (n & (n - 1)) !== 0) return false;
  const want = Buffer.from(m[3], 'hex');
  if (want.length === 0) return false;
  const got = await scrypt(password, Buffer.from(m[2], 'hex'), n).catch(() => null);
  if (!got) return false;
  const a = Buffer.alloc(want.length);
  got.copy(a);
  return want.length === got.length && crypto.timingSafeEqual(a, want);
}

export async function readPasswordFile(dataDir) {
  try { return (await fs.readFile(path.join(dataDir, PASSWORD_FILE), 'utf8')).trim(); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

// Atomic: written beside the file, then renamed over it.
export async function writePasswordFile(dataDir, password) {
  const line = (await hashPassword(password)) + '\n';
  const target = path.join(dataDir, PASSWORD_FILE);
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, line, { mode: 0o600 });
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}
