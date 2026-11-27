// history.mjs: absence maths, "everyone away", workdays worked, leaver notes, gaps, plans, history lists.
// Pure: it runs on states built here, with the work week Sunday to Thursday (2026-11-27 is a Friday).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as H from '../lib/history.mjs';

const P = (name, o = {}) => ({ name, folder: name.toLowerCase(), away: [], next: [], goals: [], events: [], left: '', created: '', notes: '', ...o });
const M = (id, o = {}) => ({ id, title: 'Title ' + id, status: 'working', length: 'short', people: [], waiting: '', due: '', partners: '', periods: [], blocked: [], links: [], created: '', notes: '', ...o });
const away = (from, to, reason = 'vacation') => ({ from, to, reason });
const state = (people, missions) => ({ people, missions, order: missions.map((m) => m.id) });

test('stretches, blocked gaps and plans carry the index the board needs to change them', () => {
  const t = '2026-11-27';
  const m = M('M-001', { length: 'short', periods: [{ from: '2026-10-01', to: '2026-10-05', people: null }, { from: '2026-10-10', to: '2026-10-12', people: ['Dana'] }], blocked: [{ from: '2026-10-06', to: '2026-10-08' }] });
  const s = state([P('Dana', { next: [{ id: 'M-002', from: '', idx: 0 }, { id: 'M-001', from: '2026-12-06', idx: 3 }] })], [m, M('M-002', { status: 'start' })]);
  const mine = H.stretches(s, 'Dana', t);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].idx, 1);
  assert.deepEqual(mine[0].people, ['Dana']);
  const h = H.missionHistory(s, 'M-001', t);
  assert.deepEqual(h.stretches.map((x) => x.idx), [0, 1]);
  assert.deepEqual(h.gaps.filter((g) => g.kind === 'blocked').map((g) => g.idx), [0]);
  assert.deepEqual(h.plans.map((p) => p.idx), [3]);
});

test('absence notes: back on the first workday, weekday within a week, date after, unknown when open', () => {
  const fri = '2026-11-27';
  // Thu..Fri: Fri and Sat are not workdays, so the person is back on Sunday.
  assert.equal(H.absenceNote(P('Dana', { away: [away('2026-11-26', '2026-11-27')] }), fri).text, 'away, back Sun');
  // Ends on Saturday: still back on Sunday.
  assert.equal(H.absenceNote(P('Dana', { away: [away('2026-11-27', '2026-11-28')] }), fri).text, 'away, back Sun');
  // Ends on Thursday, away today (Thursday): back Sunday, skipping the weekend.
  assert.equal(H.absenceNote(P('Dana', { away: [away('2026-11-24', '2026-11-26')] }), '2026-11-26').text, 'away, back Sun');
  // Back more than a week away: a date.
  assert.equal(H.absenceNote(P('Dana', { away: [away('2026-11-27', '2026-12-20')] }), fri).text, 'away, back 21 Dec');
  // Open end.
  const open = H.absenceNote(P('Dana', { away: [away('2026-11-27', '', 'sick')] }), fri);
  assert.equal(open.text, 'away, back unknown');
  assert.equal(open.back, null);
  // Starting within 7 days.
  assert.equal(H.absenceNote(P('Dana', { away: [away('2026-12-01', '2026-12-03')] }), fri).text, 'away from Tue');
  // Starting later, over, or never: no note.
  assert.equal(H.absenceNote(P('Dana', { away: [away('2026-12-10', '2026-12-11')] }), fri).kind, '');
  assert.equal(H.absenceNote(P('Dana', { away: [away('2026-11-20', '2026-11-22')] }), fri).kind, '');
  assert.equal(H.absenceNote(P('Dana'), fri).kind, '');
});

