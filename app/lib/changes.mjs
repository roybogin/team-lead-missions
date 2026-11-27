// The change engine: parse change lines, apply change objects to a snapshot of the data folder's
// texts, and describe each applied change in one log line. No file access here.
//
// A snapshot is { files: { 'order.txt': text, 'missions/M-003/mission.md': text,
//   'missions/M-003/mails/<name>.md': text, ... }, folders: ['M-001', ...], maxNumber, badEncoding: [rel] }.
// Paths in a snapshot always use '/'; the store turns them into real paths.

import * as F from './format.mjs';

export const missionRel = (id) => `missions/${id}/mission.md`;
export const mailsPrefix = (id) => `missions/${id}/mails/`;
export const personRel = (folder) => `people/${folder}/person.md`;

// The id the next `new` change in a group on this snapshot will get.
export function nextMissionId(snapshot) {
  let max = snapshot.maxNumber || 0;
  for (const id of snapshot.folders || []) max = Math.max(max, F.idNumber(id));
  return 'M-' + String(max + 1).padStart(3, '0');
}

class ChangeError extends Error {
  constructor(message, extra) { super(message); if (extra) Object.assign(this, extra); }
}
const refuse = (msg, extra) => { throw new ChangeError(msg, extra); };
// Notes compared for the editor's guard: line endings alike, nothing but whitespace after the last text.
const sameNotes = (s) => String(s).replace(/\r\n|\r/g, '\n').replace(/\s+$/, '');

const SET_FIELDS = ['title', 'status', 'length', 'waiting', 'due', 'partners'];
const FIELD_ALIASES = { deadline: 'due', 'waiting on': 'waiting', 'waiting for': 'waiting', partner: 'partners' };
const FIELD_NAMES = { waiting: 'waiting on', due: 'deadline' };
const NONE = /^(none|no|nothing|empty|-|clear)$/i;
const CHANGE_TYPES = ['set', 'move', 'rank', 'person', 'note', 'notes', 'period', 'link', 'mail', 'new',
  'blocked', 'person-new', 'person-set', 'person-entry', 'person-note', 'person-notes', 'person-rename'];

const EXAMPLES = 'Try: M-013 above M-009, M-010 to top, M-009 priority 3.';

// ---- state ----

function mailNames(files, id) {
  const pre = mailsPrefix(id);
  return Object.keys(files).filter((k) => k.startsWith(pre) && files[k] != null && !k.slice(pre.length).includes('/')).map((k) => k.slice(pre.length)).sort();
}

// The public state: { missions: [...sorted by id], order: [open ids, cleaned], people: [...sorted by name] }.
export function buildState(snapshot) {
  const files = snapshot.files;
  const missions = [];
  const statusOf = new Map();
  for (const id of [...snapshot.folders].sort(F.compareIds)) {
    const text = files[missionRel(id)];
    if (text == null) continue;
    const m = F.missionFromDoc(id, F.parseDoc(text));
    m.mails = mailNames(files, id).map((name) => F.parseMail(name, files[mailsPrefix(id) + name]));
    missions.push(m);
    statusOf.set(id, m.status);
  }
  const order = F.cleanOrder(F.parseOrder(files['order.txt']), statusOf);
  const people = [];
  for (const folder of snapshot.peopleFolders || []) {
    const text = files[personRel(folder)];
    if (text == null) continue;
    const p = F.personFromDoc(folder, F.parsePersonDoc(text));
    if (p.name) people.push(p);
  }
  people.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || (a.folder < b.folder ? -1 : 1));
  return { missions, order, people };
}

// ---- applying ----

function load(snapshot, today) {
  const w = { today, files: snapshot.files, out: {}, missions: new Map(), created: [], badEncoding: new Set(snapshot.badEncoding || []) };
  let max = snapshot.maxNumber || 0;
  for (const id of snapshot.folders) {
    max = Math.max(max, F.idNumber(id));
    const rel = missionRel(id);
    if (snapshot.files[rel] == null) continue;
    w.missions.set(id, { id, rel, doc: F.parseDoc(snapshot.files[rel]) });
  }
  w.maxNumber = max;
  w.people = new Map();
  for (const folder of snapshot.peopleFolders || []) {
    const rel = personRel(folder);
    if (snapshot.files[rel] != null) w.people.set(folder, { folder, rel, doc: F.parsePersonDoc(snapshot.files[rel]) });
  }
  const statusOf = new Map([...w.missions.values()].map((m) => [m.id, F.missionStatus(m.doc)]));
  w.order = F.cleanOrder(F.parseOrder(snapshot.files['order.txt']), statusOf);
  w.orderBefore = w.order.slice();
  w.orderEol = snapshot.files['order.txt'] != null ? F.detectEol(snapshot.files['order.txt']) : '\n';
  return w;
}

const current = (w, rel) => (rel in w.out ? w.out[rel] : w.files[rel] == null ? null : w.files[rel]);

function needId(raw) {
  const id = F.normalizeId(raw);
  if (!id) refuse(raw == null || raw === '' ? 'Say which mission, for example M-003.' : `"${raw}" is not a mission id; write it like M-003.`);
  return id;
}
function need(w, raw) {
  const id = needId(raw);
  const m = w.missions.get(id);
  if (!m) refuse(`There is no mission ${id}.`);
  return m;
}
const statusOf = (m) => F.missionStatus(m.doc);
// `remove: 2` and `remove: {index: 2}` both name the third item.
const asIndex = (v) => (v && typeof v === 'object' ? v.index : v);

function oneLine(value, what) {
  const s = value == null ? '' : String(value);
  if (/[\r\n]/.test(s)) refuse(`${what} must fit on one line.`);
  return s.trim();
}
function needDate(v, what) {
  if (!F.isDate(v)) refuse(`${what} "${v}" is not a real date; write it as YYYY-MM-DD.`);
  return v;
}

function fieldValue(field, raw, id) {
  const s = oneLine(raw, `The ${FIELD_NAMES[field] || field} of ${id}`);
  switch (field) {
    case 'status': {
      const k = F.statusKey(s);
      if (!k) refuse(`"${s}" is not a status. Use can start, working, partly done, blocked or done.`);
      return k;
    }
    case 'length': {
      const k = F.lengthKey(s);
      if (!k) refuse(`"${s}" is not a length. Use short, medium or long.`);
      return k;
    }
    case 'due':
      if (!s || NONE.test(s)) return '';
      return needDate(s, 'The deadline');
    case 'title':
      if (!s) refuse(`${id} needs a title.`);
      return s;
    default:
      return s;
  }
}

function fieldCurrent(m, field) {
  if (field === 'status') return F.missionStatus(m.doc);
  if (field === 'length') return F.missionLength(m.doc);
  return F.getValue(m.doc, field);
}
function show(field, v) {
  if (field === 'status') return F.statusLabel(v);
  if (field === 'length') return F.lengthLabel(v);
  return v === '' ? 'empty' : v;
}

// The work periods (key 'periods') or the blocked ranges (key 'blocked') of a mission, to edit and write back.
function periodsOf(m, key = 'periods') {
  const { periods, bad } = key === 'blocked' ? F.parseBlocked(F.getValue(m.doc, key)) : F.parsePeriods(F.getValue(m.doc, key));
  const what = key === 'blocked' ? 'blocked ranges' : 'work periods';
  return {
    periods,
    write() {
      if (bad.length) refuse(`The ${what} of ${m.id} cannot be read ("${bad.join(', ')}"); fix them by hand first.`);
      F.setValue(m.doc, key, key === 'blocked' ? F.formatBlocked(periods) : F.formatPeriods(periods));
    },
  };
}

