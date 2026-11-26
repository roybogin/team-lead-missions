// The change engine: parse change lines, apply change objects to a snapshot of the data folder's
// texts, and describe each applied change in one log line. No file access here.
//
// A snapshot is { files: { 'order.txt': text, 'missions/M-003/mission.md': text,
//   'missions/M-003/mails/<name>.md': text, ... }, folders: ['M-001', ...], maxNumber, badEncoding: [rel] }.
// Paths in a snapshot always use '/'; the store turns them into real paths.

import * as F from './format.mjs';

export const missionRel = (id) => `missions/${id}/mission.md`;
export const mailsPrefix = (id) => `missions/${id}/mails/`;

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
const CHANGE_TYPES = ['set', 'move', 'rank', 'person', 'note', 'notes', 'period', 'link', 'mail', 'new'];

const EXAMPLES = 'Try: M-013 above M-009, M-010 to top, M-009 priority 3.';

// ---- state ----

function mailNames(files, id) {
  const pre = mailsPrefix(id);
  return Object.keys(files).filter((k) => k.startsWith(pre) && files[k] != null && !k.slice(pre.length).includes('/')).map((k) => k.slice(pre.length)).sort();
}

// The public state: { missions: [...sorted by id], order: [open ids, cleaned] }.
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
  return { missions, order };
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

function periodsOf(m) {
  const { periods, bad } = F.parsePeriods(F.getValue(m.doc, 'periods'));
  return {
    periods,
    write() {
      if (bad.length) refuse(`The work periods of ${m.id} cannot be read ("${bad.join(', ')}"); fix them by hand first.`);
      F.setValue(m.doc, 'periods', F.formatPeriods(periods));
    },
  };
}