test('back on: chained and overlapping absences are followed to the end', () => {
  const p = P('Dana', { away: [away('2026-11-23', '2026-11-26'), away('2026-11-29', '2026-12-01'), away('2026-11-30', '2026-12-02')] });
  // Thursday ends, Sunday starts a new absence: Sat and Fri are no workdays, but Sunday is away.
  assert.equal(H.returnDate(p, '2026-11-24'), '2026-12-03');
  assert.equal(H.returnDate(P('Dana', { away: [away('2026-11-27', '')] }), '2026-11-27'), null);
  assert.equal(H.absenceNote(p, '2026-11-24').text, 'away, back 3 Dec');
});

test('reserve people and people who left are never away', () => {
  assert.equal(H.absenceNote(P('reserve'), '2026-11-27').kind, '');
  const gone = P('Dana', { left: '2026-11-20', away: [away('2026-11-25', '2026-11-30')] });
  assert.equal(H.absenceNote(gone, '2026-11-27').kind, '');
  assert.equal(H.absentOn(gone, '2026-11-27'), true);
});

test('everyone away: two or more people, all away the same workday, none reserve', () => {
  const dana = P('Dana', { away: [away('2026-11-30', '2026-12-02')] });
  const noa = P('Noa', { away: [away('2026-12-01', '2026-12-03')] });
  const amir = P('Amir');
  const m = M('M-001', { people: ['Dana', 'Noa'] });
  const w = H.everyoneAway(state([dana, noa, amir], [m]), '2026-11-27');
  assert.equal(w.length, 1);
  assert.deepEqual([w[0].from, w[0].to], ['2026-12-01', '2026-12-02']);
  assert.equal(w[0].text, 'Everyone on it is away 1–2 Dec');
  // One person left working: no warning.
  assert.deepEqual(H.everyoneAway(state([dana, noa, amir], [M('M-001', { people: ['Dana', 'Noa', 'Amir'] })]), '2026-11-27'), []);
  // One person alone: the person's own note says it.
  assert.deepEqual(H.everyoneAway(state([dana, noa], [M('M-001', { people: ['Dana'] })]), '2026-11-27'), []);
  // Reserve is never away.
  const withReserve = M('M-001', { people: ['Dana', 'reserve/Yossi'] });
  assert.deepEqual(H.everyoneAway(state([dana, P('reserve')], [withReserve]), '2026-11-27'), []);
  // Outside the 14 days.
  assert.deepEqual(H.everyoneAway(state([dana, noa], [m]), '2026-11-10'), []);
  // Not working and no due date in the window: nothing; due inside the window: warned.
  assert.deepEqual(H.everyoneAway(state([dana, noa], [M('M-001', { status: 'start', people: ['Dana', 'Noa'] })]), '2026-11-27'), []);
  assert.equal(H.everyoneAway(state([dana, noa], [M('M-001', { status: 'start', due: '2026-12-10', people: ['Dana', 'Noa'] })]), '2026-11-27').length, 1);
  assert.deepEqual(H.everyoneAway(state([dana, noa], [M('M-001', { status: 'start', due: '2027-03-01', people: ['Dana', 'Noa'] })]), '2026-11-27'), []);
  // Done missions are never warned about.
  assert.deepEqual(H.everyoneAway(state([dana, noa], [M('M-001', { status: 'done', people: ['Dana', 'Noa'] })]), '2026-11-27'), []);
});