const missionPeople = (m) => F.parsePeople(F.getValue(m.doc, 'people'));
// Who a period opened now carries: the mission's people, or unknown when there are none.
const namesOrUnknown = (people) => (people.length ? people.slice() : null);
const showNames = (people) => (people && people.length ? people.join(' + ') : 'unknown');
const sameNames = (a, b) => (a == null || b == null ? a == b : a.length === b.length && a.every((n, i) => n.toLowerCase() === b[i].toLowerCase()));

// The status rules for periods and blocked ranges: what entering `to` opens and what leaving `from` closes.
function statusPeriods(w, m, from, to, lines) {
  const p = periodsOf(m);
  const open = p.periods.filter((x) => !x.to);
  if (to === 'working' && !open.length) {
    p.periods.push({ from: w.today, to: '', people: namesOrUnknown(missionPeople(m)) });
    p.write();
    lines.push(`${m.id} work started ${w.today}`);
  } else if (to !== 'working' && open.length) {
    for (const x of open) x.to = x.from > w.today ? x.from : w.today;
    p.write();
    lines.push(`${m.id} work ${to === 'done' ? 'ended' : 'paused'} ${w.today}`);
  }
  const b = periodsOf(m, 'blocked');
  const openB = b.periods.filter((x) => !x.to);
  if (to === 'blocked' && !openB.length) {
    b.periods.push({ from: w.today, to: '' });
    b.write();
    lines.push(`${m.id} blocked from ${w.today}`);
  } else if (to !== 'blocked' && openB.length) {
    for (const x of openB) x.to = x.from > w.today ? x.from : w.today;
    b.write();
    lines.push(`${m.id} blocked until ${w.today}`);
  }
}

// Remove the `next:` lines naming mission `id`, from one person or from everyone, and say why.
function dropNext(w, id, why, lines, only) {
  for (const p of w.people.values()) {
    if (only && p !== only) continue;
    const values = F.getValues(p.doc, 'next');
    for (let i = values.length - 1; i >= 0; i--) {
      const item = F.parseNext(values[i]);
      if (!item || item.id !== id) continue;
      F.removeValue(p.doc, 'next', i);
      lines.push(`${personName(p)} next-: ${ENTRY_KINDS.next.label(item)} (${why})`);
    }
  }
}

function setStatus(w, m, from, to, lines) {
  F.setValue(m.doc, 'status', to);
  statusPeriods(w, m, from, to, lines);
  if (to === 'done') { w.order = w.order.filter((x) => x !== m.id); dropNext(w, m.id, 'done', lines); }
  else if (from === 'done' && !w.order.includes(m.id)) w.order.push(m.id);
}

// Notes of a mission or a person: `doc` is its file, `label` what the refusals and log lines call it.
function appendNoteTo(w, doc, label, c, lines) {
  const text = String(c.text == null ? '' : c.text).replace(/\s+$/, '');
  if (!text.trim()) refuse('A note needs some text.');
  const body = text.replace(/^\s+/, '');
  const dated = /^\d{4}-\d{2}-\d{2}:/.test(body) ? body : `${w.today}: ${body}`;
  F.appendNote(doc, dated);
  const first = dated.split(/\r?\n/)[0];
  lines.push(`${label} note+: ${first.length > 80 ? first.slice(0, 79) + '…' : first}`);
}

function editNotes(doc, label, c, lines) {
  if (c.find !== undefined && c.find !== null) {
    if (typeof c.find !== 'string' || !c.find.trim()) refuse('Say which text of the notes to change.');
    const find = F.toEol(c.find, doc.eol);
    const replace = F.toEol(c.replace == null ? '' : String(c.replace), doc.eol);
    const notes = doc.notes || '';
    const at = notes.indexOf(find);
    if (at < 0) refuse(`The notes of ${label} do not contain "${c.find}"; copy the text exactly as show prints it.`);
    if (notes.indexOf(find, at + 1) >= 0) refuse(`"${c.find}" appears more than once in the notes of ${label}; quote more of the text around it.`);
    if (F.setNotes(doc, notes.slice(0, at) + replace + notes.slice(at + find.length))) {
      const short = (t) => (t.length > 40 ? t.slice(0, 39) + '…' : t);
      lines.push(`${label} notes: ${short(c.find.trim())} → ${replace.trim() ? short(String(c.replace).trim()) : 'removed'}`);
    }
    return;
  }
  if (typeof c.text !== 'string') refuse('Replacing the notes needs the whole text.');
  if (c.expect !== undefined && c.expect !== null) {
    if (typeof c.expect !== 'string') refuse('"expect" must be the notes text the editor started from.');
    if (sameNotes(c.expect) !== sameNotes(doc.notes)) {
      refuse(`The notes of ${label} were changed by someone else; nothing was saved.`, { code: 'notes-changed', notes: F.toEol(doc.notes, '\n') });
    }
  }
  if (F.setNotes(doc, F.toEol(c.text, doc.eol))) lines.push(`${label} notes updated`);
}

// ---- people ----

const personName = (p) => F.getValue(p.doc, 'name');
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const personFile = (w, name) => [...w.people.values()].find((p) => sameName(personName(p), name)) || null;
const noPerson = (name) => `There is no person ${name} on the team; add them with "person new: ${name}".`;

// The folder a new person gets: the name as a slug, with -2, -3 ... on a clash. `reserve` is kept.
function freeFolder(w, name) {
  const base = /[\p{L}\p{N}]/u.test(name) ? F.slug(name) : 'person';
  const taken = new Set([F.RESERVE, ...[...w.people.keys()].map((f) => f.toLowerCase())]);
  let folder = base;
  for (let n = 2; taken.has(folder) || current(w, personRel(folder)) != null; n++) folder = `${base}-${n}`;
  return folder;
}

function createPerson(w, name, folder, lines) {
  const rel = personRel(folder);
  w.people.set(folder, { folder, rel, doc: F.parsePersonDoc(F.newPersonText({ name, created: w.today })), isNew: true });
  lines.push(`person+: ${name}`);
}

// A name a change writes to a mission: `reserve/<name>` (the reserve person is created in this
// group when it is missing) or a person of the team who has not left. Returns the name to write.
// `until` is for names on a period: its end date ('' while open); a person who left cannot be named on
// a period that runs past their left date.
function writtenName(w, raw, lines, until) {
  const name = oneLine(raw, 'A name');
  if (!name) refuse('Give the name of the person.');
  const r = F.reserveName(name);
  if (r) {
    if (!r.name) refuse(`"${name}" needs the real name after it, written like reserve/Yossi.`);
    const bad = r.name.match(/[,()|:/+&]/);
    if (bad) refuse(`"${r.name}" cannot be a name: it contains "${bad[0]}".`);
    if (!personFile(w, F.RESERVE)) createPerson(w, F.RESERVE, F.RESERVE, lines);
    return `${F.RESERVE}/${r.name}`;
  }
  const p = personFile(w, name);
  if (!p) refuse(noPerson(name));
  const left = F.getValue(p.doc, 'left');
  if (until === undefined) {
    if (left && left < w.today) refuse(`${personName(p)} left the team on ${left}, so they cannot be put on a mission.`);
  } else if (left && (!until || until > left)) {
    refuse(`${personName(p)} left the team on ${left}, so they cannot be named on a work period that runs past it.`);
  }
  return personName(p);
}

function needPerson(w, raw, { reserveOk = false } = {}) {
  const name = oneLine(raw, 'A name');
  if (!name) refuse('Say which person, for example Dana.');
  const p = personFile(w, name);
  if (!p) {
    if (sameName(name, F.RESERVE)) refuse(reserveOk ? 'There is no reserve person yet; it is created the first time a mission names reserve/<name>.' : `The reserve person cannot have absences, plans, goals, events or a left date; it stands for people from outside the team.`);
    refuse(noPerson(name));
  }
  if (!reserveOk && sameName(personName(p), F.RESERVE)) refuse('The reserve person cannot have absences, plans, goals, events or a left date; it stands for people from outside the team.');
  return p;
}

