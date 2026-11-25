#!/usr/bin/env node
// Command line for the mission board. See docs/DESIGN.md, "Command line".
import path from 'node:path';
import { readState, applyChanges, undoLast, readLog, checkData, resolveDataDir } from './lib/store.mjs';
import { backupIfDue } from './lib/backup.mjs';
import { parseChangeLine } from './lib/changes.mjs';
import { normalizeId, STATUS_KEYS, LENGTH_KEYS, statusLabel, lengthLabel, statusKey, lengthKey } from './lib/format.mjs';

const USAGE = `Mission board command line

  node app/missions.mjs [--data <dir>] list [--status <s>] [--length <l>] [--all]
  node app/missions.mjs [--data <dir>] show <id>
  node app/missions.mjs [--data <dir>] apply "<change line>" ["<change line>" ...] [--by <name>]
  node app/missions.mjs [--data <dir>] undo
  node app/missions.mjs [--data <dir>] log [-n <count>]
  node app/missions.mjs [--data <dir>] check
  node app/missions.mjs [--data <dir>] backup [--to <dir>] [--keep <n>]

Examples of change lines (all lines of one apply call are one change group):
  apply "M-013 above M-009"
  apply "M-008 status: blocked" "M-008 waiting on: Dana in Legal"
  apply "new: Clean the wiki" --by glm

backup copies the whole data folder to <backups>/<YYYY-MM-DD>/ once a day (default: a folder named backups beside the data folder, keeping 14).

The data folder is --data, else the MISSIONS_DATA environment variable, else ./data.
Statuses: ${STATUS_KEYS.join(', ')}. Lengths: ${LENGTH_KEYS.join(', ')}.`;

class UsageError extends Error {}

// Output cut short by a pipe (for example `| head`) is not an error; the change itself is already written.
process.stdout.on('error', (e) => { if (e && e.code === 'EPIPE') process.exit(process.exitCode || 0); else throw e; });
const out = (s = '') => process.stdout.write(s + '\n');
function die(msg) {
  process.stderr.write(String(msg).replace(/\s*\n\s*/g, ' ').trim() + '\n');
  process.exitCode = 1;
}

// Split argv into options and positional words. Options may appear anywhere.
function parseArgs(argv) {
  const opts = { all: false };
  const pos = [];
  const valued = { '--data': 'data', '--by': 'by', '--status': 'status', '--length': 'length', '-n': 'n', '--to': 'to', '--keep': 'keep' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--all') { opts.all = true; continue; }
    const eq = /^(--[a-z]+)=(.*)$/s.exec(a);
    if (eq && valued[eq[1]]) { opts[valued[eq[1]]] = eq[2]; continue; }
    if (valued[a]) {
      if (i + 1 >= argv.length) throw new UsageError(`${a} needs a value.`);
      opts[valued[a]] = argv[++i];
      continue;
    }
    pos.push(a);
  }
  return { opts, pos };
}

const cell = (s) => (s == null || s === '' ? '-' : String(s).replace(/\s+/g, ' '));

function table(rows) {
  const widths = [];
  for (const r of rows) r.slice(0, -1).forEach((c, i) => { widths[i] = Math.max(widths[i] || 0, [...c].length); });
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c + ' '.repeat(widths[i] - [...c].length))).join('  '));
}

function rowFor(m, pos) {
  return [pos == null ? '' : String(pos), m.id, m.status, m.length, cell(m.people.join(', ')), cell(m.due), m.title || '(no title)'];
}

function listLines(state, ids, startPosOf) {
  const byId = new Map(state.missions.map((m) => [m.id, m]));
  return table(ids.map((id) => rowFor(byId.get(id), startPosOf(id))));
}

function cmdList(dataDir, opts) {
  return readState(dataDir).then((state) => {
    let status = null, length = null;
    if (opts.status != null) {
      status = statusKey(opts.status);
      if (!status) throw new UsageError(`"${opts.status}" is not a status; use ${STATUS_KEYS.join(', ')}.`);
    }
    if (opts.length != null) {
      length = lengthKey(opts.length);
      if (!length) throw new UsageError(`"${opts.length}" is not a length; use ${LENGTH_KEYS.join(', ')}.`);
    }
    const keep = (m) => (!status || m.status === status) && (!length || m.length === length);
    const byId = new Map(state.missions.map((m) => [m.id, m]));
    const open = state.order.filter((id) => byId.has(id) && keep(byId.get(id)));
    const rows = open.map((id) => rowFor(byId.get(id), state.order.indexOf(id) + 1));
    if (opts.all) {
      const done = state.missions.filter((m) => m.status === 'done' && keep(m))
        .sort((a, b) => (b.id < a.id ? 1 : -1));
      for (const m of done) rows.push(rowFor(m, null));
    }
    for (const l of table(rows)) out(l);
  });
}

