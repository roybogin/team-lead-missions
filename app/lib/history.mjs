// What the files say about people over time: stretches of work, absences, gaps, notes and warnings.
// Pure: it reads a `readState` result and a date, touches no file, and imports only format.mjs
// (which has no imports of its own), so the command line and the board load the same code.
// See docs/DESIGN.md, "Library" and "What the board shows".
import { addDays, isWorkday, workdaysBetween, shortDate, reserveName, RESERVE } from './format.mjs';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKS = { short: 2, medium: 4, long: 8 }; // how long a planned start is drawn
const RECENT_DAYS = 365;
const FAR = '9999-12-31';

const day = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;
export const daysBetween = (a, b) => day(b) - day(a);
export const weekday = (d) => WEEKDAYS[new Date(day(d) * 86400000).getUTCDay()];
const monthLabel = (d) => `${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const byFrom = (a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0);

// "28–31 Dec", "30 Dec–2 Jan", "28 Dec".
export function rangeText(from, to) {
  if (!to || to === from) return shortDate(from);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${+from.slice(8, 10)}–${shortDate(to)}`;
  return `${shortDate(from)}–${shortDate(to)}`;
}

export const findPerson = (state, name) => (state.people || []).find((p) => same(p.name, name)) || null;
const isReserve = (p) => !!p && same(p.name, RESERVE);

// ---- days ----

export const awayOn = (p, d) => !!p && p.away.some((a) => a.from <= d && (!a.to || d <= a.to));
// After the last day on the team a person counts like someone away (their name may still sit in open periods).
export const goneOn = (p, d) => !!p && !!p.left && d > p.left;
export const absentOn = (p, d) => !!p && !isReserve(p) && (awayOn(p, d) || goneOn(p, d));

// Absent workdays of a person from..to, as a list of days.
function absentWorkdays(p, from, to) {
  const out = [];
  if (!p || isReserve(p) || to < from) return out;
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWorkday(d) && absentOn(p, d)) out.push(d);
  return out;
}

// Whole absences (and the days after `left`) clipped to from..to, keeping those that cover a workday.
function absenceRanges(p, from, to) {
  if (!p || isReserve(p) || to < from) return [];
  const ranges = p.away.map((a) => ({ from: a.from, to: a.to || FAR, reason: a.reason }));
  if (p.left) ranges.push({ from: addDays(p.left, 1), to: FAR, reason: 'left' });
  return ranges
    .map((r) => ({ from: r.from < from ? from : r.from, to: r.to > to ? to : r.to, reason: r.reason }))
    .filter((r) => r.from <= r.to && workdaysBetween(r.from, r.to) > 0)
    .sort(byFrom);
}

// ---- absence notes ----

// First workday on which the person is back, or null when the absence has no end.
export function returnDate(p, from) {
  let d = from;
  for (let i = 0; i < 800; i++) {
    const cover = p.away.filter((a) => a.from <= d && (!a.to || d <= a.to));
    if (cover.some((a) => !a.to)) return null;
    if (cover.length) { d = addDays(cover.reduce((m, a) => (a.to > m ? a.to : m), ''), 1); continue; }
    if (isWorkday(d)) return d;
    d = addDays(d, 1);
  }
  return null;
}

// "Sun" when within a week, else "4 Jan".
const whenText = (today, d) => (daysBetween(today, d) <= 7 ? weekday(d) : shortDate(d));

// { kind: 'away' | 'soon' | '', text, from, to, reason, back } for one person on a date.
// away today: "away, back Sun" / "away, back 4 Jan" / "away, back unknown"
// starts within 7 days: "away from Tue". Reserve people and people who left are never "away".
export function absenceNote(p, today) {
  const none = { kind: '', text: '', from: '', to: '', reason: '', back: null };
  if (!p || isReserve(p) || goneOn(p, today)) return none;
  const now = p.away.filter((a) => a.from <= today && (!a.to || today <= a.to));
  if (now.length) {
    const a = now.slice().sort(byFrom)[0];
    const back = returnDate(p, today);
    return { kind: 'away', text: 'away, back ' + (back ? whenText(today, back) : 'unknown'), from: a.from, to: a.to, reason: a.reason, back };
  }
  const soon = p.away.filter((a) => a.from > today && a.from <= addDays(today, 7)).sort(byFrom)[0];
  if (soon) return { kind: 'soon', text: 'away from ' + weekday(soon.from), from: soon.from, to: soon.to, reason: soon.reason, back: soon.to ? returnDate(p, soon.from) : null };
  return none;
}