const norm = (v) => (v == null ? '' : String(v).trim());
const pick = (f, key, old) => (f[key] !== undefined ? norm(f[key]) : old ? old[key] : '');

// The repeated lines of a person: how to read, check, write and describe one.
const ENTRY_KINDS = {
  away: {
    parse: F.parseAway, format: F.formatAway,
    label: (a) => F.formatAway({ ...a, reason: '' }) + (a.reason ? ` (${a.reason})` : ''),
    make(f, old) {
      const from = needDate(pick(f, 'from', old), 'The start of the absence');
      const to = pick(f, 'to', old);
      if (to) { needDate(to, 'The end of the absence'); if (to < from) refuse(`The absence ${from}..${to} ends before it starts.`); }
      return { from, to, reason: f.reason !== undefined ? oneLine(f.reason, 'The reason') : old ? old.reason : '' };
    },
  },
  next: {
    parse: F.parseNext, format: F.formatNext,
    label: (n) => n.id + (n.from ? ` (from ${n.from})` : ''),
    make(f, old, w) {
      const id = needId(f.id !== undefined ? f.id : old && old.id);
      const m = w.missions.get(id);
      if (!m) refuse(`There is no mission ${id}.`);
      if (statusOf(m) === 'done') refuse(`${id} is done; a plan needs an open mission.`);
      const from = pick(f, 'from', old);
      if (from) needDate(from, 'The planned start');
      return { id, from };
    },
  },
  goal: {
    parse: F.parseGoal, format: F.formatGoal,
    label: (g) => g.text + (g.by ? ` (by ${g.by})` : ''),
    make(f, old) {
      const text = oneLine(f.text !== undefined ? f.text : old && old.text, 'The goal');
      if (!text) refuse('A goal needs some text.');
      if (text.includes('|')) refuse('A goal cannot contain "|"; it separates the text from the date.');
      const by = pick(f, 'by', old);
      if (by) needDate(by, 'The goal date');
      return { text, by };
    },
  },
  event: {
    parse: F.parseEvent, format: F.formatEvent,
    label: (e) => F.formatEvent({ ...e, text: '' }).replace(/ \| $/, '') + ` (${e.text})`,
    make(f, old) {
      const from = needDate(pick(f, 'from', old), 'The start of the event');
      let to = pick(f, 'to', old);
      if (to) { needDate(to, 'The end of the event'); if (to < from) refuse(`The event ${from}..${to} ends before it starts.`); } else to = from;
      const text = oneLine(f.text !== undefined ? f.text : old && old.text, 'The event text');
      if (!text) refuse('An event needs some text, for example "Kubernetes course".');
      return { from, to, text };
    },
  },
};

// A change to the work periods (`period`, with names) or the blocked ranges (`blocked`) of a mission.
function rangeChange(w, c, lines, key) {
  const isBlocked = key === 'blocked';
  const m = need(w, c.id);
  const given = ['add', 'set', 'remove'].filter((k) => c[k] !== undefined && c[k] !== null);
  if (given.length !== 1) refuse(`A ${isBlocked ? 'blocked' : 'period'} change needs exactly one of add, set or remove.`);
  const p = periodsOf(m, key);
  const what = isBlocked ? 'blocked range' : 'work period';
  const index = (raw) => {
    const i = Number(raw);
    if (!Number.isInteger(i) || i < 0 || i >= p.periods.length) refuse(`${m.id} has no ${what} number ${raw}; it has ${p.periods.length} (counted from 0).`);
    return i;
  };
  const check = (from, to) => {
    needDate(from, `The start of the ${isBlocked ? 'range' : 'period'}`);
    if (to) { needDate(to, `The end of the ${isBlocked ? 'range' : 'period'}`); if (to < from) refuse(`The ${isBlocked ? 'range' : 'period'} ${from}..${to} ends before it starts.`); }
    return { from, to };
  };
  const norm = (v) => (v == null ? '' : String(v).trim());
  const fmt = (x) => (isBlocked ? F.formatBlocked([x]) : F.formatPeriod(x));
  // `check` reports an open range on a mission that is not in the matching status, so it is never written.
  const notOpen = (np) => {
    if (np.to) return;
    if (isBlocked) { if (statusOf(m) !== 'blocked') refuse(`${m.id} is not blocked, so its blocked range needs an end date; set it to blocked first to leave one open.`); }
    else if (statusOf(m) !== 'working') refuse(`${m.id} is not being worked on, so its work period needs an end date; set it to working first to leave one open.`);
  };
  // The names a period change writes: an array, null for unknown, or undefined for "leave as it is".
  const namesOf = (raw, to, old) => {
    if (isBlocked || raw === undefined) return undefined;
    if (raw === null) return null;
    const list = (Array.isArray(raw) ? raw : F.parsePeople(raw)).map((n) => oneLine(n, 'A name')).filter(Boolean);
    if (list.some((n) => n.includes(','))) refuse('A name cannot contain a comma.');
    const kept = (old && old.people) || [];
    return list.map((n) => (kept.some((k) => k.toLowerCase() === n.toLowerCase()) ? kept.find((k) => k.toLowerCase() === n.toLowerCase()) : writtenName(w, n, lines, to)));
  };
  if (given[0] === 'add') {
    const np = check(norm(c.add.from), norm(c.add.to));
    notOpen(np);
    const people = namesOf(c.add.people, np.to, null);
    if (!isBlocked) np.people = people === undefined ? null : people;
    p.periods.push(np);
    if (!np.to && p.periods.filter((x) => !x.to).length > 1) refuse(`${m.id} already has an open ${what}; close it first.`);
    lines.push(`${m.id} ${isBlocked ? 'blocked range' : 'work period'} added ${fmt(np)}`);
  } else if (given[0] === 'set') {
    const i = index(c.set.index);
    const old = p.periods[i];
    const np = check(c.set.from !== undefined ? norm(c.set.from) : old.from, c.set.to !== undefined ? norm(c.set.to) : old.to);
    const people = namesOf(c.set.people, np.to, old);
    if (!isBlocked) np.people = people === undefined ? old.people : people;
    if (np.from === old.from && np.to === old.to && (isBlocked || sameNames(np.people, old.people))) return;
    notOpen(np);
    p.periods[i] = np;
    if (p.periods.filter((x) => !x.to).length > 1) refuse(`${m.id} already has an open ${what}; close it first.`);
    if (!isBlocked && np.from === old.from && np.to === old.to) lines.push(`${m.id} work period ${i} people: ${showNames(old.people).replace(/ \+ /g, ', ')} → ${showNames(np.people).replace(/ \+ /g, ', ')}`);
    else lines.push(`${m.id} ${isBlocked ? 'blocked' : 'work period'}: ${fmt(old)} → ${fmt(np)}`);
  } else {
    const i = index(asIndex(c.remove));
    lines.push(`${m.id} ${isBlocked ? 'blocked range' : 'work period'} removed ${fmt(p.periods[i])}`);
    p.periods.splice(i, 1);
  }
  p.write();
}

// Someone joined or left a mission: its open work period carries the new names. It splits (yesterday /
// today) unless it started today or later, when its names change in place.
function splitOpenPeriod(w, m, people, who, added, lines) {
  const p = periodsOf(m);
  const i = p.periods.findIndex((x) => !x.to);
  if (i < 0) return;
  const open = p.periods[i];
  let names;
  if (open.people == null) names = namesOrUnknown(people);
  else if (added) names = open.people.some((n) => n.toLowerCase() === who.toLowerCase()) ? open.people : [...open.people, who];
  else names = namesOrUnknown(open.people.filter((n) => n.toLowerCase() !== who.toLowerCase()));
  if (sameNames(names, open.people)) return;
  if (open.from >= w.today) {
    open.people = names;
    lines.push(`${m.id} work period ${open.from}.. names: ${showNames(names)}`);
  } else {
    open.to = F.addDays(w.today, -1);
    p.periods.splice(i + 1, 0, { from: w.today, to: '', people: names });
    lines.push(`${m.id} work period ${open.from}.. split: ${showNames(names)}`);
  }
  p.write();
}