function setStatus(w, m, from, to, lines) {
  F.setValue(m.doc, 'status', to);
  const p = periodsOf(m);
  const open = p.periods.filter((x) => !x.to);
  if (to === 'working' && !open.length) {
    p.periods.push({ from: w.today, to: '' });
    p.write();
    lines.push(`${m.id} work started ${w.today}`);
  } else if (to !== 'working' && open.length) {
    for (const x of open) x.to = x.from > w.today ? x.from : w.today;
    p.write();
    lines.push(`${m.id} work ${to === 'done' ? 'ended' : 'paused'} ${w.today}`);
  }
  if (to === 'done') w.order = w.order.filter((x) => x !== m.id);
  else if (from === 'done' && !w.order.includes(m.id)) w.order.push(m.id);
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
    if (hasAdd) {
      if (i >= 0) return;
      people.push(name);
      lines.push(`${m.id} who+: ${name}`);
    } else {
      if (i < 0) refuse(`${name} is not on ${m.id}.`);
      lines.push(`${m.id} who-: ${people[i]}`);
      people.splice(i, 1);
    }
    F.setValue(m.doc, 'people', F.formatPeople(people));
  },

  note(w, c, lines) {
    const m = need(w, c.id);
    const text = String(c.text == null ? '' : c.text).replace(/\s+$/, '');
    if (!text.trim()) refuse('A note needs some text.');
    F.appendNote(m.doc, text);
    const first = text.trim().split(/\r?\n/)[0];
    lines.push(`${m.id} note+: ${first.length > 80 ? first.slice(0, 79) + '…' : first}`);
  },

  notes(w, c, lines) {
    const m = need(w, c.id);
    if (c.find !== undefined && c.find !== null) {
      if (typeof c.find !== 'string' || !c.find.trim()) refuse('Say which text of the notes to change.');
      const find = F.toEol(c.find, m.doc.eol);
      const replace = F.toEol(c.replace == null ? '' : String(c.replace), m.doc.eol);
      const notes = m.doc.notes || '';
      const at = notes.indexOf(find);
      if (at < 0) refuse(`The notes of ${m.id} do not contain "${c.find}"; copy the text exactly as show prints it.`);
      if (notes.indexOf(find, at + 1) >= 0) refuse(`"${c.find}" appears more than once in the notes of ${m.id}; quote more of the text around it.`);
      if (F.setNotes(m.doc, notes.slice(0, at) + replace + notes.slice(at + find.length))) {
        const short = (t) => (t.length > 40 ? t.slice(0, 39) + '…' : t);
        lines.push(`${m.id} notes: ${short(c.find.trim())} → ${replace.trim() ? short(String(c.replace).trim()) : 'removed'}`);
      }
      return;
    }
    if (typeof c.text !== 'string') refuse('Replacing the notes needs the whole text.');
    if (c.expect !== undefined && c.expect !== null) {
      if (typeof c.expect !== 'string') refuse('"expect" must be the notes text the editor started from.');
      if (sameNotes(c.expect) !== sameNotes(m.doc.notes)) {
        refuse(`The notes of ${m.id} were changed by someone else; nothing was saved.`, { code: 'notes-changed', notes: F.toEol(m.doc.notes, '\n') });
      }
    }
    if (F.setNotes(m.doc, F.toEol(c.text, m.doc.eol))) lines.push(`${m.id} notes updated`);
  },

  period(w, c, lines) {
    const m = need(w, c.id);
    const given = ['add', 'set', 'remove'].filter((k) => c[k] !== undefined && c[k] !== null);
    if (given.length !== 1) refuse('A period change needs exactly one of add, set or remove.');
    const p = periodsOf(m);
    const index = (raw) => {
      const i = Number(raw);
      if (!Number.isInteger(i) || i < 0 || i >= p.periods.length) refuse(`${m.id} has no work period number ${raw}; it has ${p.periods.length} (counted from 0).`);
      return i;
    };
    const check = (from, to) => {
      needDate(from, 'The start of the period');
      if (to) { needDate(to, 'The end of the period'); if (to < from) refuse(`The period ${from}..${to} ends before it starts.`); }
      return { from, to };
    };
    const norm = (v) => (v == null ? '' : String(v).trim());
    // `check` reports an open period on a mission that is not being worked on, so it is never written.
    const notOpen = (np) => {
      if (!np.to && statusOf(m) !== 'working') refuse(`${m.id} is not being worked on, so its work period needs an end date; set it to working first to leave one open.`);
    };
    if (given[0] === 'add') {
      const np = check(norm(c.add.from), norm(c.add.to));
      notOpen(np);
      p.periods.push(np);
      if (!np.to && p.periods.filter((x) => !x.to).length > 1) refuse(`${m.id} already has an open work period; close it first.`);
      lines.push(`${m.id} work period added ${F.formatPeriod(np)}`);
    } else if (given[0] === 'set') {
      const i = index(c.set.index);
      const old = p.periods[i];
      const np = check(c.set.from !== undefined ? norm(c.set.from) : old.from, c.set.to !== undefined ? norm(c.set.to) : old.to);
      if (np.from === old.from && np.to === old.to) return;
      notOpen(np);
      p.periods[i] = np;
      if (p.periods.filter((x) => !x.to).length > 1) refuse(`${m.id} already has an open work period; close it first.`);
      lines.push(`${m.id} work period: ${F.formatPeriod(old)} → ${F.formatPeriod(np)}`);
    } else {
      const i = index(asIndex(c.remove));
      lines.push(`${m.id} work period removed ${F.formatPeriod(p.periods[i])}`);
      p.periods.splice(i, 1);
    }
    p.write();
  },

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
    const text = F.newMissionText({
      title, status, length, people, due,
      waiting: oneLine(c.waiting, 'Waiting on'),
      partners: oneLine(c.partners, 'Partners'),
      periods: status === 'working' ? [{ from: w.today, to: '' }] : [],
      created: w.today,
      notes: c.notes ? F.toEol(String(c.notes), '\n') : '',
    });
    const rel = missionRel(id);
    w.missions.set(id, { id, rel, doc: F.parseDoc(text), isNew: true });
    if (status !== 'done') w.order.push(id);
    w.created.push(id);
    lines.push(`${id} new: ${title}`);
    if (status === 'working') lines.push(`${id} work started ${w.today}`);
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
    for (const rel of Object.keys(w.out)) note(rel, w.out[rel]);
    if (w.order.join() !== w.orderBefore.join()) note('order.txt', F.serializeOrder(w.order, w.orderEol));

    const files = { ...snapshot.files };
    for (const [rel, { after }] of Object.entries(writes)) { if (after == null) delete files[rel]; else files[rel] = after; }
    const folders = [...new Set([...snapshot.folders, ...w.created])];
    const next = { ...snapshot, files, folders, maxNumber: w.maxNumber };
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

// Parse one change line. Returns { ok: true, changes: [...] } or { ok: false, error }.
// With a state, ids that do not exist are refused here already.
export function parseChangeLine(text, state) {
  // A trailing comma or full stop is forgiven on commands, but free text (a note, a title) is kept exactly as typed.
  const full = String(text == null ? '' : text).trim();
  const raw = full.replace(/[\s.,;]+$/, '');
  if (!raw) return fail('Type a change first. ' + EXAMPLES);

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
  const badRange = () => fail(`Write the period as from..to, for example: ${id} period add: 2026-11-10..2026-11-18 (leave out the end while the work goes on).`);
  if ((m = /^(?:periods?\s+add|add\s+(?:a\s+)?(?:work\s+)?period)\s*:?\s*(.+)$/i.exec(periodText))) {
    const r = range(m[1]);
    return r ? ok([{ type: 'period', id, add: r }]) : badRange();
  }
  if ((m = /^(?:periods?\s+remove|remove\s+(?:the\s+)?(?:work\s+)?period)\s*:?\s*#?(\d+)$/i.exec(rest))) return ok([{ type: 'period', id, remove: Number(m[1]) }]);
  if ((m = /^periods?\s*#?(\d+)\s*:\s*(.+)$/i.exec(periodText))) {
    const r = range(m[2]);
    return r ? ok([{ type: 'period', id, set: { index: Number(m[1]), ...r } }]) : badRange();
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