// An absence without an end that began more than 5 workdays ago: probably forgotten.
export function staleAbsences(p, today) {
  return (p.away || []).filter((a) => !a.to && a.from < today && workdaysBetween(a.from, today) > 5);
}

// ---- stretches ----

const openMissions = (state) => state.missions.filter((m) => m.status !== 'done');

// One stretch of work: a period of one mission seen from one person.
function stretchFor(m, p, person, names, today, who, idx) {
  const end = !p.to || p.to > today ? today : p.to;
  const absent = person ? absentWorkdays(person, p.from, end) : [];
  const span = end >= p.from ? workdaysBetween(p.from, end) : 0;
  return {
    id: m.id, title: m.title, status: m.status, idx, people: p.people,
    from: p.from, to: p.to, open: !p.to, end,
    who: who || '',
    coworkers: names,
    away: person ? absenceRanges(person, p.from, end) : [],
    awayDays: absent.length,
    workdays: span - absent.length,
  };
}

// Greedy lanes: stretches that overlap in time go to different lanes. Adds `lane`, returns the lane count.
export function assignLanes(items) {
  const ends = [];
  for (const it of items.slice().sort(byFrom)) {
    const to = it.to || FAR;
    let i = ends.findIndex((e) => e < it.from);
    if (i < 0) i = ends.length;
    ends[i] = to;
    it.lane = i;
  }
  return ends.length;
}

// Every stretch of one person (or of the outsiders, for `reserve`), oldest first.
export function stretches(state, name, today) {
  const person = findPerson(state, name);
  const outsider = same(name, RESERVE);
  const out = [];
  for (const m of state.missions) {
    for (const [pi, p] of m.periods.entries()) {
      if (!p.people) continue;
      const names = p.people;
      if (outsider) {
        for (const n of names) {
          const r = reserveName(n);
          if (r) out.push(stretchFor(m, p, null, names.filter((x) => x !== n), today, r.name, pi));
        }
      } else if (names.some((n) => same(n, name))) {
        out.push(stretchFor(m, p, person, names.filter((n) => !same(n, name)), today, '', pi));
      }
    }
  }
  return out.sort(byFrom);
}

// ---- plans ----

// How long a planned start is drawn: 2, 4 or 8 weeks by the mission's length, shorter when its due date comes first.
export function planBar(m, from) {
  if (!from) return null;
  const weeks = WEEKS[m.length] || WEEKS.short;
  let to = addDays(from, weeks * 7 - 1);
  if (m.due && m.due >= from && m.due < to) to = m.due;
  return { from, to, weeks };
}

const planText = (name, from) => `Planned for ${name}` + (from ? ` (from ${shortDate(from)})` : '');

// The `next:` plans of one person, for missions that are still open.
export function plansOf(state, p, today) {
  const out = [];
  for (const [idx, n] of (p.next || []).entries()) {
    const m = state.missions.find((x) => x.id === n.id);
    if (!m || m.status === 'done') continue;
    out.push({
      person: p.name, id: m.id, title: m.title, from: n.from, idx,
      overdue: !!n.from && n.from < today,
      bar: planBar(m, n.from),
      text: planText(p.name, n.from),
    });
  }
  return out;
}

// The plans that name one mission.
export function plansFor(state, id, today) {
  const m = state.missions.find((x) => x.id === id);
  if (!m || m.status === 'done') return [];
  return (state.people || []).flatMap((p) => plansOf(state, p, today).filter((x) => x.id === id));
}

// ---- leavers ----

// "Dana leaves on 31 Jan and is still on M-003" for everyone who left or leaves and is still on an open mission.
export function leaverNotes(state, today) {
  const out = [];
  for (const p of state.people || []) {
    if (!p.left) continue;
    for (const m of openMissions(state)) {
      if (!m.people.some((n) => same(n, p.name))) continue;
      out.push({ name: p.name, id: m.id, left: p.left, text: `${p.name} ${p.left < today ? 'left on' : 'leaves on'} ${shortDate(p.left)} and is still on ${m.id}` });
    }
  }
  return out;
}

// ---- everyone away ----