const ops = {
  set(w, c, lines) {
    const m = need(w, c.id);
    let field = String(c.field == null ? '' : c.field).trim().toLowerCase();
    field = FIELD_ALIASES[field] || field;
    if (!SET_FIELDS.includes(field)) refuse(`"${c.field}" cannot be set; use title, status, length, waiting, due or partners.`);
    const value = fieldValue(field, c.value, m.id);
    const now = fieldCurrent(m, field);
    if (c.expect !== undefined && c.expect !== null) {
      const exp = fieldValue(field, c.expect, m.id);
      if (exp !== now) refuse(`${m.id} ${FIELD_NAMES[field] || field} is ${show(field, now)} now, not ${show(field, exp)}; nothing was changed.`);
    }
    if (value === now) return;
    lines.push(`${m.id} ${FIELD_NAMES[field] || field}: ${show(field, now)} → ${show(field, value)}`);
    if (field === 'status') setStatus(w, m, now, value, lines);
    else F.setValue(m.doc, field, value);
  },

  move(w, c, lines) {
    const m = need(w, c.id);
    const where = { above: 'above', before: 'above', over: 'above', below: 'below', after: 'below', under: 'below' }[String(c.where || '').toLowerCase()];
    if (!where) refuse('Say where to move it: above or below another mission.');
    const other = need(w, c.other);
    if (other.id === m.id) refuse(`${m.id} cannot be moved ${where} itself.`);
    if (statusOf(other) === 'done') refuse(`${other.id} is done, so it has no place in the order; pick an open mission.`);
    if (statusOf(m) === 'done') refuse(`${m.id} is done; reopen it before moving it.`);
    const was = w.order.join();
    w.order = w.order.filter((x) => x !== m.id);
    w.order.splice(w.order.indexOf(other.id) + (where === 'below' ? 1 : 0), 0, m.id);
    if (w.order.join() !== was) lines.push(`${m.id} move ${where} ${other.id}`);
  },

  rank(w, c, lines) {
    const m = need(w, c.id);
    if (statusOf(m) === 'done') refuse(`${m.id} is done; reopen it before ranking it.`);
    const rest = w.order.filter((x) => x !== m.id);
    const step = c.up != null ? c.up : c.down;
    if (step != null) {
      const n = Number(step);
      if (!Number.isInteger(n) || n < 1) refuse(`"${step}" is not a number of places; use 1 or more.`);
      if (c.up != null && c.down != null) refuse('Say up or down, not both.');
      const at = w.order.indexOf(m.id);
      const pos = c.up != null ? Math.max(0, at - n) : Math.min(rest.length, at + n);
      rest.splice(pos, 0, m.id);
      w.order = rest;
      if (pos !== at) lines.push(`${m.id} ${pos < at ? 'up' : 'down'} ${Math.abs(pos - at)}`);
      return;
    }
    const to = String(c.to == null ? '' : c.to).trim().toLowerCase();
    let pos, label;
    if (to === 'top' || to === 'first') { pos = 0; label = 'to top'; }
    else if (to === 'bottom' || to === 'last') { pos = rest.length; label = 'to bottom'; }
    else if (/^\d+$/.test(to) && +to >= 1) { pos = Math.min(+to, rest.length + 1) - 1; label = 'rank ' + (pos + 1); }
    else refuse(`"${c.to}" is not a place in the order; use top, bottom or a position from 1 to ${w.order.length}.`);
    const was = w.order.join();
    rest.splice(pos, 0, m.id);
    w.order = rest;
    if (w.order.join() !== was) lines.push(`${m.id} ${label}`);
  },

  person(w, c, lines) {
    const m = need(w, c.id);
    const hasAdd = c.add !== undefined && c.add !== null, hasRemove = c.remove !== undefined && c.remove !== null;
    if (hasAdd === hasRemove) refuse('A person change needs either add or remove, with one name.');
    const name = oneLine(hasAdd ? c.add : c.remove, 'A name');
    if (!name) refuse('Give the name of the person.');
    if (name.includes(',')) refuse(`"${name}" has a comma; add one person at a time.`);
    const people = F.parsePeople(F.getValue(m.doc, 'people'));
    const i = people.findIndex((p) => p.toLowerCase() === name.toLowerCase());
    let who;
    if (hasAdd) {
      if (i >= 0) return;
      const written = writtenName(w, name, lines);
      people.push(written);
      lines.push(`${m.id} who+: ${written}`);
      who = written;
    } else {
      if (i < 0) refuse(`${name} is not on ${m.id}.`);
      lines.push(`${m.id} who-: ${people[i]}`);
      who = people.splice(i, 1)[0];
    }
    F.setValue(m.doc, 'people', F.formatPeople(people));
    splitOpenPeriod(w, m, people, who, hasAdd, lines);
    if (hasAdd) { const pf = personFile(w, who); if (pf) dropNext(w, m.id, 'now on it', lines, pf); }
  },

  note(w, c, lines) {
    const m = need(w, c.id);
    appendNoteTo(w, m.doc, m.id, c, lines);
  },

  notes(w, c, lines) {
    const m = need(w, c.id);
    editNotes(m.doc, m.id, c, lines);
  },

  period(w, c, lines) { rangeChange(w, c, lines, 'periods'); },
  blocked(w, c, lines) { rangeChange(w, c, lines, 'blocked'); },

  link(w, c, lines) {
    const m = need(w, c.id);
    const hasAdd = c.add !== undefined && c.add !== null, hasRemove = c.remove !== undefined && c.remove !== null;
    if (hasAdd === hasRemove) refuse('A link change needs either add {name, target} or remove (its index).');
    if (hasAdd) {
      const name = oneLine(c.add.name, 'A link name');
      const target = oneLine(c.add.target, 'A link target');
      if (!target) refuse('A link needs a target: a URL or a file path.');
      if (name.includes('|')) refuse('A link name cannot contain "|".');
      F.addValue(m.doc, 'link', F.formatLink({ name, target }));
      lines.push(`${m.id} link added: ${name || target}`);
    } else {
      const links = F.getValues(m.doc, 'link').map(F.parseLink);
      const which = asIndex(c.remove);
      let i;
      if (typeof which === 'number' || /^\s*\d+\s*$/.test(String(which))) {
        i = Number(which);
        if (!Number.isInteger(i) || i < 0 || i >= links.length) refuse(`${m.id} has no link number ${which}; it has ${links.length} (counted from 0).`);
      } else {
        const key = oneLine(typeof which === 'object' && which ? which.name || which.target : which, 'A link name').toLowerCase();
        if (!key) refuse('Say which link to remove: its name or its number.');
        let hits = links.map((l, n) => (l.name.toLowerCase() === key ? n : -1)).filter((n) => n >= 0);
        if (!hits.length) hits = links.map((l, n) => (l.target.toLowerCase() === key ? n : -1)).filter((n) => n >= 0);
        if (!hits.length) refuse(`${m.id} has no link named "${key}".`);
        if (hits.length > 1) refuse(`${m.id} has ${hits.length} links named "${key}"; remove one by its number.`);
        i = hits[0];
      }
      F.removeValue(m.doc, 'link', i);
      lines.push(`${m.id} link removed: ${links[i].name || links[i].target}`);
    }
  },

  mail(w, c, lines) {
    const m = need(w, c.id);
    const hasAdd = c.add !== undefined && c.add !== null, hasRemove = c.remove !== undefined && c.remove !== null;
    if (hasAdd === hasRemove) refuse('A mail change needs either add {subject, from, date, body} or remove (the file name).');
    const pre = mailsPrefix(m.id);
    if (hasAdd) {
      const a = c.add;
      const subject = oneLine(a.subject, 'The subject');
      if (!subject) refuse('A mail needs a subject.');
      const from = oneLine(a.from, 'The sender');
      const date = oneLine(a.date, 'The date') || w.today;
      needDate(date, 'The mail date');
      const file = oneLine(a.file, 'The original file name');
      if (file && (/[\\/]/.test(file) || file === '.' || file === '..')) refuse(`"${file}" must be a plain file name beside the mail, without folders.`);
      const body = a.body == null ? '' : String(a.body);
      const base = date + '-' + F.slug(subject);
      let name = base + '.md';
      for (let n = 2; current(w, pre + name) != null; n++) name = `${base}-${n}.md`;
      w.out[pre + name] = F.serializeMail({ subject, from, date, file, body });
      lines.push(`${m.id} mail added: ${subject}`);
    } else {
      const r = c.remove;
      let name = oneLine(typeof r === 'object' ? r.name || r.file : r, 'The mail file name');
      if (!name || /[\\/]/.test(name) || name.startsWith('.')) refuse(`"${name}" is not a mail file name.`);
      // The name of the mail file, with or without .md, or of the original it names in `file:`.
      const byOriginal = (n) => {
        const hit = Object.keys({ ...w.files, ...w.out }).filter((k) => k.startsWith(pre) && k.endsWith('.md') && !k.slice(pre.length).includes('/') && current(w, k) != null)
          .filter((k) => F.parseMail(k, current(w, k)).file.toLowerCase() === n.toLowerCase());
        return hit.length === 1 ? hit[0].slice(pre.length) : null;
      };
      const exists = (n) => current(w, pre + n) != null;
      const isMd = name.toLowerCase().endsWith('.md');
      if (!(isMd && exists(name))) name = exists(name + '.md') ? name + '.md' : byOriginal(name) || (isMd ? name : name + '.md');
      const text = current(w, pre + name);
      if (text == null) refuse(`${m.id} has no mail ${name}.`);
      w.out[pre + name] = null;
      lines.push(`${m.id} mail removed: ${F.parseMail(name, text).subject || name}`);
    }
  },

  new(w, c, lines) {
    const title = oneLine(c.title, 'The title');
    if (!title) refuse('A new mission needs a title.');
    const id = 'M-' + String(w.maxNumber + 1).padStart(3, '0');
    w.maxNumber += 1;
    const status = c.status ? fieldValue('status', c.status, id) : 'start';
    const length = c.length ? fieldValue('length', c.length, id) : 'short';
    const due = c.due ? fieldValue('due', c.due, id) : '';
    const people = (Array.isArray(c.people) ? c.people : F.parsePeople(c.people)).map((p) => oneLine(p, 'A name')).filter(Boolean);
    if (people.some((p) => p.includes(','))) refuse('A name cannot contain a comma.');
    const written = people.map((p) => writtenName(w, p, lines));
    const text = F.newMissionText({
      title, status, length, people: written, due,
      waiting: oneLine(c.waiting, 'Waiting on'),
      partners: oneLine(c.partners, 'Partners'),
      created: w.today,
      notes: c.notes ? F.toEol(String(c.notes), '\n') : '',
    });
    const rel = missionRel(id);
    const m = { id, rel, doc: F.parseDoc(text), isNew: true };
    w.missions.set(id, m);
    if (status !== 'done') w.order.push(id);
    w.created.push(id);
    lines.push(`${id} new: ${title}`);
    statusPeriods(w, m, 'start', status, lines);
  },

  'person-new'(w, c, lines) {
    const name = oneLine(c.name, 'A name');
    const bad = F.nameProblem(name);
    if (bad) refuse(bad);
    if (personFile(w, name)) refuse(`There is already a person ${personName(personFile(w, name))} on the team.`);
    createPerson(w, name, freeFolder(w, name), lines);
  },

  'person-set'(w, c, lines) {
    const p = needPerson(w, c.name);
    const field = String(c.field == null ? '' : c.field).trim().toLowerCase();
    if (field !== 'left') refuse(`"${c.field}" cannot be set; use left.`);
    const s = oneLine(c.value, 'The left date');
    const value = !s || NONE.test(s) ? '' : needDate(s, 'The left date');
    const now = F.getValue(p.doc, 'left');
    if (c.expect !== undefined && c.expect !== null) {
      const e = oneLine(c.expect, 'The left date');
      const exp = !e || NONE.test(e) ? '' : e;
      if (exp !== now) refuse(`${personName(p)} left is ${show('left', now)} now, not ${show('left', exp)}; nothing was changed.`);
    }
    if (value === now) return;
    lines.push(`${personName(p)} left: ${show('left', now)} → ${show('left', value)}`);
    F.setValue(p.doc, 'left', value);
  },

  'person-rename'(w, c, lines) {
    const p = needPerson(w, c.name);
    const old = personName(p);
    const to = oneLine(c.to, 'The new name');
    const bad = F.nameProblem(to);
    if (bad) refuse(bad);
    const other = personFile(w, to);
    if (other && other !== p) refuse(`There is already a person ${personName(other)} on the team.`);
    if (to === old) return;
    const swap = (n) => (sameName(n, old) ? to : n);
    let used = 0;
    for (const m of w.missions.values()) {
      let touched = false;
      const people = missionPeople(m);
      if (people.some((n) => sameName(n, old))) {
        F.setValue(m.doc, 'people', F.formatPeople(people.map(swap)));
        touched = true;
      }
      const pp = periodsOf(m);
      let changed = false;
      for (const x of pp.periods) {
        if (x.people && x.people.some((n) => sameName(n, old))) { x.people = x.people.map(swap); changed = true; }
      }
      if (changed) { pp.write(); touched = true; }
      if (touched) used++;
    }
    F.setValue(p.doc, 'name', to);
    lines.push(`${old} name: ${old} → ${to}${used ? ` (on ${used} mission${used === 1 ? '' : 's'})` : ''}`);
  },

  'person-entry'(w, c, lines) {
    const p = needPerson(w, c.name);
    const name = personName(p);
    const kind = String(c.kind == null ? '' : c.kind).trim().toLowerCase();
    const k = ENTRY_KINDS[kind];
    if (!k) refuse('A person entry needs a kind: away, next, goal or event.');
    const given = ['add', 'set', 'remove'].filter((x) => c[x] !== undefined && c[x] !== null);
    if (given.length !== 1) refuse('A person entry needs exactly one of add, set or remove.');
    const values = F.getValues(p.doc, kind);
    const items = values.map(k.parse);
    const index = (raw) => {
      const i = typeof raw === 'string' && !/^\s*\d+\s*$/.test(raw) ? NaN : Number(raw);
      if (!Number.isInteger(i) || i < 0 || i >= values.length) refuse(`${name} has no ${kind} number ${raw}; it has ${values.length} (counted from 0).`);
      return i;
    };
    const clash = (item, except) => {
      if (kind === 'next' && items.some((x, i) => x && i !== except && x.id === item.id)) refuse(`${name} already has ${item.id} planned; remove it first or set its date.`);
    };
    if (given[0] === 'add') {
      if (!c.add || typeof c.add !== 'object') refuse(`Adding a ${kind} line needs its fields.`);
      const item = k.make(c.add, null, w);
      clash(item, -1);
      F.addValue(p.doc, kind, k.format(item));
      lines.push(`${name} ${kind}+: ${k.label(item)}`);
    } else if (given[0] === 'set') {
      if (!c.set || typeof c.set !== 'object') refuse(`Changing a ${kind} line needs its index and the new fields.`);
      const i = index(c.set.index);
      if (!items[i]) refuse(`${name} ${kind} number ${i} cannot be read; fix it by hand first.`);
      const item = k.make(c.set, items[i], w);
      if (k.format(item) === k.format(items[i])) return;
      clash(item, i);
      F.setNthValue(p.doc, kind, i, k.format(item));
      lines.push(`${name} ${kind}: ${k.label(items[i])} → ${k.label(item)}`);
    } else {
      let which = asIndex(c.remove);
      let i;
      const id = kind === 'next' && typeof which === 'string' ? F.normalizeId(which) : null;
      if (id) {
        i = items.findIndex((x) => x && x.id === id);
        if (i < 0) refuse(`${name} has no plan for ${id}.`);
      } else i = index(which);
      lines.push(`${name} ${kind}-: ${items[i] ? k.label(items[i]) : values[i]}`);
      F.removeValue(p.doc, kind, i);
    }
  },

  'person-note'(w, c, lines) {
    const p = needPerson(w, c.name, { reserveOk: true });
    appendNoteTo(w, p.doc, personName(p), c, lines);
  },

  'person-notes'(w, c, lines) {
    const p = needPerson(w, c.name, { reserveOk: true });
    editNotes(p.doc, personName(p), c, lines);
  },
};

