// Plain data for the two timelines and a mission's cycle row, for drawLanes and drawMissionRows in lanes.js.
// Pure: it reads a state and a date and returns lanes or rows; the board does the drawing and the clicks.
import * as H from '/lib/history.mjs';
import { reserveName, shortDate, addDays } from '/lib/format.mjs';
import { missionColor } from './lanes.js';

export const DAYS_BACK = 365, DAYS_AHEAD = 56;
export const range = (t) => ({ from: addDays(t, -DAYS_BACK), to: addDays(t, DAYS_AHEAD) });

const plain = (n) => { const r = reserveName(n); return r ? (r.name ? r.name + ' (reserve)' : 'reserve') : n; };
const span = (from, to) => (to ? H.rangeText(from, to) : shortDate(from) + ' on');
const days = (n) => n + ' day' + (n === 1 ? '' : 's');
const label = (h) => (h.reserve ? 'reserve' : h.name);

// The lanes of the team timeline: me first, then by name, then the reserve; leavers only when they worked in range.
export function teamLanes(S, t) {
  const { from } = range(t);
  const lanes = [];
  for (const h of H.team(S, t)) {
    const worked = h.stretches.some((s) => s.end >= from);
    if (!h.current && !worked) continue;
    const items = [];
    const nameOf = (s) => (h.reserve ? 'reserve' + (s.who ? ' ' + s.who : '') : h.name);
    for (const s of h.stretches) {
      const text = s.id + (h.reserve && s.who ? ' · ' + s.who : '');
      const work = {
        kind: 'work', from: s.from, to: s.end, color: missionColor(s.id), text, spill: h.reserve,
        title: s.id + ' ' + s.title + ': ' + span(s.from, s.to) + (s.open ? ' (still going)' : '') + ' · ' + nameOf(s) +
          ' · with ' + (s.coworkers.length ? s.coworkers.map(plain).join(', ') : 'nobody') + (s.awayDays ? ' · ' + days(s.awayDays) + ' away' : ''),
        attrs: { 'data-open': s.id },
        drag: { c: 'period', id: s.id, i: s.idx, from: s.from, to: s.to, end: s.end, edges: s.open ? 's' : 'se', people: s.people, src: h.reserve ? '' : h.name },
      };
      items.push(work);
      for (const a of s.away) items.push({ kind: 'cover', from: a.from, to: a.to, of: work });
    }
    const chips = [];
    if (!h.reserve) {
      h.away.forEach((a) => items.push({ kind: 'away', flat: true, from: a.from, to: a.to, title: h.name + ': ' + (a.reason || 'away') + ' ' + span(a.from, a.to), drag: { c: 'away', name: h.name, i: a.idx, from: a.from, to: a.to, end: a.to || t, edges: a.to ? 'se' : 's' } }));
      if (h.left) items.push({ kind: 'away', flat: true, from: addDays(h.left, 1), to: '', title: h.name + ' left on ' + shortDate(h.left) });
      for (const ev of h.events) items.push({ kind: 'event', from: ev.from, to: ev.to || ev.from, after: ev.text, title: h.name + ': ' + ev.text + ' ' + span(ev.from, ev.to === ev.from ? '' : ev.to).replace(/ on$/, '') });
      for (const pl of h.plans) {
        if (!pl.bar) { chips.push({ text: '→ ' + pl.id, title: pl.text + ': ' + pl.id + ' ' + pl.title + ' (no date yet)', attrs: { 'data-open': pl.id } }); continue; }
        items.push({
          kind: 'plan', from: pl.bar.from, to: pl.bar.to, overdue: pl.overdue, color: missionColor(pl.id),
          text: pl.id + (pl.overdue ? ' overdue' : ' planned'), attrs: { 'data-open': pl.id },
          drag: { c: 'next', name: h.name, id: pl.id, i: pl.idx, from: pl.from, to: '', end: pl.bar.to, edges: '' },
          title: pl.text + ': ' + pl.id + ' ' + pl.title + ' (' + span(pl.bar.from, pl.bar.to) + ')' + (pl.overdue ? ', the date has passed and ' + h.name + ' is not on it' : ''),
        });
      }
    }
    lanes.push({
      label: label(h), attrs: { 'data-person': h.reserve ? 'reserve' : h.name }, dim: !h.current, chips, items,
      title: h.reserve ? 'People from outside the team' : h.name + ' · ' + h.state.text + (h.current ? '' : ' (not on the team any more)'),
    });
  }
  return lanes;
}