test('everyone away: a weekend inside the run does not break it, and days after left do not count', () => {
  const a = P('Dana', { away: [away('2026-12-02', '2026-12-08')] });
  const b = P('Noa', { away: [away('2026-12-02', '2026-12-08')] });
  const m = M('M-001', { people: ['Dana', 'Noa'] });
  const w = H.everyoneAway(state([a, b], [m]), '2026-11-27');
  assert.deepEqual([w[0].from, w[0].to], ['2026-12-02', '2026-12-08']);
  assert.equal(w[0].text, 'Everyone on it is away 2–8 Dec');
  // Noa left on 4 Dec: from 5 Dec she is not "away", so the run stops after 3 Dec... and Dana's own note covers the rest.
  const left = P('Noa', { away: [away('2026-12-02', '2026-12-08')], left: '2026-12-03' });
  const w2 = H.everyoneAway(state([a, left], [m]), '2026-11-27');
  assert.deepEqual([w2[0].from, w2[0].to], ['2026-12-02', '2026-12-03']);
  // Everyone left: nothing to warn about.
  const l1 = P('Dana', { away: [away('2026-12-10', '2026-12-20')], left: '2026-12-01' });
  const l2 = P('Noa', { away: [away('2026-12-10', '2026-12-20')], left: '2026-12-01' });
  assert.deepEqual(H.everyoneAway(state([l1, l2], [m]), '2026-11-27'), []);
});

test('workdays worked: weekends, absences and days after left are taken out', () => {
  // Sun 15 Nov .. Thu 26 Nov: ten workdays.
  const m = M('M-001', { periods: [{ from: '2026-11-15', to: '2026-11-26', people: ['Dana', 'Noa'] }] });
  const plain = H.stretches(state([P('Dana'), P('Noa')], [m]), 'Dana', '2026-11-27');
  assert.equal(plain[0].workdays, 10);
  assert.deepEqual(plain[0].coworkers, ['Noa']);
  const dana = P('Dana', { away: [away('2026-11-17', '2026-11-18'), away('2026-11-20', '2026-11-21')] }); // Fri, Sat: no workdays
  const s = H.stretches(state([dana, P('Noa')], [m]), 'Dana', '2026-11-27')[0];
  assert.equal(s.awayDays, 2);
  assert.equal(s.workdays, 8);
  assert.deepEqual(s.away.map((r) => [r.from, r.to]), [['2026-11-17', '2026-11-18']]);
  // Left on Tuesday 24 Nov: Wed and Thu do not count either.
  const left = P('Dana', { away: dana.away, left: '2026-11-24' });
  assert.equal(H.stretches(state([left, P('Noa')], [m]), 'Dana', '2026-11-27')[0].workdays, 6);
  // An open stretch counts up to today only.
  const open = M('M-002', { periods: [{ from: '2026-11-22', to: '', people: ['Dana'] }] });
  assert.equal(H.stretches(state([P('Dana')], [open]), 'Dana', '2026-11-25')[0].workdays, 4);
  // Unknown names are never claimed by anyone.
  const who = M('M-003', { periods: [{ from: '2026-11-22', to: '', people: null }] });
  assert.deepEqual(H.stretches(state([P('Dana')], [who]), 'Dana', '2026-11-25'), []);
});

test('the reserve person owns the stretches of outsiders, one per name', () => {
  const m = M('M-001', { periods: [{ from: '2026-11-15', to: '2026-11-19', people: ['Noa', 'reserve/Yossi'] }] });
  const st = H.stretches(state([P('Noa'), P('reserve')], [m]), 'reserve', '2026-11-27');
  assert.equal(st.length, 1);
  assert.equal(st[0].who, 'Yossi');
  assert.deepEqual(st[0].coworkers, ['Noa']);
  assert.equal(st[0].workdays, 5);
  const h = H.personHistory(state([P('Noa'), P('reserve')], [m]), 'reserve', '2026-11-27');
  assert.deepEqual(h.outsiders, [{ name: 'Yossi', missions: ['M-001'] }]);
});

test('leaver notes: leaves on, left on, and only for open missions', () => {
  const dana = P('Dana', { left: '2027-01-31' });
  const s = state([dana], [M('M-003', { people: ['Dana'] }), M('M-004', { status: 'done', people: ['Dana'] })]);
  assert.deepEqual(H.leaverNotes(s, '2026-11-27').map((x) => x.text), ['Dana leaves on 31 Jan and is still on M-003']);
  assert.equal(H.leaverNotes(s, '2027-02-05')[0].text, 'Dana left on 31 Jan and is still on M-003');
  assert.deepEqual(H.missionNotes(s, 'M-003', '2026-11-27').lines, ['Dana leaves on 31 Jan and is still on M-003']);
  assert.deepEqual(H.missionNotes(s, 'M-004', '2026-11-27').lines, []);
});

