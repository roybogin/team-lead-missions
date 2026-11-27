// Parse and serialise mission.md, mail files and order.txt.
// The header is `key: value` lines between two `---` lines; deliberately not YAML.
// Every untouched header line, the notes and the line endings survive a rewrite byte for byte.

export const STATUSES = [
  { key: 'start', label: 'Can start', words: ['can start', 'start', 'ready', 'not started', 'unblocked'] },
  { key: 'working', label: 'Being worked on', words: ['working', 'being worked on', 'worked on', 'in progress', 'started'] },
  { key: 'partial', label: 'Partly done', words: ['partly done', 'partly', 'partial', 'parked', 'paused'] },
  { key: 'blocked', label: 'Blocked on someone', words: ['blocked', 'blocked on someone', 'waiting'] },
  { key: 'done', label: 'Done', words: ['done', 'finished', 'closed'] },
];
export const LENGTHS = [
  { key: 'short', label: 'Short', hint: 'up to 2 weeks' },
  { key: 'medium', label: 'Medium', hint: 'up to a month' },
  { key: 'long', label: 'Long', hint: 'over a month' },
];
export const STATUS_KEYS = STATUSES.map((s) => s.key);
export const LENGTH_KEYS = LENGTHS.map((l) => l.key);

// Header keys the program knows, in the order new lines are placed.
export const KNOWN_KEYS = ['title', 'status', 'length', 'people', 'waiting', 'due', 'partners', 'periods', 'blocked', 'created', 'link'];

const squash = (s) => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');

export function statusKey(word) {
  const w = squash(word);
  if (!w) return null;
  const s = STATUSES.find((x) => x.key === w || x.label.toLowerCase() === w || x.words.includes(w));
  return s ? s.key : null;
}
export function lengthKey(word) {
  const w = squash(word);
  const l = LENGTHS.find((x) => x.key === w || x.label.toLowerCase() === w);
  return l ? l.key : null;
}
export const statusLabel = (key) => (STATUSES.find((s) => s.key === key) || { label: key }).label;
export const lengthLabel = (key) => (LENGTHS.find((l) => l.key === key) || { label: key }).label;

// ---- ids and dates ----

export const ID_PATTERN = /^M-\d{3,}$/;

// `M-3`, `m3`, `M 3`, `M-003` all mean `M-003`. Returns null when the text is not an id.
export function normalizeId(text) {
  const m = /^\s*m\s*[-_\s]?\s*(\d+)\s*$/i.exec(String(text == null ? '' : text));
  if (!m) return null;
  return 'M-' + String(parseInt(m[1], 10)).padStart(3, '0');
}
export const idNumber = (id) => parseInt(String(id).slice(2), 10);
export const compareIds = (a, b) => idNumber(a) - idNumber(b);

export function isDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s == null ? '' : s));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