// For each open mission that is working, or due within the window: runs of workdays on which all of
// its people are away. Applies to two or more people, none of them reserve, all in the team.
// Days after `left` do not count (the leaver note says it). Returns [{ id, title, from, to, people, text }].
export function everyoneAway(state, today, days = 14) {
  const last = addDays(today, days);
  const out = [];
  for (const m of openMissions(state)) {
    const inWindow = m.due && m.due >= today && m.due <= last;
    if (m.status !== 'working' && !inWindow) continue;
    if (m.people.length < 2 || m.people.some((n) => reserveName(n))) continue;
    const team = m.people.map((n) => findPerson(state, n));
    if (team.some((p) => !p)) continue;
    let run = null;
    const close = () => { if (run) out.push({ id: m.id, title: m.title, ...run, people: m.people.slice(), text: 'Everyone on it is away ' + rangeText(run.from, run.to) }); run = null; };
    for (let d = today; d <= last; d = addDays(d, 1)) {
      if (!isWorkday(d)) continue;
      if (team.every((p) => awayOn(p, d) && !goneOn(p, d))) run = run ? { from: run.from, to: d } : { from: d, to: d };
      else close();
    }
    close();
  }
  return out;
}

// ---- one mission ----

// Notes the board and `show` print for one mission. Done missions have none.
export function missionNotes(state, id, today) {
  const m = state.missions.find((x) => x.id === id);
  const none = { away: [], leavers: [], plans: [], everyoneAway: [], lines: [] };
  if (!m || m.status === 'done') return none;
  const away = [];
  for (const n of m.people) {
    const p = findPerson(state, n);
    const note = absenceNote(p, today);
    if (note.kind) away.push({ name: p.name, ...note, sentence: `${p.name} ${note.text}` });
  }
  const leavers = leaverNotes(state, today).filter((x) => x.id === id);
  const plans = plansFor(state, id, today);
  const everyone = everyoneAway(state, today).filter((x) => x.id === id);
  return {
    away, leavers, plans, everyoneAway: everyone,
    lines: [...away.map((x) => x.sentence), ...everyone.map((x) => x.text), ...leavers.map((x) => x.text), ...plans.map((x) => x.text)],
  };
}

// The cycle of one mission over its whole life: stretches with who actually worked, and the gaps between.
// Gaps: kind 'blocked' (a `blocked:` range) or 'idle' (neither worked nor blocked, containing a workday;
// a mission that is open and has stopped is idle up to today). `days` counts calendar days.
export function missionHistory(state, id, today) {
  const m = state.missions.find((x) => x.id === id);
  if (!m) return null;
  const segs = m.periods.map((p, idx) => {
    const end = !p.to || p.to > today ? today : p.to;
    const named = p.people !== null;
    const worked = {};
    for (const n of p.people || []) {
      const person = findPerson(state, n);
      const count = (end >= p.from ? workdaysBetween(p.from, end) : 0) - absentWorkdays(person, p.from, end).length;
      worked[n] = count;
    }
    const workers = Object.keys(worked).filter((n) => worked[n] > 0);
    return { idx, from: p.from, to: p.to, open: !p.to, end, unknown: !named, names: p.people, workers, thickness: named ? workers.length : null, workdays: worked };
  });
  const blocked = m.blocked.map((r, idx) => ({ idx, kind: 'blocked', from: r.from, to: r.to, end: !r.to || r.to > today ? today : r.to, open: !r.to }));
  const covered = [...segs.map((s) => ({ from: s.from, to: s.end })), ...blocked.map((b) => ({ from: b.from, to: b.end }))]
    .filter((r) => r.to >= r.from).sort(byFrom);
  const idle = [];
  let reach = null;
  for (const r of covered) {
    if (reach !== null && r.from > addDays(reach, 1)) {
      const g = { from: addDays(reach, 1), to: addDays(r.from, -1) };
      if (workdaysBetween(g.from, g.to) > 0) idle.push(g);
    }
    if (reach === null || r.to > reach) reach = r.to;
  }
  if (reach !== null && m.status !== 'done' && reach < today && workdaysBetween(addDays(reach, 1), today) > 0) idle.push({ from: addDays(reach, 1), to: today, ongoing: true });
  const gaps = [
    ...blocked,
    ...idle.map((g) => ({ kind: 'idle', from: g.from, to: g.to, end: g.to, open: !!g.ongoing })),
  ].map((g) => ({ ...g, days: daysBetween(g.from, g.end) + 1 })).sort(byFrom);
  const lanes = assignLanes(segs);
  return {
    id: m.id, title: m.title, status: m.status, length: m.length, due: m.due,
    stretches: segs, gaps, lanes,
    plans: plansFor(state, id, today),
    notes: missionNotes(state, id, today),
  };
}

// ---- one person ----