async function cmdShow(dataDir, pos) {
  if (!pos[0]) throw new UsageError('Give a mission id, for example: show M-003.');
  const id = normalizeId(pos[0]);
  const state = await readState(dataDir);
  const m = state.missions.find((x) => x.id === id);
  if (!m) throw new UsageError(`There is no mission ${id}.`);
  const rank = state.order.indexOf(m.id);
  out(`${m.id}  ${m.title}`);
  out(`position: ${rank >= 0 ? rank + 1 + ' of ' + state.order.length : '- (done, not in the order)'}`);
  out(`status:   ${m.status} (${statusLabel(m.status)})`);
  out(`length:   ${m.length} (${lengthLabel(m.length)})`);
  out(`people:   ${cell(m.people.join(', '))}`);
  out(`waiting:  ${cell(m.waiting)}`);
  out(`due:      ${cell(m.due)}`);
  out(`partners: ${cell(m.partners)}`);
  out(`created:  ${cell(m.created)}`);
  out('periods:' + (m.periods.length ? '' : ' -'));
  m.periods.forEach((p, i) => out(`  [${i}] ${p.from}..${p.to || ''}${p.to ? '' : ' (open)'}`));
  out('links:' + (m.links.length ? '' : ' -'));
  m.links.forEach((l, i) => out(`  [${i}] ${l.name} | ${l.target}`));
  out('mails:' + (m.mails.length ? '' : ' -'));
  for (const x of m.mails) out(`  ${x.date || '-'} | ${x.from || '-'} | ${x.subject || '(no subject)'} | ${x.file || x.name}`);
  out('notes:');
  out(m.notes == null || m.notes === '' ? '  -' : String(m.notes).replace(/\r\n?/g, '\n').replace(/\n+$/, ''));
}

async function cmdApply(dataDir, pos, opts) {
  const lines = pos.map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new UsageError('Give at least one change line, for example: apply "M-013 above M-009".');
  // Lines are parsed without a state so ids are checked by applyChanges against the evolving group
  // (a line may refer to a mission an earlier line of the group changes).
  const changes = [];
  for (let i = 0; i < lines.length; i++) {
    const r = parseChangeLine(lines[i], null);
    if (!r.ok) throw new UsageError(lines.length > 1 ? `Line ${i + 1} ("${lines[i]}"): ${r.error}` : r.error);
    changes.push(...r.changes);
  }
  const r = await applyChanges(dataDir, changes, { by: opts.by || 'cli' });
  if (!r.ok) throw new UsageError(r.error);
  if (!r.lines.length) { out('Nothing changed.'); return; }
  for (const l of r.lines) out(l);
  if (r.created && r.created.length) out('created: ' + r.created.join(', '));
  const moved = [...new Set(changes.filter((c) => c.type === 'move' || c.type === 'rank').map((c) => c.id))];
  for (const id of moved) {
    const at = r.state.order.indexOf(id);
    if (at < 0) continue;
    const from = Math.max(0, at - 3), to = Math.min(r.state.order.length, at + 4);
    out('');
    out(`Order around ${id}:`);
    const ids = r.state.order.slice(from, to);
    const rows = listLines(r.state, ids, (x) => r.state.order.indexOf(x) + 1);
    ids.forEach((x, i) => out((x === id ? '> ' : '  ') + rows[i]));
  }
}

async function cmdUndo(dataDir, opts) {
  const r = await undoLast(dataDir, { by: opts.by || 'cli' });
  if (!r.ok) throw new UsageError(r.error);
  for (const l of r.lines) out(l);
  if (!r.lines.length) out('Undone.');
}

async function cmdLog(dataDir, opts) {
  let n = 10;
  if (opts.n != null) {
    n = Number(opts.n);
    if (!Number.isInteger(n) || n < 1) throw new UsageError(`"${opts.n}" is not a count; use for example: log -n 5.`);
  }
  const entries = await readLog(dataDir, n);
  if (!entries.length) out('The log is empty.');
  for (const e of entries) {
    out(`${e.time}  ${e.by || '-'}${e.undo ? '  (undo of ' + e.undo + ')' : ''}`);
    for (const l of e.lines || []) out('  ' + l);
  }
}

async function cmdCheck(dataDir) {
  const r = await checkData(dataDir);
  if (r.ok) { out('OK: no problems found.'); return; }
  for (const p of r.problems) process.stderr.write(p + '\n');
  process.exitCode = 1;
}

async function cmdBackup(dataDir, opts) {
  let keep;
  if (opts.keep != null) {
    keep = Number(opts.keep);
    if (!Number.isInteger(keep) || keep < 1) throw new UsageError(`"${opts.keep}" is not a number of backups to keep; use for example: backup --keep 14.`);
  }
  const r = await backupIfDue(dataDir, { backupDir: opts.to ? path.resolve(opts.to) : undefined, keep });
  if (!r.ok) throw new UsageError(r.error);
  if (!r.made) { out("Today's backup already exists; nothing was copied."); return; }
  out(`Backup made at ${r.made}` + (r.removed.length ? `, and ${r.removed.length} older backup${r.removed.length === 1 ? '' : 's'} removed.` : '.'));
}

async function main(argv) {
  const { opts, pos } = parseArgs(argv);
  const cmd = pos.shift();
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { out(USAGE); return; }
  const known = ['list', 'show', 'apply', 'undo', 'log', 'check', 'backup'];
  if (!known.includes(cmd)) throw new UsageError(`"${cmd}" is not a command; use ${known.join(', ')} or help.`);
  const dataDir = resolveDataDir(opts.data);
  switch (cmd) {
    case 'list': return cmdList(dataDir, opts);
    case 'show': return cmdShow(dataDir, pos);
    case 'apply': return cmdApply(dataDir, pos, opts);
    case 'undo': return cmdUndo(dataDir, opts);
    case 'log': return cmdLog(dataDir, opts);
    case 'check': return cmdCheck(dataDir);
    case 'backup': return cmdBackup(dataDir, opts);
  }
}

try {
  await main(process.argv.slice(2));
} catch (e) {
  die(e.message);
}
