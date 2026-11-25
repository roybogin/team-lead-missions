// Daily backup of the data folder. See README.md, "Backups".
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { localDate, isDate } from './format.mjs';

const DATED = /^\d{4}-\d{2}-\d{2}$/;
const isDated = (name) => DATED.test(name) && isDate(name);

// Default place: a "backups" folder beside the data folder.
export function defaultBackupDir(dataDir) {
  return path.join(path.dirname(path.resolve(dataDir)), 'backups');
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  if (rel === '') return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

// Copy the whole data folder to <backupDir>/<YYYY-MM-DD>/ once per day, then drop the oldest
// dated folders beyond `keep`. Never throws. Returns { ok:true, made, removed } or { ok:false, error }.
export async function backupIfDue(dataDir, opts = {}) {
  try {
    const data = path.resolve(dataDir);
    const backupDir = path.resolve(opts.backupDir || defaultBackupDir(data));
    const keep = opts.keep == null ? 14 : opts.keep;
    if (!Number.isInteger(keep) || keep < 1) return { ok: false, error: `"${opts.keep}" is not a number of backups to keep; use a whole number from 1.` };
    const today = opts.today || process.env.MISSIONS_TODAY || localDate(new Date());
    if (!isDated(today)) return { ok: false, error: `"${today}" is not a date (YYYY-MM-DD).` };

    let st = null;
    try { st = await fs.stat(data); } catch { /* reported below */ }
    if (!st || !st.isDirectory()) return { ok: false, error: `There is no data folder at ${data}.` };
    const cmp = process.platform === 'win32' ? (p) => p.toLowerCase() : (p) => p;
    if (isInside(cmp(data), cmp(backupDir))) return { ok: false, error: `The backup folder ${backupDir} is inside the data folder; choose a folder beside it.` };

    await fs.mkdir(backupDir, { recursive: true });
    const target = path.join(backupDir, today);
    let made = null;
    let exists = false;
    try { await fs.stat(target); exists = true; } catch { /* not there yet */ }
    if (!exists) {
      // Copy under a temporary name that is not a date, then rename: a crash leaves no half backup.
      const tmp = path.join(backupDir, `.incomplete-${today}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
      try {
        await fs.cp(data, tmp, { recursive: true, errorOnExist: true });
        await fs.rename(tmp, target);
      } catch (e) {
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
        throw e;
      }
      made = target;
    }

    const removed = [];
    if (made) {
      const dated = (await fs.readdir(backupDir, { withFileTypes: true }))
        .filter((e) => e.isDirectory() && isDated(e.name))
        .map((e) => e.name)
        .sort();
      for (const name of dated.slice(0, Math.max(0, dated.length - keep))) {
        const p = path.join(backupDir, name);
        await fs.rm(p, { recursive: true, force: true });
        removed.push(p);
      }
    }
    return { ok: true, made, removed };
  } catch (e) {
    return { ok: false, error: `Backup failed: ${e.message}` };
  }
}