// Today's state of one person: { kind: 'left' | 'away' | 'soon' | 'here', text, missions: [ids on now], note }.
export function stateOn(state, p, today) {
  const missions = openMissions(state).filter((m) => m.people.some((n) => (isReserve(p) ? reserveName(n) : same(n, p.name)))).map((m) => m.id);
  if (isReserve(p)) return { kind: 'here', text: 'outside people', missions, note: absenceNote(null, today) };
  if (goneOn(p, today)) return { kind: 'left', text: 'left ' + shortDate(p.left), missions, note: absenceNote(null, today) };
  const note = absenceNote(p, today);
  if (note.kind) return { kind: note.kind, text: note.text, missions, note };
  if (p.left) return { kind: 'here', text: 'leaves ' + shortDate(p.left), missions, note };
  return { kind: 'here', text: 'here', missions, note };
}

// Everything about one person, for the person page, the team timeline row and `person`.
// `recent` is the last 12 months in detail, `full` every mission ever worked, newest first.
export function personHistory(state, name, today) {
  const p = findPerson(state, name);
  if (!p) return null;
  const all = stretches(state, p.name, today);
  const laneCount = assignLanes(all);
  const since = addDays(today, -RECENT_DAYS);
  const group = (list) => {
    const byMission = new Map();
    for (const s of list) {
      if (!byMission.has(s.id)) byMission.set(s.id, { id: s.id, title: s.title, status: s.status, stretches: [], workdays: 0 });
      const g = byMission.get(s.id);
      g.stretches.push(s);
      g.workdays += s.workdays;
    }
    return [...byMission.values()].map((g) => ({ ...g, last: g.stretches.reduce((x, s) => (s.end > x ? s.end : x), ''), first: g.stretches[0].from }))
      .sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : a.id < b.id ? -1 : 1));
  };
  const recent = group(all.filter((s) => s.end >= since));
  const full = group(all).map((g) => ({
    id: g.id, title: g.title, from: g.first, to: g.last,
    text: `${g.id} · ${g.title} · ` + (monthLabel(g.first) === monthLabel(g.last) ? monthLabel(g.first) : `${monthLabel(g.first)}–${monthLabel(g.last)}`),
  }));
  const warnings = [];
  for (const a of staleAbsences(p, today)) warnings.push(`${p.name} has been away since ${a.from} with no return date; set the end or remove the absence.`);
  for (const l of leaverNotes(state, today).filter((x) => same(x.name, p.name))) warnings.push(l.text);
  return {
    name: p.name, folder: p.folder, reserve: isReserve(p), left: p.left, current: !p.left || p.left >= today,
    state: stateOn(state, p, today),
    away: p.away, events: p.events, goals: p.goals, notes: p.notes,
    plans: plansOf(state, p, today),
    stretches: all, laneCount,
    recent, full, warnings,
    // reserve only: each outsider's name with the missions they worked on
    outsiders: isReserve(p) ? [...new Set(all.map((s) => s.who))].sort().map((who) => ({ name: who, missions: [...new Set(all.filter((s) => s.who === who).map((s) => s.id))] })) : [],
  };
}

// One row per person for the team timeline: me first, then by name, reserve last.
export function team(state, today) {
  const rank = (p) => (isReserve(p) ? 2 : same(p.name, 'me') ? 0 : 1);
  return (state.people || []).slice()
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .map((p) => personHistory(state, p.name, today));
}

// ---- who is away ----

// Everyone away today, absences starting within `days`, "everyone away" warnings and leaver notes.
export function awayReport(state, today, days = 14) {
  const last = addDays(today, days);
  const now = [], soon = [];
  for (const p of (state.people || []).slice().sort((a, b) => a.name.localeCompare(b.name))) {
    if (isReserve(p) || goneOn(p, today)) continue;
    const note = absenceNote(p, today);
    if (note.kind === 'away') now.push({ name: p.name, reason: note.reason, from: note.from, to: note.to, back: note.back, text: note.text });
    for (const a of p.away.slice().sort(byFrom)) {
      if (a.from > today && a.from <= last) soon.push({ name: p.name, from: a.from, to: a.to, reason: a.reason, back: a.to ? returnDate(p, a.from) : null });
    }
  }
  soon.sort((a, b) => byFrom(a, b) || (a.name < b.name ? -1 : 1));
  const leavers = leaverNotes(state, today).filter((x) => x.left <= last);
  return { today, days, now, soon, everyone: everyoneAway(state, today, days), leavers };
}
