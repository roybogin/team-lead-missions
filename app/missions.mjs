#!/usr/bin/env node
// Command line for the mission board. See docs/DESIGN.md, "Command line".
import fs from 'node:fs/promises';
import path from 'node:path';
import { readState, applyChanges, undoLast, readLog, checkData, resolveDataDir } from './lib/store.mjs';
import { backupIfDue } from './lib/backup.mjs';
import { writePasswordFile, PASSWORD_LIMIT } from './lib/password.mjs';
import { parseChangeLine } from './lib/changes.mjs';
import { normalizeId, STATUS_KEYS, LENGTH_KEYS, statusLabel, lengthLabel, statusKey, lengthKey, localDate, shortDate } from './lib/format.mjs';
import { personHistory, stateOn, awayReport, missionNotes, weekday } from './lib/history.mjs';

const USAGE = `Mission board command line

  node app/missions.mjs [--data <dir>] list [--status <s>] [--length <l>] [--all]
  node app/missions.mjs [--data <dir>] show <id> [--json]
  node app/missions.mjs [--data <dir>] find <words> ...
  node app/missions.mjs [--data <dir>] people
  node app/missions.mjs [--data <dir>] person <name> [--json]
  node app/missions.mjs [--data <dir>] away [--days <n>]
  node app/missions.mjs [--data <dir>] apply "<change line>" ["<change line>" ...] [--by <name>]
  node app/missions.mjs [--data <dir>] undo
  node app/missions.mjs [--data <dir>] log [-n <count>]
  node app/missions.mjs [--data <dir>] check
  node app/missions.mjs [--data <dir>] backup [--to <dir>] [--keep <n>]
  node app/missions.mjs [--data <dir>] password

Examples of change lines (all lines of one apply call are one change group):
  apply "M-013 above M-009"
  apply "M-008 status: blocked" "M-008 waiting on: Dana in Legal"
  apply "new: Clean the wiki" --by glm
  apply "M-003 attach: C:\\Users\\me\\Downloads\\Reply.msg" "M-003 note edit: end of next week => Monday"
  apply "Noa away: 2026-12-20..2027-01-09 | reserve duty"

AGENT-GUIDE.md lists every kind of change line.

backup copies the whole data folder to <backups>/<YYYY-MM-DD>/ once a day (default: a folder named backups beside the data folder, keeping 14).

password sets or resets the password the board asks for. It asks twice and shows nothing while you type. The other commands never ask for it.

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
  const opts = { all: false, json: false };
  const pos = [];
  const valued = { '--data': 'data', '--by': 'by', '--status': 'status', '--length': 'length', '-n': 'n', '--to': 'to', '--keep': 'keep', '--days': 'days' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--all') { opts.all = true; continue; }
    if (a === '--json') { opts.json = true; continue; }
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

const todayDate = () => process.env.MISSIONS_TODAY || localDate(new Date());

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

async function cmdShow(dataDir, pos, opts) {
  if (!pos[0]) throw new UsageError('Give a mission id, for example: show M-003.');
  const id = normalizeId(pos[0]);
  const state = await readState(dataDir);
  const m = state.missions.find((x) => x.id === id);
  if (!m) throw new UsageError(`There is no mission ${id}.`);
  const rank = state.order.indexOf(m.id);
  if (opts.json) { out(JSON.stringify({ ...m, position: rank >= 0 ? rank + 1 : null }, null, 2)); return; }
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
  m.periods.forEach((p, i) => out(`  [${i}] ${p.from}..${p.to || ''} (${p.people === null ? 'who?' : p.people.length ? p.people.join(', ') : 'nobody'})${p.to ? '' : ' (open)'}`));
  out('blocked:' + (m.blocked.length ? '' : ' -'));
  m.blocked.forEach((r, i) => out(`  [${i}] ${r.from}..${r.to || ''}${r.to ? '' : ' (open)'}`));
  const lines = missionNotes(state, m.id, todayDate()).lines;
  out('people notes:' + (lines.length ? '' : ' -'));
  for (const l of lines) out('  ' + l);
  out('links:' + (m.links.length ? '' : ' -'));
  m.links.forEach((l, i) => out(`  [${i}] ${l.name} | ${l.target}`));
  out('mails:' + (m.mails.length ? '' : ' -'));
  for (const x of m.mails) out(`  ${x.name} | ${x.date || '-'} | ${x.from || '-'} | ${x.subject || '(no subject)'}${x.file ? ' | original: ' + x.file : ''}`);
  out('notes:');
  out(m.notes == null || m.notes === '' ? '  -' : String(m.notes).replace(/\r\n?/g, '\n').replace(/\n+$/, ''));
}

const MAX_MAIL = 25 * 1024 * 1024; // as for a mail dropped on the board

// The bytes of a mail file named by an "attach:" line.
async function readMailFile(p) {
  const abs = path.resolve(p);
  let st;
  try { st = await fs.stat(abs); } catch (e) {
    throw new UsageError(e.code === 'ENOENT' ? `There is no file ${p}; give the full path of the saved mail.` : `Cannot read ${p}: ${e.message}`);
  }
  if (!st.isFile()) throw new UsageError(`${p} is not a file; give the full path of the saved mail.`);
  if (st.size > MAX_MAIL) throw new UsageError(`${p} is larger than 25 MB; attach a smaller mail.`);
  return { name: path.basename(abs), bytes: await fs.readFile(abs), path: undefined };
}

// Words that say nothing about which mission is meant.
const FILLER = new Set('a an and about are for from in is it its mission missions my of on one or our task that the thing this to was we with'.split(' '));
const MAX_FOUND = 8;

// "The mission about X": every mission that mentions the words, best first.
async function cmdFind(dataDir, pos) {
  const words = [...new Set(pos.join(' ').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 1 && !FILLER.has(x)))];
  if (!words.length) throw new UsageError('Give some words from the mission, for example: find audit.');
  // "logins" finds "login", "started" finds "start": a word matches when its stem appears.
  const stem = (x) => { const t = x.replace(/(?:ing|ed|es|s)$/, ''); return t.length >= 3 ? t : x; };
  const state = await readState(dataDir);
  const places = (m) => [
    ['title', m.title],
    ['people', m.people.join(' ') + ' ' + m.periods.flatMap((p) => p.people || []).join(' ')],
    ['waiting', m.waiting],
    ['partners', m.partners],
    ['links', m.links.map((l) => l.name + ' ' + l.target).join(' ')],
    ['notes', m.notes],
    ['mails', m.mails.map((x) => [x.subject, x.from, x.body].join(' ')).join(' ')],
  ];
  const found = [];
  for (const m of state.missions) {
    const where = new Set();
    let hits = 0, inTitle = 0;
    for (const word of words) {
      const at = places(m).filter(([, text]) => String(text || '').toLowerCase().includes(stem(word))).map(([name]) => name);
      if (!at.length) continue;
      hits++;
      if (at[0] === 'title') inTitle++;
      at.forEach((x) => where.add(x));
    }
    if (hits) found.push({ m, hits, inTitle, where: places(m).map(([name]) => name).filter((x) => where.has(x)), rank: state.order.indexOf(m.id) });
  }
  if (!found.length) { out(`No mission matches "${pos.join(' ')}".`); return; }
  const order = (x) => (x.rank < 0 ? Infinity : x.rank);
  found.sort((a, b) => b.hits - a.hits || b.inTitle - a.inTitle || order(a) - order(b) || (a.m.id < b.m.id ? -1 : 1));
  const rows = found.slice(0, MAX_FOUND).map((x) => [x.rank < 0 ? '-' : String(x.rank + 1), x.m.id, x.m.status, x.m.title || '(no title)', `(${x.where.join(', ')})`]);
  for (const l of table(rows)) out(l);
  if (found.length > MAX_FOUND) out(`… and ${found.length - MAX_FOUND} more; add a word to narrow it.`);
}

async function cmdPeople(dataDir) {
  const state = await readState(dataDir);
  const today = todayDate();
  if (!state.people.length) { out('There are no people yet; add one with: apply "person new: Dana".'); return; }
  const rows = state.people.map((p) => {
    const s = stateOn(state, p, today);
    return [p.name, s.text, s.missions.length ? s.missions.join(', ') : '-'];
  });
  for (const l of table(rows)) out(l);
}

const awayText = (a) => `${a.from}..${a.to || ''}${a.reason ? ' | ' + a.reason : ''}`;
const stretchText = (s) => `${s.from}..${s.to || ''}${s.who ? ' ' + s.who : ''}${s.coworkers.length ? ' with ' + s.coworkers.join(', ') : ''}: ${s.workdays} workday${s.workdays === 1 ? '' : 's'}${s.awayDays ? ` (${s.awayDays} away)` : ''}`;

async function cmdPerson(dataDir, pos, opts) {
  if (!pos.length) throw new UsageError('Give a person, for example: person Noa.');
  const state = await readState(dataDir);
  const today = todayDate();
  const name = pos.join(' ');
  const h = personHistory(state, name, today);
  if (!h) throw new UsageError(`There is no person ${name} on the team.`);
  if (opts.json) { out(JSON.stringify(h, null, 2)); return; }
  out(`${h.name}  ${h.state.text}${h.left ? ' (left: ' + h.left + ')' : ''}`);
  out('on now: ' + cell(h.state.missions.join(', ')));
  for (const w of h.warnings) out('warning: ' + w);
  if (!h.reserve) {
    out('away:' + (h.away.length ? '' : ' -'));
    h.away.forEach((a, i) => out(`  [${i}] ${awayText(a)}`));
    out('plans:' + (h.plans.length || h.goals.length || h.events.length ? '' : ' -'));
    for (const n of h.plans) out(`  ${n.text}  ${n.id} ${n.title}${n.overdue ? ' (date passed)' : ''}`);
    for (const g of h.goals) out(`  goal: ${g.text}${g.by ? ' | ' + g.by : ''}`);
    for (const e of h.events) out(`  event: ${e.from}${e.to !== e.from ? '..' + e.to : ''} | ${e.text}`);
  } else {
    out('outside people:' + (h.outsiders.length ? '' : ' -'));
    for (const o of h.outsiders) out(`  ${o.name}: ${o.missions.join(', ')}`);
  }
  out('last 12 months:' + (h.recent.length ? '' : ' -'));
  for (const g of h.recent) {
    out(`  ${g.id}  ${g.title} (${g.status}): ${g.workdays} workday${g.workdays === 1 ? '' : 's'}`);
    for (const s of g.stretches) out('    ' + stretchText(s));
  }
  out('all missions:' + (h.full.length ? '' : ' -'));
  for (const f of h.full) out('  ' + f.text);
  out('notes:');
  out(h.notes == null || h.notes === '' ? '  -' : String(h.notes).replace(/\r\n?/g, '\n').replace(/\n+$/, ''));
}

async function cmdAway(dataDir, opts) {
  let days = 14;
  if (opts.days != null) {
    days = Number(opts.days);
    if (!Number.isInteger(days) || days < 1) throw new UsageError(`"${opts.days}" is not a number of days; use for example: away --days 30.`);
  }
  const state = await readState(dataDir);
  const today = todayDate();
  const r = awayReport(state, today, days);
  out(`Away on ${today} (${weekday(today)}) and in the next ${days} days:`);
  out('today:' + (r.now.length ? '' : ' nobody'));
  for (const a of r.now) out(`  ${a.name}  ${awayText(a)}  ${a.text}`);
  out('soon:' + (r.soon.length ? '' : ' nobody'));
  for (const a of r.soon) out(`  ${a.name}  ${awayText(a)}  ${a.back ? 'back ' + weekday(a.back) + ' ' + shortDate(a.back) : 'back unknown'}`);
  out('everyone away:' + (r.everyone.length ? '' : ' none'));
  for (const w of r.everyone) out(`  ${w.id}  ${w.title}: ${w.text} (${w.people.join(', ')})`);
  if (r.leavers.length) {
    out('leaving:');
    for (const l of r.leavers) out(`  ${l.text}`);
  }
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
  for (const c of changes) if (c.type === 'attach') Object.assign(c, await readMailFile(c.path));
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
  if (r.ok) out('OK: no problems found.');
  for (const p of r.problems) process.stderr.write(p + '\n');
  for (const w of r.warnings || []) out('warning: ' + w);
  if (!r.ok) process.exitCode = 1;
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

// ---- password ----

// Lines from a pipe, read once. On a terminal each line is typed with nothing shown.
let pipedLines = null;
async function pipedLine() {
  if (!pipedLines) {
    let text = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) text += chunk;
    pipedLines = text.split(/\r?\n/);
  }
  const line = pipedLines.shift();
  return line === undefined ? '' : line;
}

function typedLine(prompt) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    let text = '';
    process.stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const finish = (fn) => { stdin.off('data', onData); stdin.setRawMode(false); stdin.pause(); process.stderr.write('\n'); fn(); };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish(() => resolve(text));
        if (ch === '\u0003') return finish(() => reject(new UsageError('Cancelled; the password was not changed.')));
        if (ch === '\u007f' || ch === '\b') text = [...text].slice(0, -1).join('');
        else if (ch >= ' ') text += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function cmdPassword(dataDir) {
  let st = null;
  try { st = await fs.stat(dataDir); } catch { /* reported below */ }
  if (!st || !st.isDirectory()) throw new UsageError(`There is no data folder at ${dataDir}.`);
  const ask = process.stdin.isTTY && typeof process.stdin.setRawMode === 'function' ? typedLine : pipedLine;
  const first = await ask('New password: ');
  const second = await ask('Type it again: ');
  if (!first) throw new UsageError('The password cannot be empty; nothing was changed.');
  if (first.length > PASSWORD_LIMIT) throw new UsageError(`The password is too long (the limit is ${PASSWORD_LIMIT} characters); nothing was changed.`);
  if (first !== second) throw new UsageError('The two passwords differ; nothing was changed.');
  await writePasswordFile(dataDir, first);
  out('Password saved. The board asks for it when you open it; a board that is running accepts the new one at once.');
}

async function main(argv) {
  const { opts, pos } = parseArgs(argv);
  const cmd = pos.shift();
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { out(USAGE); return; }
  const known = ['list', 'show', 'find', 'apply', 'undo', 'log', 'check', 'backup', 'password', 'people', 'person', 'away'];
  if (!known.includes(cmd)) throw new UsageError(`"${cmd}" is not a command; use ${known.join(', ')} or help.`);
  const dataDir = resolveDataDir(opts.data);
  switch (cmd) {
    case 'list': return cmdList(dataDir, opts);
    case 'show': return cmdShow(dataDir, pos, opts);
    case 'find': return cmdFind(dataDir, pos);
    case 'apply': return cmdApply(dataDir, pos, opts);
    case 'undo': return cmdUndo(dataDir, opts);
    case 'log': return cmdLog(dataDir, opts);
    case 'check': return cmdCheck(dataDir);
    case 'backup': return cmdBackup(dataDir, opts);
    case 'password': return cmdPassword(dataDir);
    case 'people': return cmdPeople(dataDir);
    case 'person': return cmdPerson(dataDir, pos, opts);
    case 'away': return cmdAway(dataDir, opts);
  }
}

try {
  await main(process.argv.slice(2));
} catch (e) {
  die(e.message);
}