test('gaps: blocked ranges are blocked, uncovered workdays are idle, weekends alone are not', () => {
  const m = M('M-001', {
    status: 'working',
    periods: [
      { from: '2026-11-01', to: '2026-11-05', people: ['Dana'] },
      { from: '2026-11-08', to: '2026-11-10', people: ['Dana'] }, // Fri 6, Sat 7 between: no workday, no gap
      { from: '2026-11-17', to: '2026-11-19', people: ['Dana'] }, // Wed 11 .. Sun 15 idle
      { from: '2026-11-25', to: '', people: null },
    ],
    blocked: [{ from: '2026-11-20', to: '2026-11-23' }],
  });
  const h = H.missionHistory(state([P('Dana')], [m]), 'M-001', '2026-11-27');
  assert.deepEqual(h.gaps.map((g) => [g.kind, g.from, g.to, g.days]), [
    ['idle', '2026-11-11', '2026-11-16', 6],
    ['blocked', '2026-11-20', '2026-11-23', 4],
    ['idle', '2026-11-24', '2026-11-24', 1],
  ]);
  assert.equal(h.stretches[3].unknown, true);
  assert.equal(h.stretches[3].thickness, null);
});

test('gaps: an open mission that stopped is idle up to today; a done mission is not; a blocked one is blocked', () => {
  const stopped = M('M-001', { status: 'partial', periods: [{ from: '2026-11-01', to: '2026-11-05', people: ['Dana'] }] });
  const g = H.missionHistory(state([P('Dana')], [stopped]), 'M-001', '2026-11-27').gaps;
  assert.deepEqual(g.map((x) => [x.kind, x.from, x.to, x.open]), [['idle', '2026-11-06', '2026-11-27', true]]);
  assert.deepEqual(H.missionHistory(state([P('Dana')], [{ ...stopped, status: 'done' }]), 'M-001', '2026-11-27').gaps, []);
  const blocked = M('M-002', { status: 'blocked', periods: [{ from: '2026-11-01', to: '2026-11-05', people: ['Dana'] }], blocked: [{ from: '2026-11-06', to: '' }] });
  const b = H.missionHistory(state([P('Dana')], [blocked]), 'M-002', '2026-11-27').gaps;
  assert.deepEqual(b.map((x) => [x.kind, x.from, x.open, x.days]), [['blocked', '2026-11-06', true, 22]]);
  // Never started: nothing to be idle about.
  assert.deepEqual(H.missionHistory(state([], [M('M-003', { status: 'start' })]), 'M-003', '2026-11-27').gaps, []);
});

test('mission stretches count who actually worked, minus absences', () => {
  const m = M('M-001', { periods: [{ from: '2026-11-15', to: '2026-11-19', people: ['Dana', 'Noa', 'reserve/Yossi'] }] });
  const dana = P('Dana', { away: [away('2026-11-15', '2026-11-19')] }); // away the whole stretch
  const h = H.missionHistory(state([dana, P('Noa')], [m]), 'M-001', '2026-11-27');
  assert.deepEqual(h.stretches[0].workers, ['Noa', 'reserve/Yossi']);
  assert.equal(h.stretches[0].thickness, 2);
  assert.equal(h.stretches[0].workdays.Dana, 0);
});