export function localDate(date = new Date()) {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

// ---- line endings ----

// The line ending of the first line; LF when the text has no line break.
export function detectEol(text) {
  const i = String(text).indexOf('\n');
  return i > 0 && text[i - 1] === '\r' ? '\r\n' : '\n';
}
export const toEol = (text, eol) => String(text).replace(/\r\n|\r|\n/g, eol);

function readLine(text, pos) {
  const i = text.indexOf('\n', pos);
  if (i < 0) return { text: text.slice(pos), end: '', next: text.length };
  const cr = i > pos && text[i - 1] === '\r';
  return { text: text.slice(pos, cr ? i - 1 : i), end: cr ? '\r\n' : '\n', next: i + 1 };
}

// ---- header documents (mission.md and mail files) ----

const HEADER_LINE = /^([A-Za-z][A-Za-z0-9_-]*)[ \t]*:[ \t]?(.*)$/;

// doc = { bom, eol, hasHeader, closed, open, lines: [{key, keyRaw, value, raw, end}], close, notes }
// A line with `raw` set is written back exactly; a line whose raw is null is written as `key: value`.
export function parseDoc(input) {
  let text = String(input == null ? '' : input);
  let bom = '';
  if (text.startsWith('﻿')) { bom = '﻿'; text = text.slice(1); }
  const doc = { bom, eol: detectEol(text), hasHeader: false, closed: false, open: '', lines: [], close: '', notes: '' };
  const first = readLine(text, 0);
  if (first.text.trimEnd() !== '---') { doc.notes = text; return doc; }
  doc.hasHeader = true;
  doc.open = first.text + first.end;
  let pos = first.next;
  while (pos < text.length) {
    const ln = readLine(text, pos);
    pos = ln.next;
    if (ln.text.trimEnd() === '---') {
      doc.closed = true;
      doc.close = ln.text + ln.end;
      doc.notes = text.slice(pos);
      return doc;
    }
    const m = HEADER_LINE.exec(ln.text);
    if (m) doc.lines.push({ key: m[1].toLowerCase(), keyRaw: m[1], value: m[2].trim(), raw: ln.text, end: ln.end });
    else doc.lines.push({ key: null, keyRaw: null, value: null, raw: ln.text, end: ln.end });
  }
  return doc;
}

export function serializeDoc(doc) {
  if (!doc.hasHeader) return doc.bom + doc.notes;
  let out = doc.bom + doc.open;
  for (const l of doc.lines) out += (l.raw != null ? l.raw : l.keyRaw + ':' + (l.value ? ' ' + l.value : '')) + l.end;
  return out + doc.close + doc.notes;
}

function ensureHeader(doc) {
  if (doc.hasHeader) return;
  doc.hasHeader = true;
  doc.closed = true;
  doc.open = '---' + doc.eol;
  doc.close = '---' + doc.eol;
}

export function getValue(doc, key) {
  const l = doc.lines.find((x) => x.key === key);
  return l ? l.value : '';
}
export const getValues = (doc, key) => doc.lines.filter((x) => x.key === key).map((x) => x.value);

function insertLine(doc, key, value) {
  ensureHeader(doc);
  const known = doc.known || KNOWN_KEYS;
  const rank = known.indexOf(key);
  let at = doc.lines.length;
  const lastSame = doc.lines.map((l) => l.key).lastIndexOf(key);
  if (lastSame >= 0) at = lastSame + 1;
  else if (rank >= 0) {
    let lastBefore = -1, firstAfter = -1;
    doc.lines.forEach((l, i) => {
      const r = known.indexOf(l.key);
      if (r < 0) return;
      if (r <= rank) lastBefore = i;
      else if (firstAfter < 0) firstAfter = i;
    });
    if (lastBefore >= 0) at = lastBefore + 1;
    else if (firstAfter >= 0) at = firstAfter;
  }
  // A line without an ending can only be the last one of an unclosed header; give it one.
  if (at > 0 && doc.lines[at - 1].end === '') doc.lines[at - 1].end = doc.eol;
  doc.lines.splice(at, 0, { key, keyRaw: key, value, raw: null, end: doc.eol });
}

// Set the first line with this key, or add one in the usual place. Returns true when something changed.
export function setValue(doc, key, value) {
  const i = doc.lines.findIndex((x) => x.key === key);
  if (i >= 0) {
    if (doc.lines[i].value === value) return false;
    doc.lines[i] = { ...doc.lines[i], value, raw: null };
    return true;
  }
  if (value === '') return false;
  insertLine(doc, key, value);
  return true;
}
export const addValue = (doc, key, value) => insertLine(doc, key, value);

// Replace the value of the n-th (0-based) line with this key.
export function setNthValue(doc, key, n, value) {
  let seen = -1;
  const i = doc.lines.findIndex((x) => x.key === key && ++seen === n);
  if (i < 0) return false;
  doc.lines[i] = { ...doc.lines[i], value, raw: null };
  return true;
}

// Remove the n-th (0-based) line with this key.
export function removeValue(doc, key, n) {
  let seen = -1;
  const i = doc.lines.findIndex((x) => x.key === key && ++seen === n);
  if (i < 0) return false;
  doc.lines.splice(i, 1);
  return true;
}

export function setNotes(doc, text) {
  if (doc.notes === text) return false;
  ensureHeader(doc);
  if (text && !doc.close.endsWith('\n')) doc.close += doc.eol;
  doc.notes = text;
  return true;
}

// Append text on a new line, in the file's line ending.
export function appendNote(doc, text) {
  const eol = doc.eol;
  let notes = doc.notes;
  if (notes && !notes.endsWith('\n')) notes += eol;
  return setNotes(doc, notes + toEol(text, eol) + eol);
}

// ---- field values ----

export const parsePeople = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
export const formatPeople = (people) => people.join(', ');

// Split at commas that are not inside parentheses, trimmed, empty pieces dropped.
export function splitOutsideParens(v) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of String(v || '')) {
    if (ch === '(') depth++;
    else if (ch === ')' && depth > 0) depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

// Returns { periods: [{from, to, people}], bad: [pieces that could not be read] }. An open range has to ''.
// `people` is null when the piece has no parentheses (unknown), [] for `()` (nobody), else the names.
export function parsePeriods(v) {
  const periods = [], bad = [];
  for (const piece of splitOutsideParens(v)) {
    const m = /^(\d{4}-\d{2}-\d{2})\s*\.\.\s*(\d{4}-\d{2}-\d{2})?\s*(?:\(([^()]*)\))?$/.exec(piece);
    if (m && isDate(m[1]) && (!m[2] || isDate(m[2]))) {
      periods.push({ from: m[1], to: m[2] || '', people: m[3] === undefined ? null : parsePeople(m[3]) });
    } else bad.push(piece);
  }
  return { periods, bad };
}
export const formatPeriod = (p) => p.from + '..' + (p.to || '') + (p.people ? ' (' + formatPeople(p.people) + ')' : '');
export const formatPeriods = (periods) => periods.map(formatPeriod).join(', ');

// The blocked ranges: the same format without names. A piece with names is bad.
export function parseBlocked(v) {
  const { periods, bad } = parsePeriods(v);
  const ranges = [];
  for (const p of periods) {
    if (p.people === null) ranges.push({ from: p.from, to: p.to });
    else bad.push(formatPeriod(p));
  }
  return { periods: ranges, bad };
}
export const formatBlocked = (ranges) => ranges.map((r) => r.from + '..' + (r.to || '')).join(', ');

export function parseLink(v) {
  const s = String(v || '');
  const i = s.indexOf('|');
  if (i < 0) return { name: '', target: s.trim() };
  return { name: s.slice(0, i).trim(), target: s.slice(i + 1).trim() };
}
export function formatLink({ name, target }) {
  if (name) return name + ' | ' + target;
  return target.includes('|') ? '| ' + target : target;
}

// ---- missions ----

export function missionStatus(doc) { return statusKey(getValue(doc, 'status')) || 'start'; }
export function missionLength(doc) { return lengthKey(getValue(doc, 'length')) || 'short'; }

// The public shape of one mission, without its mails.
export function missionFromDoc(id, doc) {
  return {
    id,
    title: getValue(doc, 'title'),
    status: missionStatus(doc),
    length: missionLength(doc),
    people: parsePeople(getValue(doc, 'people')),
    waiting: getValue(doc, 'waiting'),
    due: getValue(doc, 'due'),
    partners: getValue(doc, 'partners'),
    periods: parsePeriods(getValue(doc, 'periods')).periods,
    blocked: parseBlocked(getValue(doc, 'blocked')).periods,
    links: getValues(doc, 'link').map(parseLink),
    created: getValue(doc, 'created'),
    notes: doc.notes,
  };
}

export function newMissionText(f) {
  const lines = [
    '---',
    'title: ' + f.title,
    'status: ' + f.status,
    'length: ' + f.length,
    'people:' + (f.people && f.people.length ? ' ' + formatPeople(f.people) : ''),
    'waiting:' + (f.waiting ? ' ' + f.waiting : ''),
    'due:' + (f.due ? ' ' + f.due : ''),
    'partners:' + (f.partners ? ' ' + f.partners : ''),
    'periods:' + (f.periods && f.periods.length ? ' ' + formatPeriods(f.periods) : ''),
    ...(f.blocked && f.blocked.length ? ['blocked: ' + formatBlocked(f.blocked)] : []),
    'created: ' + f.created,
    '---',
  ];
  return lines.join('\n') + '\n' + (f.notes || '');
}

// Problems in one mission file, as sentences without the file name.
export function missionProblems(doc) {
  const out = [];
  if (!doc.hasHeader) return ['it does not start with a --- header line.'];
  if (!doc.closed) out.push('its header has no closing --- line.');
  const seen = new Set();
  for (const l of doc.lines) {
    if (l.key == null) { if (l.raw.trim()) out.push(`the header line "${l.raw.trim()}" is not "key: value".`); continue; }
    if (l.key !== 'link' && KNOWN_KEYS.includes(l.key)) {
      if (seen.has(l.key)) out.push(`the key "${l.key}" appears more than once; only the first counts.`);
      seen.add(l.key);
    }
  }
  if (!getValue(doc, 'title')) out.push('it has no title.');
  const st = getValue(doc, 'status');
  if (st && !STATUS_KEYS.includes(st)) out.push(`status "${st}" is not one of ${STATUS_KEYS.join(', ')}.`);
  const len = getValue(doc, 'length');
  if (len && !LENGTH_KEYS.includes(len)) out.push(`length "${len}" is not one of ${LENGTH_KEYS.join(', ')}.`);
  for (const k of ['due', 'created']) {
    const v = getValue(doc, k);
    if (v && !isDate(v)) out.push(`${k} "${v}" is not a real date (YYYY-MM-DD).`);
  }
  const { periods, bad } = parsePeriods(getValue(doc, 'periods'));
  for (const b of bad) out.push(`the period "${b}" is not "YYYY-MM-DD..YYYY-MM-DD" with real dates.`);
  for (const p of periods) if (p.to && p.to < p.from) out.push(`the period ${formatPeriod(p)} ends before it starts.`);
  const open = periods.filter((p) => !p.to);
  if (open.length > 1) out.push('it has more than one open work period.');
  const status = missionStatus(doc);
  if (status === 'working' && !open.length) out.push('it is being worked on but has no open work period.');
  if (status !== 'working' && open.length) out.push('it has an open work period but is not being worked on.');
  const blocked = parseBlocked(getValue(doc, 'blocked'));
  for (const b of blocked.bad) out.push(`the blocked range "${b}" is not "YYYY-MM-DD..YYYY-MM-DD" with real dates and no names.`);
  for (const p of blocked.periods) if (p.to && p.to < p.from) out.push(`the blocked range ${p.from}..${p.to} ends before it starts.`);
  const openBlocked = blocked.periods.filter((p) => !p.to);
  if (openBlocked.length > 1) out.push('it has more than one open blocked range.');
  if (status === 'blocked' && !openBlocked.length) out.push('it is blocked but has no open blocked range.');
  if (status !== 'blocked' && openBlocked.length) out.push('it has an open blocked range but is not blocked.');
  getValues(doc, 'link').forEach((v, i) => { if (!parseLink(v).target) out.push(`link ${i + 1} has no target.`); });
  return out;
}

// ---- people ----

// Header keys of person.md, in the order new lines are placed.
export const PERSON_KEYS = ['name', 'away', 'next', 'goal', 'event', 'left', 'created'];
export const PERSON_KEYWORDS = ['away', 'next', 'goal', 'event', 'note', 'notes', 'left', 'rename', 'person'];
export const RESERVE = 'reserve';
// Sunday to Thursday (0 = Sunday). The one place that says which days are workdays.
export const WORK_DAYS = [0, 1, 2, 3, 4];
const REPEATED = ['away', 'next', 'goal', 'event'];
const BAD_NAME_CHARS = /[,()|:/+&]/;

export function parsePersonDoc(text) {
  const doc = parseDoc(text);
  doc.known = PERSON_KEYS;
  return doc;
}

const dayNumber = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;
export const addDays = (d, n) => new Date((dayNumber(d) + n) * 86400000).toISOString().slice(0, 10);
export const isWorkday = (d) => WORK_DAYS.includes(new Date(dayNumber(d) * 86400000).getUTCDay());
// Workdays from `from` to `to`, both included.
export function workdaysBetween(from, to) {
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWorkday(d)) n++;
  return n;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const shortDate = (d) => `${+d.slice(8, 10)} ${MONTHS[+d.slice(5, 7) - 1]}`;

// A sentence saying why a person's name is not allowed, or '' when it is. `reserve` itself is
// not allowed for a team member: it is kept for the shared outsider person.
export function nameProblem(name) {
  const n = String(name == null ? '' : name).trim();
  if (!n) return 'A person needs a name.';
  if (/[\r\n]/.test(n)) return 'A name must fit on one line.';
  const bad = n.match(BAD_NAME_CHARS);
  if (bad) return `"${n}" cannot be a name: it contains "${bad[0]}".`;
  const words = n.toLowerCase().split(/\s+/);
  if (words.includes('and')) return `"${n}" cannot be a name: it contains the word "and".`;
  const kw = words.find((w) => PERSON_KEYWORDS.includes(w));
  if (kw) return `"${n}" cannot be a name: "${kw}" is a word the change lines use.`;
  if (normalizeId(n)) return `"${n}" looks like a mission id, so it cannot be a name.`;
  if (n.toLowerCase() === RESERVE) return `"${RESERVE}" is kept for people from outside the team; write them as ${RESERVE}/Yossi on a mission.`;
  return '';
}

// reserve/<name>: { name } with the free text after the slash, or null when this is not one.
// `reserve` alone and `reserve/` give { name: '' }.
export function reserveName(text) {
  const m = /^\s*reserve\s*(?:\/(.*))?$/i.exec(String(text == null ? '' : text));
  if (!m) return null;
  return { name: (m[1] || '').trim() };
}

const sep = (s) => { const i = s.indexOf('|'); return i < 0 ? [s.trim(), null] : [s.slice(0, i).trim(), s.slice(i + 1).trim()]; };

// `2026-12-01..2026-12-03`, `2026-12-01..` (open) or `2026-12-01` (one day); null when unreadable.
function readRange(s, openEnd) {
  const m = /^(\d{4}-\d{2}-\d{2})(?:\s*(\.\.)\s*(\d{4}-\d{2}-\d{2})?)?$/.exec(s);
  if (!m || !isDate(m[1]) || (m[3] && !isDate(m[3]))) return null;
  if (!m[2]) return { from: m[1], to: m[1] };
  if (!m[3] && !openEnd) return null;
  return { from: m[1], to: m[3] || '' };
}
const writeRange = (r) => (r.to === r.from ? r.from : r.from + '..' + r.to);

export function parseAway(v) {
  const [range, reason] = sep(String(v || ''));
  const r = readRange(range, true);
  return r ? { ...r, reason: reason || '' } : null;
}
export const formatAway = (a) => writeRange(a) + (a.reason ? ' | ' + a.reason : '');

export function parseNext(v) {
  const [idText, from] = sep(String(v || ''));
  const id = normalizeId(idText);
  if (!id || (from != null && from !== '' && !isDate(from))) return null;
  return { id, from: from || '' };
}
export const formatNext = (n) => n.id + (n.from ? ' | ' + n.from : '');

export function parseGoal(v) {
  const [text, by] = sep(String(v || ''));
  if (!text || (by != null && by !== '' && !isDate(by))) return null;
  return { text, by: by || '' };
}
export const formatGoal = (g) => g.text + (g.by ? ' | ' + g.by : '');

export function parseEvent(v) {
  const [range, text] = sep(String(v || ''));
  const r = readRange(range, false);
  return r && text ? { ...r, text } : null;
}
export const formatEvent = (e) => writeRange(e) + ' | ' + e.text;

const PERSON_PARSERS = { away: parseAway, next: parseNext, goal: parseGoal, event: parseEvent };

// The public shape of one person. Lines that cannot be read are left out (personProblems reports them).
export function personFromDoc(folder, doc) {
  // Each entry carries `idx`, its place among the raw lines of its key: the number the change engine counts by,
  // so an unreadable line in front never shifts it.
  const list = (key) => getValues(doc, key).map((v, idx) => { const x = PERSON_PARSERS[key](v); return x ? { ...x, idx } : null; }).filter(Boolean);
  return {
    name: getValue(doc, 'name'),
    folder,
    away: list('away'),
    next: list('next'),
    goals: list('goal'),
    events: list('event'),
    left: getValue(doc, 'left'),
    created: getValue(doc, 'created'),
    notes: doc.notes,
  };
}

export function newPersonText({ name, created, notes }) {
  return ['---', 'name: ' + name, 'created: ' + created, '---'].join('\n') + '\n' + (notes || '');
}

// Problems in one person file, as sentences without the file name.
export function personProblems(doc) {
  const out = [];
  if (!doc.hasHeader) return ['it does not start with a --- header line.'];
  if (!doc.closed) out.push('its header has no closing --- line.');
  const seen = new Set();
  for (const l of doc.lines) {
    if (l.key == null) { if (l.raw.trim()) out.push(`the header line "${l.raw.trim()}" is not "key: value".`); continue; }
    if (!REPEATED.includes(l.key) && PERSON_KEYS.includes(l.key)) {
      if (seen.has(l.key)) out.push(`the key "${l.key}" appears more than once; only the first counts.`);
      seen.add(l.key);
    }
  }
  const name = getValue(doc, 'name');
  const isReserve = name.toLowerCase() === RESERVE;
  if (!name) out.push('it has no name.');
  else if (!isReserve) { const p = nameProblem(name); if (p) out.push(p); }
  const left = getValue(doc, 'left');
  if (left && !isDate(left)) out.push(`left "${left}" is not a real date (YYYY-MM-DD).`);
  const created = getValue(doc, 'created');
  if (created && !isDate(created)) out.push(`created "${created}" is not a real date (YYYY-MM-DD).`);
  const sayings = { away: 'an absence "YYYY-MM-DD..YYYY-MM-DD | reason"', next: 'a plan "M-012 | YYYY-MM-DD"', goal: 'a goal "text | YYYY-MM-DD"', event: 'an event "YYYY-MM-DD..YYYY-MM-DD | text"' };
  for (const key of REPEATED) {
    for (const v of getValues(doc, key)) {
      const item = PERSON_PARSERS[key](v);
      if (!item) out.push(`the ${key} line "${v}" is not ${sayings[key]} with real dates.`);
      else if (key === 'away' && item.to && item.to < item.from) out.push(`the absence ${writeRange(item)} ends before it starts.`);
      else if (key === 'event' && item.to < item.from) out.push(`the event ${writeRange(item)} ends before it starts.`);
      if (isReserve && item) out.push(`the reserve person cannot have ${key} lines.`);
    }
  }
  if (isReserve && left) out.push('the reserve person cannot have a left date.');
  return out;
}

// ---- mail files ----

export function parseMail(name, text) {
  const doc = parseDoc(text);
  return { name, subject: getValue(doc, 'subject'), from: getValue(doc, 'from'), date: getValue(doc, 'date'), file: getValue(doc, 'file'), body: doc.notes };
}

export function serializeMail({ subject, from, date, file, body }) {
  const lines = ['---', 'subject: ' + subject, 'from:' + (from ? ' ' + from : ''), 'date: ' + date];
  if (file) lines.push('file: ' + file);
  lines.push('---');
  return lines.join('\n') + '\n' + (body || '');
}

export function slug(text) {
  const s = String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return s || 'mail';
}

// ---- order.txt ----

// One id per line; anything after the id on a line is ignored. Lines without an id give null.
export function parseOrder(text) {
  return String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((line) => {
    const m = /^m\s*[-_\s]?\s*(\d+)\b/i.exec(line);
    return m ? normalizeId('M-' + m[1]) : null;
  });
}

export function serializeOrder(ids, eol = '\n') {
  return ids.length ? ids.join(eol) + eol : '';
}

// Open missions only, in file order, then the open missions the file does not mention, by id.
// statusOf: Map id -> status of every mission that exists.
export function cleanOrder(rawIds, statusOf) {
  const seen = new Set(), out = [];
  for (const id of rawIds) {
    if (!id || seen.has(id) || !statusOf.has(id) || statusOf.get(id) === 'done') continue;
    seen.add(id);
    out.push(id);
  }
  for (const id of [...statusOf.keys()].sort(compareIds)) {
    if (!seen.has(id) && statusOf.get(id) !== 'done') out.push(id);
  }
  return out;
}