export const changeType = (c) => String((c && (c.type || c.op || c.kind || c.change || c.action)) || '').toLowerCase();

// Apply a group of changes to a snapshot. Nothing is changed unless every change is valid.
// Returns { ok: true, lines, writes: { rel: {before, after} }, created: [ids], snapshot }
//      or { ok: false, error }.
export function applyToSnapshot(snapshot, changes, { today } = {}) {
  try {
    if (!F.isDate(today)) refuse(`Today's date "${today}" is not a real date.`);
    const list = Array.isArray(changes) ? changes : [changes];
    const w = load(snapshot, today);
    const lines = [];
    for (const c of list) {
      if (!c || typeof c !== 'object') refuse('Each change must be an object such as {type: "set", id: "M-003", field: "status", value: "done"}.');
      const type = changeType(c);
      if (!CHANGE_TYPES.includes(type)) refuse(`"${type || '(none)'}" is not a kind of change; use ${CHANGE_TYPES.join(', ')}.`);
      ops[type](w, c, lines);
    }
    const writes = {};
    const note = (rel, after) => {
      const before = w.files[rel] == null ? null : w.files[rel];
      if (before === after) return;
      if (w.badEncoding.has(rel)) refuse(`${rel} is not saved as UTF-8; save it as UTF-8 and try again.`);
      writes[rel] = { before, after };
    };
    for (const m of w.missions.values()) {
      const after = F.serializeDoc(m.doc);
      if (after !== w.files[m.rel] && m.doc.hasHeader && !m.doc.closed && !m.isNew) {
        refuse(`The header of ${m.id} has no closing --- line; fix ${m.rel} by hand first.`);
      }
      note(m.rel, after);
    }
    for (const p of w.people.values()) {
      const after = F.serializeDoc(p.doc);
      if (after !== w.files[p.rel] && p.doc.hasHeader && !p.doc.closed && !p.isNew) {
        refuse(`The header of ${personName(p)} has no closing --- line; fix ${p.rel} by hand first.`);
      }
      note(p.rel, after);
    }
    for (const rel of Object.keys(w.out)) note(rel, w.out[rel]);
    if (w.order.join() !== w.orderBefore.join()) note('order.txt', F.serializeOrder(w.order, w.orderEol));

    const files = { ...snapshot.files };
    for (const [rel, { after }] of Object.entries(writes)) { if (after == null) delete files[rel]; else files[rel] = after; }
    const folders = [...new Set([...snapshot.folders, ...w.created])];
    const peopleFolders = [...w.people.keys()].filter((f) => files[personRel(f)] != null);
    const next = { ...snapshot, files, folders, peopleFolders, maxNumber: w.maxNumber };
    return { ok: true, lines: Object.keys(writes).length ? lines : [], writes, created: w.created, snapshot: next };
  } catch (e) {
    if (e instanceof ChangeError) return { ok: false, error: e.message, ...(e.code ? { code: e.code, notes: e.notes } : {}) };
    throw e;
  }
}