test('plans: text, bar length by mission length, cut at the due date, overdue', () => {
  const dana = P('Dana', { next: [{ id: 'M-001', from: '2026-12-06' }, { id: 'M-002', from: '' }, { id: 'M-003', from: '2026-11-01' }, { id: 'M-004', from: '2026-12-06' }] });
  const s = state([dana], [
    M('M-001', { status: 'start', length: 'medium' }),
    M('M-002', { status: 'start' }),
    M('M-003', { status: 'start', length: 'long' }),
    M('M-004', { status: 'done' }),
  ]);
  const plans = H.plansOf(s, dana, '2026-11-27');
  assert.deepEqual(plans.map((x) => x.text), ['Planned for Dana (from 6 Dec)', 'Planned for Dana', 'Planned for Dana (from 1 Nov)']);
  assert.deepEqual([plans[0].bar.from, plans[0].bar.to, plans[0].bar.weeks], ['2026-12-06', '2027-01-02', 4]);
  assert.equal(plans[1].bar, null);
  assert.equal(plans[2].overdue, true);
  assert.equal(plans[0].overdue, false);
  assert.equal(H.planBar(M('M-009', { length: 'long', due: '2026-12-10' }), '2026-12-06').to, '2026-12-10');
  assert.equal(H.planBar(M('M-009', { length: 'short' }), '2026-12-06').to, '2026-12-19');
  assert.deepEqual(H.missionNotes(s, 'M-001', '2026-11-27').plans.map((x) => x.text), ['Planned for Dana (from 6 Dec)']);
});

test('person history: recent is the last 12 months in detail, full is every mission by month', () => {
  const old = M('M-001', { status: 'done', periods: [{ from: '2025-03-02', to: '2025-04-10', people: ['Dana'] }] });
  const mid = M('M-002', { status: 'partial', periods: [{ from: '2026-02-01', to: '2026-02-12', people: ['Dana', 'Noa'] }, { from: '2026-11-01', to: '2026-11-05', people: ['Dana'] }] });
  const h = H.personHistory(state([P('Dana'), P('Noa')], [old, mid]), 'dana', '2026-11-27');
  assert.deepEqual(h.recent.map((g) => g.id), ['M-002']);
  assert.equal(h.recent[0].stretches.length, 2);
  assert.deepEqual(h.full.map((f) => f.text), ['M-002 · Title M-002 · Feb 2026–Nov 2026', 'M-001 · Title M-001 · Mar 2025–Apr 2025']);
  assert.equal(H.personHistory(state([P('Dana')], []), 'Nobody', '2026-11-27'), null);
});

test('person history: parallel stretches get different lanes; stale open absences are flagged', () => {
  const a = M('M-001', { periods: [{ from: '2026-11-01', to: '2026-11-20', people: ['Dana'] }] });
  const b = M('M-002', { periods: [{ from: '2026-11-10', to: '2026-11-12', people: ['Dana'] }, { from: '2026-11-22', to: '', people: ['Dana'] }] });
  const h = H.personHistory(state([P('Dana', { away: [away('2026-11-10', '')] })], [a, b]), 'Dana', '2026-11-27');
  assert.equal(h.laneCount, 2);
  assert.deepEqual(h.stretches.map((s) => s.lane), [0, 1, 0]);
  assert.equal(h.warnings.length, 1);
  assert.match(h.warnings[0], /away since 2026-11-10 with no return date/);
});

test('away report: today, soon, and ordering', () => {
  const s = state([
    P('Amir', { away: [away('2026-11-26', '2026-11-27', 'sick')] }),
    P('Yael', { away: [away('2026-12-08', '2026-12-08', 'offsite'), away('2027-03-01', '2027-03-02')] }),
    P('Noa', { away: [away('2026-12-01', '2026-12-03', 'reserve duty')] }),
    P('reserve'),
  ], []);
  const r = H.awayReport(s, '2026-11-27', 14);
  assert.deepEqual(r.now.map((x) => [x.name, x.text]), [['Amir', 'away, back Sun']]);
  assert.deepEqual(r.soon.map((x) => x.name), ['Noa', 'Yael']);
  assert.equal(H.awayReport(s, '2026-11-27', 3).soon.length, 0);
});