// What one mission draws, over any range: its stretches, idle and blocked gaps, and planned starts.
export function missionItems(S, id, t) {
  const h = H.missionHistory(S, id, t);
  const items = [];
  for (const s of h.stretches) {
    const names = s.unknown ? [] : s.workers.length ? s.workers : s.names;
    const text = s.unknown ? 'who?' : names.map((n) => { const r = reserveName(n); return r ? r.name || 'reserve' : n; }).join(', ');
    const away = !s.unknown && s.names.length > s.workers.length;
    items.push({
      kind: 'work', from: s.from, to: s.end, color: missionColor(id), unknown: s.unknown, n: s.thickness, text,
      drag: { c: 'period', id, i: s.idx, from: s.from, to: s.to, end: s.end, edges: s.open ? 's' : 'se', people: s.names },
      title: id + ' ' + h.title + ': ' + span(s.from, s.to) + (s.open ? ' (still going)' : '') + ' · ' +
        (s.unknown ? 'who worked is not recorded' : s.names.map(plain).join(', ') + (away ? ' (' + s.workers.length + ' of ' + s.names.length + ' worked, the rest were away)' : s.workers.length === 0 ? ' (all away)' : '')),
    });
  }
  for (const g of h.gaps) {
    items.push({
      kind: g.kind, from: g.from, to: g.end, text: g.kind + ' ' + g.days + 'd',
      drag: g.kind === 'blocked' ? { c: 'blocked', id, i: g.idx, from: g.from, to: g.to, end: g.end, edges: g.open ? 's' : 'se' } : undefined,
      title: id + ' ' + h.title + ': ' + (g.kind === 'blocked' ? 'blocked' : 'nobody on it') + ' ' + span(g.from, g.open ? '' : g.end) + ' · ' + days(g.days) + (g.open ? ' and counting' : ''),
    });
  }
  for (const p of h.plans) {
    if (!p.bar) continue;
    items.push({ kind: 'plan', from: p.bar.from, to: p.bar.to, overdue: p.overdue, color: missionColor(id), text: 'plan: ' + p.person, title: p.text + (p.overdue ? ' (the date has passed)' : ''), drag: { c: 'next', name: p.person, id, i: p.idx, from: p.from, to: '', end: p.bar.to, edges: '' } });
  }
  return { h, items };
}

const sLabel = (S, k) => (({ start: 'Can start', working: 'Being worked on', partial: 'Partly done', blocked: 'Blocked on someone', done: 'Done' })[k] || k);
const lastDay = (h) => h.stretches.reduce((m, s) => (s.end > m ? s.end : m), '');

// The rows of the mission timeline: open missions in importance order, then done ones by their last day of work.
export function missionRows(S, t, labelWidth = 240) {
  const { from } = range(t);
  const open = S.order.filter((id) => S.missions.some((m) => m.id === id));
  const done = S.missions.filter((m) => m.status === 'done')
    .map((m) => ({ id: m.id, last: lastDay(H.missionHistory(S, m.id, t)) }))
    .filter((x) => x.last >= from)
    .sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : a.id < b.id ? -1 : 1))
    .map((x) => x.id);
  const chars = Math.floor((labelWidth - 8) / 5.8);
  return [...open, ...done].map((id) => {
    const { h, items } = missionItems(S, id, t);
    const m = S.missions.find((x) => x.id === id);
    const title = (id + ' ' + h.title).length > chars ? h.title.slice(0, Math.max(1, chars - id.length - 2)).trimEnd() + '…' : h.title;
    const sub = sLabel(S, h.status) + (h.stretches.length ? '' : ' · no work yet') + (m.due && h.status !== 'done' ? ' · due ' + shortDate(m.due) : '');
    return { id, label: title, sub, title: id + ' ' + h.title, attrs: { 'data-open': id }, items };
  });
}

// The mission's own row over its whole life: from its first day to today (or its last day when done).
export function cycleRow(S, id, t) {
  const { h, items } = missionItems(S, id, t);
  const m = S.missions.find((x) => x.id === id);
  const starts = [m.created, ...h.stretches.map((s) => s.from), ...h.gaps.map((g) => g.from)].filter(Boolean).sort();
  const from = starts.length ? starts[0] : t;
  let to = h.status === 'done' ? (lastDay(h) || from) : t;
  for (const p of h.plans) if (p.bar && p.bar.to > to) to = p.bar.to;
  const min = addDays(from, 27);
  if (to < min) to = min;
  return { from, to, rows: [{ label: '', items }], empty: !h.stretches.length && !h.gaps.length && !items.length };
}