// ---- change lines ----

const fail = (error) => ({ ok: false, error });
const ok = (changes) => ({ ok: true, changes });
const ID_IN_TEXT = /\bm[-\s]?(\d+)\b/i;
const splitNames = (s) => s.split(/\s*(?:,|\+|&|\band\b)\s*/i).map((x) => x.trim()).filter(Boolean);
const noneToEmpty = (s) => (NONE.test(s.trim()) ? '' : s.trim());
const hasMission = (state, id) => !state || !Array.isArray(state.missions) || state.missions.some((m) => m.id === id);

function statusOrLength(text, id) {
  const s = text.replace(/^(?:is|now|mark(?:ed)?(?:\s+as)?|set(?:\s+to)?|as)\s+/i, '').trim();
  const arrow = /^(.+?)\s*(?:->|→|=>)\s*(.+)$/.exec(s);
  const from = arrow ? arrow[1] : null, to = arrow ? arrow[2] : s;
  if (F.statusKey(to) && (!from || F.statusKey(from))) {
    return { type: 'set', id, field: 'status', value: F.statusKey(to), ...(from ? { expect: F.statusKey(from) } : {}) };
  }
  if (F.lengthKey(to) && (!from || F.lengthKey(from))) {
    return { type: 'set', id, field: 'length', value: F.lengthKey(to), ...(from ? { expect: F.lengthKey(from) } : {}) };
  }
  return null;
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth',
  'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];
const ORDINAL = '(\\d+(?:st|nd|rd|th)|' + ORDINALS.join('|') + ')';
const ordinalValue = (w) => { const i = ORDINALS.indexOf(w.toLowerCase()); return i >= 0 ? i + 1 : parseInt(w, 10); };
const LEAD = '(?:(?:move\\s+(?:it\\s+)?to|make\\s+it|should\\s+be|is|to)\\s+)?(?:the\\s+)?';
// "priority 3", "third priority", "3rd", "#3", "number 3", "second most important", "top priority", "last" -> 'top', 'bottom', a 1-based position, or null.
function positionPhrase(rest) {
  let m;
  if ((m = new RegExp('^' + LEAD + '(?:top\\s+priority|highest\\s+priority|most\\s+important|top\\s+importance)$', 'i').exec(rest))) return 'top';
  if ((m = new RegExp('^' + LEAD + '(?:lowest\\s+priority|least\\s+important|last|bottom\\s+priority)$', 'i').exec(rest))) return 'bottom';
  const num = (s) => { const n = ordinalValue(s); return n >= 1 ? n : null; };
  if ((m = new RegExp('^' + LEAD + '(?:priority|importance|number|no\\.?|rank|position)\\s*:?\\s*#?(\\d+)$', 'i').exec(rest))) return num(m[1]);
  if ((m = new RegExp('^' + LEAD + '#(\\d+)$', 'i').exec(rest))) return num(m[1]);
  if ((m = new RegExp('^' + LEAD + '(?:number\\s+)?' + ORDINAL + '(?:\\s+(?:priority|most\\s+important|in\\s+importance|in\\s+priority))?$', 'i').exec(rest))) return num(m[1]);
  return null;
}

// A person line is recognised by its shape: the person's words, a person keyword, an optional
// index or add/remove/edit/replace, then ":". The name is looked up when the group is applied.
// Returns null when the line is not a person line.
const PERSON_LINE = /^([^:|,()/+&]+?)\s+(away|next|goal|event|notes?|left|rename)(\+)?(?:\s+(add|remove|edit|replace|#?\d+))?\s*:\s*([\s\S]*)$/i;

function parsePersonLine(full) {
  let m = /^person\s+new\s*:\s*(.+?)[\s.,;]*$/i.exec(full);
  if (m) return ok([{ type: 'person-new', name: m[1].trim() }]);
  m = PERSON_LINE.exec(full);
  if (!m) return null;
  const name = m[1].trim();
  if (ID_IN_TEXT.test(name)) return null; // "M-006 note: …" is a mission line
  const kw = m[2].toLowerCase(), sub = m[4] ? m[4].toLowerCase().replace('#', '') : '';
  const body = m[5];
  const trim = (t) => t.replace(/[\s,;]+$/, '');
  const split = (t) => { const i = t.indexOf('|'); return i < 0 ? [t.trim(), null] : [t.slice(0, i).trim(), t.slice(i + 1).trim()]; };
  const isIndex = /^\d+$/.test(sub);
  const bad = (example) => fail(`Write it as: ${name} ${example}`);
  const entry = (kind, extra) => ok([{ type: 'person-entry', name, kind, ...extra }]);
  if (kw === 'rename') {
    if (sub) return null;
    const to = trim(body).trim();
    if (!to) return bad('rename: Dana Levi');
    return ok([{ type: 'person-rename', name, to }]);
  }
  if (kw === 'left') {
    if (sub) return null;
    return ok([{ type: 'person-set', name, field: 'left', value: noneToEmpty(body.replace(/[\s.,;]+$/, '')) }]);
  }
  if (kw === 'note' || kw === 'notes') {
    if (!sub) {
      if (!body.trim()) return fail('A note needs some text.');
      return ok([{ type: 'person-note', name, text: body.trim() }]);
    }
    if (sub === 'replace') return ok([{ type: 'person-notes', name, text: body.trim() + '\n' }]);
    if (sub === 'edit') {
      const at = body.indexOf(' => ');
      const find = at < 0 ? (/\s=>$/.test(body) ? body.replace(/\s=>$/, '') : null) : body.slice(0, at);
      if (find == null || !find.trim()) return bad('note edit: old text => new text (nothing after => deletes the old text).');
      return ok([{ type: 'person-notes', name, find: find.trim(), replace: at < 0 ? '' : body.slice(at + 4).trim() }]);
    }
    return null;
  }
  if (sub === 'edit' || sub === 'replace') return null;
  if (sub === 'remove') {
    const v = body.replace(/^#/, '').replace(/[\s.,;]+$/, '');
    if (!v) return bad(`${kw} remove: 0 (the number counts from 0).`);
    return entry(kw, { remove: /^\d+$/.test(v) ? Number(v) : v });
  }
  const at = isIndex ? { index: Number(sub) } : null;
  const wrap = (fields) => (at ? { set: { ...at, ...fields } } : { add: fields });
  const range = (t) => {
    const r = /^(\S+?)\s*\.\.\s*(\S*)$/.exec(t);
    if (r) return { from: r[1], to: r[2], open: true };
    return /^\S+$/.test(t) ? { from: t, to: t } : null;
  };
  if (kw === 'away') {
    const [rt, reason] = split(trim(body));
    const r = range(rt);
    if (!r) return bad('away: 2026-12-20..2027-01-03 | vacation (leave out the end date when the return is not known).');
    return entry('away', wrap({ from: r.from, to: r.to, ...(reason !== null ? { reason } : {}) }));
  }
  if (kw === 'event') {
    const [rt, text] = split(trim(body));
    const r = range(rt);
    if (!r || (r.open && !r.to) || (!text && !at)) return bad('event: 2026-12-14..2026-12-16 | Kubernetes course');
    return entry('event', wrap({ from: r.from, to: r.to, ...(text ? { text } : {}) }));
  }
  if (kw === 'next') {
    const [idText, from] = split(trim(body));
    const id = F.normalizeId(idText);
    if (!id) return bad('next: M-012 | 2027-01-04 (the date is optional).');
    return entry('next', wrap({ id, ...(from !== null ? { from } : {}) }));
  }
  const [text, by] = split(body.trim());
  if (!text && !at) return bad('goal: Run a design review | 2027-03-31 (the date is optional).');
  return entry('goal', wrap({ ...(text ? { text } : {}), ...(by !== null ? { by } : {}) }));
}

// Parse one change line. Returns { ok: true, changes: [...] } or { ok: false, error }.
// With a state, ids that do not exist are refused here already.
export function parseChangeLine(text, state) {
  // A trailing comma or full stop is forgiven on commands, but free text (a note, a title) is kept exactly as typed.
  const full = String(text == null ? '' : text).trim();
  const raw = full.replace(/[\s.,;]+$/, '');
  if (!raw) return fail('Type a change first. ' + EXAMPLES);

  const personLine = parsePersonLine(full);
  if (personLine) return personLine;

  let m = /^new(?:\s+(short|medium|long))?\s*:\s*(.+)$/i.exec(full);
  if (m) return ok([{ type: 'new', title: m[2].trim(), ...(m[1] ? { length: m[1].toLowerCase() } : {}) }]);

  const im = ID_IN_TEXT.exec(raw);
  if (!im) return fail('Name the mission by its number. ' + EXAMPLES);
  const id = F.normalizeId('M-' + im[1]);
  if (!hasMission(state, id)) return fail(`There is no mission ${id}.`);
  const rest = raw.slice(im.index + im[0].length).replace(/^\s*:?\s*/, '');
  const restFull = full.slice(im.index + im[0].length).replace(/^\s*:?\s*/, '');
  const set = (field, value, extra) => ok([{ type: 'set', id, field, value, ...(extra || {}) }]);

  if ((m = /^(?:notes?\s+replace|replace\s+(?:the\s+)?notes?)\s*:\s*([\s\S]+)$/i.exec(restFull))) return ok([{ type: 'notes', id, text: m[1].trim() + '\n' }]);
  if ((m = /^(?:notes?\s+edit|edit\s+(?:the\s+)?notes?)\s*:\s*([\s\S]+)$/i.exec(restFull))) {
    const at = m[1].indexOf(' => ');
    const find = at < 0 ? (/\s=>$/.test(m[1]) ? m[1].replace(/\s=>$/, '') : null) : m[1].slice(0, at);
    if (find == null || !find.trim()) return fail(`Write it as: ${id} note edit: old text => new text (nothing after => deletes the old text).`);
    return ok([{ type: 'notes', id, find: find.trim(), replace: at < 0 ? '' : m[1].slice(at + 4).trim() }]);
  }
  if ((m = /^(?:links?\s+remove|remove\s+(?:the\s+)?link)\s*:?\s*(.+)$/i.exec(rest))) {
    const v = m[1].trim();
    return ok([{ type: 'link', id, remove: /^\d+$/.test(v) ? Number(v) : v }]);
  }
  const periodText = restFull.replace(/[\s,;]+$/, '');
  const range = (s) => { const r = /^(\S+?)\s*\.\.\s*(\S*)$/.exec(s.trim()); return r ? { from: r[1], to: r[2] } : null; };
  // A range with optional names in parentheses: `2026-11-10..2026-11-11 (Dana, Noa)`; `()` means nobody.
  const namedRange = (s) => {
    const r = /^(\S+?)\s*\.\.\s*([^\s(]*)\s*(?:\(([^()]*)\))?$/.exec(s.trim());
    if (!r) return null;
    return { from: r[1], to: r[2], ...(r[3] !== undefined ? { people: splitNames(r[3]) } : {}) };
  };
  const peopleList = (t) => {
    const v = t.trim().replace(/[.;]+$/, '');
    if (/^(unknown|\?|who\?)$/i.test(v)) return null;
    if (v === '()' || /^(nobody|none)$/i.test(v)) return [];
    return splitNames(v);
  };
  const badRange = () => fail(`Write the period as from..to, for example: ${id} period add: 2026-11-10..2026-11-18 (leave out the end while the work goes on).`);
  if ((m = /^(?:periods?\s+add|add\s+(?:a\s+)?(?:work\s+)?period)\s*:?\s*(.+)$/i.exec(periodText))) {
    const r = namedRange(m[1]);
    return r ? ok([{ type: 'period', id, add: r }]) : badRange();
  }
  if ((m = /^(?:periods?\s+remove|remove\s+(?:the\s+)?(?:work\s+)?period)\s*:?\s*#?(\d+)$/i.exec(rest))) return ok([{ type: 'period', id, remove: Number(m[1]) }]);
  if ((m = /^periods?\s*#?(\d+)\s+(?:people|who|names)\s*:\s*(.*)$/i.exec(periodText))) {
    if (!m[2].trim()) return fail(`Say who worked in it, for example: ${id} period ${m[1]} people: Dana, me (or "unknown").`);
    return ok([{ type: 'period', id, set: { index: Number(m[1]), people: peopleList(m[2]) } }]);
  }
  if ((m = /^periods?\s*#?(\d+)\s*:\s*(.+)$/i.exec(periodText))) {
    const r = namedRange(m[2]);
    return r ? ok([{ type: 'period', id, set: { index: Number(m[1]), ...r } }]) : badRange();
  }
  const badBlocked = () => fail(`Write the blocked range as from..to, for example: ${id} blocked add: 2026-11-16..2026-11-24 (leave out the end while it is still blocked).`);
  if ((m = /^blocked\s+add\s*:?\s*(.+)$/i.exec(periodText))) {
    const r = range(m[1]);
    return r ? ok([{ type: 'blocked', id, add: r }]) : badBlocked();
  }
  if ((m = /^blocked\s+remove\s*:?\s*#?(\d+)$/i.exec(rest))) return ok([{ type: 'blocked', id, remove: Number(m[1]) }]);
  if ((m = /^blocked\s*#?(\d+)\s*:\s*(.+)$/i.exec(periodText))) {
    const r = range(m[2]);
    return r ? ok([{ type: 'blocked', id, set: { index: Number(m[1]), ...r } }]) : badBlocked();
  }
  if ((m = /^(?:mails?\s+remove|remove\s+(?:the\s+)?mail)\s*:?\s*(.+)$/i.exec(rest))) return ok([{ type: 'mail', id, remove: m[1].trim() }]);
  if ((m = /^(?:mails?(?:\s+add)?|add\s+(?:a\s+)?mail)\s*:\s*([\s\S]+)$/i.exec(restFull))) {
    const parts = m[1].split('|');
    const [subject, from, date] = parts.slice(0, 3).map((x) => x.trim());
    const body = parts.length > 3 ? parts.slice(3).join('|').trim() : '';
    if (!subject) return fail(`A mail needs a subject: ${id} mail: subject | sender | YYYY-MM-DD | text.`);
    return ok([{ type: 'mail', id, add: { subject, from: from || '', date: date || '', body: body ? body + '\n' : '' } }]);
  }
  if ((m = /^(?:attach(?:\s+(?:the\s+)?mail(?:\s+file)?)?)\s*:\s*(.+)$/i.exec(restFull))) {
    const p = m[1].trim().replace(/^"(.*)"$/, '$1');
    return ok([{ type: 'attach', id, path: p, name: p.split(/[\\/]/).pop() }]);
  }
  if ((m = /^notes?\s*\+?\s*:\s*([\s\S]+)$/i.exec(restFull))) return ok([{ type: 'note', id, text: m[1].trim() }]);
  if ((m = /^title\s*:\s*(.+)$/i.exec(restFull))) return set('title', m[1].trim());
  if ((m = /^waiting(?:\s+(?:on|for))?\s*:\s*(.*)$/i.exec(rest)) || (m = /^waiting\s+(?:on|for)\s+(.+)$/i.exec(rest))) return set('waiting', noneToEmpty(m[1]));
  if ((m = /^partners?\s*:\s*(.*)$/i.exec(rest))) return set('partners', noneToEmpty(m[1]));
  if ((m = /^(?:due(?:\s+date)?|deadline)\s*:?\s*(.*)$/i.exec(rest))) {
    const v = m[1].trim();
    if (!v) return fail(`Give the deadline as a date, for example: ${id} due 2026-12-20 (or "${id} due: none").`);
    if (NONE.test(v)) return set('due', '');
    if (!F.isDate(v)) return fail(`"${v}" is not a real date; write it as YYYY-MM-DD, for example: ${id} due 2026-12-20.`);
    return set('due', v);
  }
  if ((m = /^(status|length)\s*:?\s*(.+)$/i.exec(rest))) {
    const c = statusOrLength(m[2], id);
    if (c && c.field === m[1].toLowerCase()) return ok([c]);
    return fail(m[1].toLowerCase() === 'status'
      ? `"${m[2]}" is not a status. Use can start, working, partly done, blocked or done.`
      : `"${m[2]}" is not a length. Use short, medium or long.`);
  }
  if ((m = /^link\s*:\s*(.+)$/i.exec(rest))) {
    const l = F.parseLink(m[1]);
    return ok([{ type: 'link', id, add: { name: l.name, target: l.target } }]);
  }
  if ((m = /^(?:who\s*\+\s*:?|add(?:\s+person)?\s*:?)\s*(.+)$/i.exec(rest))) {
    return ok(splitNames(m[1]).map((name) => ({ type: 'person', id, add: name })));
  }
  if ((m = /^(?:who\s*-\s*:?|remove(?:\s+person)?\s*:?)\s*(.+)$/i.exec(rest))) {
    return ok(splitNames(m[1]).map((name) => ({ type: 'person', id, remove: name })));
  }
  if ((m = /^(?:(?:move|put|place)\s+)?(above|before|over|below|after|under|(?:is\s+)?(?:more|less)\s+(?:important|urgent)\s+than)\s+m[-\s]?(\d+)$/i.exec(rest))) {
    const other = F.normalizeId('M-' + m[2]);
    if (!hasMission(state, other)) return fail(`There is no mission ${other}.`);
    const where = /^(above|before|over)$|more/i.test(m[1]) ? 'above' : 'below';
    return ok([{ type: 'move', id, where, other }]);
  }
  if ((m = /^(?:(?:move|put|place)\s+)?(?:to\s+)?(?:the\s+)?(top|bottom|first|last|most important|least important)$/i.exec(rest))) {
    const to = /^(top|first|most important)$/i.test(m[1]) ? 'top' : 'bottom';
    return ok([{ type: 'rank', id, to }]);
  }
  if ((m = /^(?:(?:move|put|place)\s+)?(?:(up|higher|more\s+important|more\s+urgent|raise)|(down|lower|less\s+important|less\s+urgent))(?:\s+(?:by\s+)?(\d+)(?:\s+(?:places?|spots?|steps?))?)?$/i.exec(rest))) {
    const n = m[3] ? parseInt(m[3], 10) : 1;
    return ok([{ type: 'rank', id, ...(m[1] ? { up: n } : { down: n }) }]);
  }
  // Plain position phrases: "is third priority", "priority 3", "#3", "second most important", "top priority", "last".
  const pos = positionPhrase(rest);
  if (pos) return ok([{ type: 'rank', id, to: pos }]);
  if ((m = /^(?:(?:move|put|place)\s+)?(?:to\s+(?:rank\s+|position\s+|place\s+)?|rank\s*:?\s*|position\s*:?\s*)#?(\d+)$/i.exec(rest))) {
    return ok([{ type: 'rank', id, to: parseInt(m[1], 10) }]);
  }
  const c = statusOrLength(rest, id);
  if (c) return ok([c]);
  return fail(`Not understood: "${raw}". ${EXAMPLES}`);
}

// Parse several lines (one change per line; blank lines skipped) into one group.
export function parseChangeText(text, state) {
  const lines = String(text == null ? '' : text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return parseChangeLine('', state);
  const changes = [];
  for (let i = 0; i < lines.length; i++) {
    const r = parseChangeLine(lines[i], state);
    if (!r.ok) return fail(lines.length > 1 ? `Line ${i + 1} ("${lines[i]}"): ${r.error}` : r.error);
    changes.push(...r.changes);
  }
  return ok(changes);
}
