// Named work periods, blocked ranges, and the rules that keep history without extra steps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, undoLast, readState, checkData } from '../lib/store.mjs';
import { parseChangeLine, parseChangeText } from '../lib/changes.mjs';
import * as F from '../lib/format.mjs';
import { freshCopy, read, write, tree, logEntries, TODAY } from './helpers.mjs';

const opts = { by: 'test', today: TODAY };
const apply = (dir, changes, o = opts) => applyChanges(dir, changes, o);
const mission = (state, id) => state.missions.find((m) => m.id === id);
const texts = async (dir) => {
  const t = await tree(dir);
  const out = Object.fromEntries(Object.entries(t).filter(([k]) => !k.endsWith('/')).map(([k, v]) => [k, v.text]));
  delete out['changes.jsonl'];
  return out;
};
async function ok(dir, changes, o) {
  const r = await apply(dir, changes, o);
  assert.equal(r.ok, true, r.error);
  return r;
}
async function refused(dir, changes, pattern) {
  const before = await texts(dir);
  const r = await apply(dir, changes, opts);
  assert.equal(r.ok, false, 'expected a refusal');
  assert.match(r.error, pattern);
  assert.deepEqual(await texts(dir), before, 'a refusal writes nothing');
}
// Apply, then undo: every file is back as it was. Returns the apply result.
async function roundTrip(dir, changes, o) {
  const before = await texts(dir);
  const r = await ok(dir, changes, o);
  assert.notDeepEqual(await texts(dir), before);
  const u = await undoLast(dir, opts);
  assert.equal(u.ok, true, u.error);
  assert.deepEqual(await texts(dir), before);
  return r;
}
const line = (text) => {
  const r = parseChangeLine(text, null);
  assert.equal(r.ok, true, `${text}: ${r.error}`);
  return r.changes;
};
const headerLine = async (dir, id, key) => (await read(dir, `missions/${id}/mission.md`)).split('\n').find((l) => l.startsWith(key + ':'));

// ---- parsing ----

test('parsePeriods: names, unknown without parentheses, () for nobody, commas inside parentheses', () => {
  const { periods, bad } = F.parsePeriods('2026-11-10..2026-11-11 (Dana), 2026-11-12..2026-11-15 (Dana, Noa), 2026-11-16..2026-11-17, 2026-11-18..2026-11-19 (), 2026-11-25.. (reserve/Yossi, me)');
  assert.deepEqual(bad, []);
  assert.deepEqual(periods, [
    { from: '2026-11-10', to: '2026-11-11', people: ['Dana'] },
    { from: '2026-11-12', to: '2026-11-15', people: ['Dana', 'Noa'] },
    { from: '2026-11-16', to: '2026-11-17', people: null },
    { from: '2026-11-18', to: '2026-11-19', people: [] },
    { from: '2026-11-25', to: '', people: ['reserve/Yossi', 'me'] },
  ]);
  assert.equal(F.formatPeriods(periods), '2026-11-10..2026-11-11 (Dana), 2026-11-12..2026-11-15 (Dana, Noa), 2026-11-16..2026-11-17, 2026-11-18..2026-11-19 (), 2026-11-25.. (reserve/Yossi, me)');
  assert.deepEqual(F.splitOutsideParens('a (b, c), d,, (e)'), ['a (b, c)', 'd', '(e)']);
  assert.deepEqual(F.parsePeriods('2026-11-10..2026-11-11 (Dana, 2026-11-12..').bad.length, 1, 'an unclosed parenthesis is not a period');
  assert.deepEqual(F.parsePeriods('soon (Dana)').bad, ['soon (Dana)']);
});

test('periods without names still read, and an untouched mission is written back byte for byte', async () => {
  const dir = await freshCopy();
  const hand = '---\ntitle: Old\nstatus: partial\nlength: short\npeople: Noa\nperiods:  2026-11-10..2026-11-12 ,2026-11-14..2026-11-15\n---\nnotes\n';
  await write(dir, 'missions/M-009/mission.md', hand);
  const s = await readState(dir);
  assert.deepEqual(mission(s, 'M-009').periods, [{ from: '2026-11-10', to: '2026-11-12', people: null }, { from: '2026-11-14', to: '2026-11-15', people: null }]);
  await ok(dir, { type: 'note', id: 'M-009', text: 'x' });
  assert.equal(await read(dir, 'missions/M-009/mission.md'), hand + '2026-11-25: x\n', 'only the note changed');
  // a status change that touches no period leaves the periods line as it was
  await ok(dir, { type: 'set', id: 'M-009', field: 'status', value: 'start' });
  assert.ok((await read(dir, 'missions/M-009/mission.md')).includes('\nperiods:  2026-11-10..2026-11-12 ,2026-11-14..2026-11-15\n'));
});

test('blocked: ranges read like periods, names are not allowed on them', () => {
  assert.deepEqual(F.parseBlocked('2026-11-16..2026-11-20, 2026-11-24..').periods, [{ from: '2026-11-16', to: '2026-11-20' }, { from: '2026-11-24', to: '' }]);
  assert.deepEqual(F.parseBlocked('2026-11-16..2026-11-20 (Dana)').bad, ['2026-11-16..2026-11-20 (Dana)']);
});

// ---- status rules ----

test('entering working opens a period with the current people, or unknown names when there are none', async () => {
  const dir = await freshCopy();
  const r = await ok(dir, [{ type: 'set', id: 'M-001', field: 'status', value: 'working' }, { type: 'set', id: 'M-010', field: 'status', value: 'working' }]);
  assert.equal(await headerLine(dir, 'M-001', 'periods'), `periods: ${TODAY}.. (Noa)`);
  assert.equal(await headerLine(dir, 'M-010', 'periods'), `periods: ${TODAY}..`);
  assert.deepEqual(mission(r.state, 'M-010').periods, [{ from: TODAY, to: '', people: null }]);
});

test('a new mission created as working or blocked follows the status rules', async () => {
  const dir = await freshCopy();
  let r = await roundTrip(dir, { type: 'new', title: 'Working one', status: 'working', people: ['Noa', 'reserve/Yossi'] });
  let id = r.created[0];
  assert.deepEqual(r.lines.slice(-1), [`${id} work started ${TODAY}`]);
  assert.deepEqual(mission(r.state, id).periods, [{ from: TODAY, to: '', people: ['Noa', 'reserve/Yossi'] }]);
  r = await roundTrip(dir, { type: 'new', title: 'Blocked one', status: 'blocked' });
  id = r.created[0];
  assert.deepEqual(r.lines, [`${id} new: Blocked one`, `${id} blocked from ${TODAY}`]);
  assert.deepEqual(mission(r.state, id).blocked, [{ from: TODAY, to: '' }]);
  assert.deepEqual(mission(r.state, id).periods, []);
  r = await ok(dir, { type: 'new', title: 'Working with nobody', status: 'working' });
  assert.deepEqual(mission(r.state, r.created[0]).periods, [{ from: TODAY, to: '', people: null }]);
  assert.equal((await checkData(dir, { today: TODAY })).ok, true);
});

test('blocked: entering opens a range today, leaving closes it today, in the file and undoable', async () => {
  const dir = await freshCopy();
  let r = await roundTrip(dir, { type: 'set', id: 'M-006', field: 'status', value: 'blocked' });
  assert.deepEqual(r.lines, ['M-006 status: Can start → Blocked on someone', `M-006 blocked from ${TODAY}`]);
  r = await ok(dir, { type: 'set', id: 'M-003', field: 'status', value: 'working' });
  assert.deepEqual(r.lines, ['M-003 status: Blocked on someone → Being worked on', `M-003 work started ${TODAY}`, `M-003 blocked until ${TODAY}`]);
  assert.equal(await headerLine(dir, 'M-003', 'blocked'), `blocked: 2026-11-19..${TODAY}`);
  assert.equal(await headerLine(dir, 'M-003', 'periods'), `periods: 2026-11-10..2026-11-18 (me), ${TODAY}.. (me)`);
  // working -> blocked in one change closes the period and opens a range
  r = await roundTrip(dir, { type: 'set', id: 'M-002', field: 'status', value: 'blocked' });
  assert.deepEqual(r.lines.slice(1), [`M-002 work paused ${TODAY}`, `M-002 blocked from ${TODAY}`]);
  // blocked -> blocked does nothing
  r = await ok(dir, { type: 'set', id: 'M-008', field: 'status', value: 'blocked' });
  assert.deepEqual(r.lines, []);
});

test('blocked change: add, set and remove with their lines; an open range needs a blocked mission', async () => {
  const dir = await freshCopy();
  let r = await roundTrip(dir, { type: 'blocked', id: 'M-013', add: { from: '2026-11-16', to: '2026-11-20' } });
  assert.deepEqual(r.lines, ['M-013 blocked range added 2026-11-16..2026-11-20']);
  r = await ok(dir, { type: 'blocked', id: 'M-003', add: { from: '2026-11-01', to: '2026-11-02' } });
  assert.equal(await headerLine(dir, 'M-003', 'blocked'), 'blocked: 2026-11-19.., 2026-11-01..2026-11-02');
  r = await ok(dir, { type: 'blocked', id: 'M-003', set: { index: 1, to: '2026-11-03' } });
  assert.deepEqual(r.lines, ['M-003 blocked: 2026-11-01..2026-11-02 → 2026-11-01..2026-11-03']);
  r = await ok(dir, { type: 'blocked', id: 'M-003', remove: 1 });
  assert.deepEqual(r.lines, ['M-003 blocked range removed 2026-11-01..2026-11-03']);
  await refused(dir, { type: 'blocked', id: 'M-013', add: { from: '2026-11-16', to: '' } }, /is not blocked, so its blocked range needs an end date/);
  await refused(dir, { type: 'blocked', id: 'M-003', add: { from: '2026-11-20', to: '' } }, /already has an open blocked range/);
  await refused(dir, { type: 'blocked', id: 'M-003', set: { index: 0, to: '2026-11-18' }, add: { from: '2026-11-01', to: '2026-11-02' } }, /exactly one of add, set or remove/);
  await refused(dir, { type: 'blocked', id: 'M-003', remove: 5 }, /no blocked range number 5/);
  await refused(dir, { type: 'blocked', id: 'M-003', add: { from: '2026-11-05', to: '2026-11-01' } }, /ends before it starts/);
});

test('blocked lines are matched before the status words', () => {
  assert.deepEqual(line('M-003 blocked add: 2026-11-16..2026-11-24'), [{ type: 'blocked', id: 'M-003', add: { from: '2026-11-16', to: '2026-11-24' } }]);
  assert.deepEqual(line('M-003 blocked add: 2026-11-25..'), [{ type: 'blocked', id: 'M-003', add: { from: '2026-11-25', to: '' } }]);
  assert.deepEqual(line('M-003 blocked 0: 2026-11-16..2026-11-20'), [{ type: 'blocked', id: 'M-003', set: { index: 0, from: '2026-11-16', to: '2026-11-20' } }]);
  assert.deepEqual(line('M-003 blocked remove: 0'), [{ type: 'blocked', id: 'M-003', remove: 0 }]);
  assert.deepEqual(line('M-003 blocked'), [{ type: 'set', id: 'M-003', field: 'status', value: 'blocked' }]);
  assert.match(parseChangeLine('M-003 blocked add: soon', null).error, /from\.\.to/);
});

test('check: blocked without an open range, and an open range on a mission that is not blocked', async () => {
  const dir = await freshCopy();
  assert.deepEqual(await checkData(dir, { today: TODAY }), { ok: true, problems: [], warnings: [] });
  await write(dir, 'missions/M-006/mission.md', (await read(dir, 'missions/M-006/mission.md')).replace('status: start', 'status: blocked'));
  await write(dir, 'missions/M-003/mission.md', (await read(dir, 'missions/M-003/mission.md')).replace('blocked: 2026-11-19..', 'blocked: 2026-11-19..2026-11-20'));
  await write(dir, 'missions/M-002/mission.md', (await read(dir, 'missions/M-002/mission.md')).replace('periods:', 'blocked: 2026-11-19..\nperiods:'));
  const c = await checkData(dir, { today: TODAY });
  assert.equal(c.ok, false);
  assert.ok(c.problems.some((p) => /M-006.*it is blocked but has no open blocked range/.test(p)), c.problems.join('\n'));
  assert.ok(c.problems.some((p) => /M-003.*it is blocked but has no open blocked range/.test(p)));
  assert.ok(c.problems.some((p) => /M-002.*open blocked range but is not blocked/.test(p)));
});

// ---- who worked: splits ----

test('adding a person splits the open period: it ends yesterday and a new one opens today; undo restores it', async () => {
  const dir = await freshCopy();
  const r = await roundTrip(dir, { type: 'person', id: 'M-002', add: 'me' });
  assert.deepEqual(r.lines, ['M-002 who+: me', 'M-002 work period 2026-11-09.. split: Amir + Noa + me']);
  assert.deepEqual(mission(r.state, 'M-002').periods, [
    { from: '2026-10-12', to: '2026-11-08', people: ['Amir'] },
    { from: '2026-11-09', to: '2026-11-24', people: ['Amir', 'Noa'] },
    { from: TODAY, to: '', people: ['Amir', 'Noa', 'me'] },
  ]);
  assert.equal((await checkData(dir, { today: TODAY })).ok, true);
  assert.equal((await logEntries(dir)).length, 2, 'one entry for the group, one for its undo');
});

test('removing a person splits too; the last one leaving gives unknown names, never ()', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'person', id: 'M-002', remove: 'Noa' });
  assert.deepEqual(r.lines, ['M-002 who-: Noa', 'M-002 work period 2026-11-09.. split: Amir']);
  assert.deepEqual(mission(r.state, 'M-002').periods.slice(-2), [{ from: '2026-11-09', to: '2026-11-24', people: ['Amir', 'Noa'] }, { from: TODAY, to: '', people: ['Amir'] }]);
  r = await ok(dir, { type: 'person', id: 'M-002', remove: 'Amir' });
  assert.deepEqual(r.lines, ['M-002 who-: Amir', `M-002 work period ${TODAY}.. names: unknown`], 'started today: renamed in place');
  assert.deepEqual(mission(r.state, 'M-002').periods.slice(-2), [{ from: '2026-11-09', to: '2026-11-24', people: ['Amir', 'Noa'] }, { from: TODAY, to: '', people: null }]);
});

test('a period that started today changes its names in place; no empty or backwards periods appear', async () => {
  const dir = await freshCopy();
  const r = await roundTrip(dir, [{ type: 'set', id: 'M-001', field: 'status', value: 'working' }, { type: 'person', id: 'M-001', add: 'Amir' }]);
  assert.deepEqual(r.lines.slice(-1), [`M-001 work period ${TODAY}.. names: Noa + Amir`]);
  assert.deepEqual(mission(r.state, 'M-001').periods, [{ from: TODAY, to: '', people: ['Noa', 'Amir'] }]);
});

test('an unknown-name open period gets the mission people when someone joins; a mission with no open period only changes people', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'person', id: 'M-014', add: 'me' });
  assert.deepEqual(r.lines, ['M-014 who+: me', 'M-014 work period 2026-11-02.. split: Noa + Yael + me']);
  assert.deepEqual(mission(r.state, 'M-014').periods, [{ from: '2026-11-02', to: '2026-11-24', people: null }, { from: TODAY, to: '', people: ['Noa', 'Yael', 'me'] }]);
  r = await ok(dir, { type: 'person', id: 'M-006', add: 'Amir' });
  assert.deepEqual(r.lines, ['M-006 who+: Amir']);
  assert.deepEqual(mission(r.state, 'M-006').periods, []);
});

test('names already in a file are carried along: splits and removals never refuse over a departed or unknown name', async () => {
  const dir = await freshCopy();
  await ok(dir, { type: 'person-set', name: 'Noa', field: 'left', value: '2026-11-01' });
  let r = await ok(dir, { type: 'person', id: 'M-002', add: 'me' });
  assert.deepEqual(mission(r.state, 'M-002').periods.at(-1).people, ['Amir', 'Noa', 'me']);
  await write(dir, 'missions/M-004/mission.md', (await read(dir, 'missions/M-004/mission.md')).replace('(me)', '(me, Ghost)'));
  r = await ok(dir, { type: 'person', id: 'M-004', add: 'Amir' });
  assert.deepEqual(mission(r.state, 'M-004').periods.at(-1).people, ['me', 'Ghost', 'Amir']);
});

// ---- who worked: setting names ----

test('period lines: names on add and set, unknown, and nobody', () => {
  assert.deepEqual(line('M-003 period 0 people: Dana, me'), [{ type: 'period', id: 'M-003', set: { index: 0, people: ['Dana', 'me'] } }]);
  assert.deepEqual(line('M-003 period 0 people: unknown'), [{ type: 'period', id: 'M-003', set: { index: 0, people: null } }]);
  assert.deepEqual(line('M-003 period 1 people: ()'), [{ type: 'period', id: 'M-003', set: { index: 1, people: [] } }]);
  assert.deepEqual(line('M-003 period 0 people: Noa, reserve/Yossi'), [{ type: 'period', id: 'M-003', set: { index: 0, people: ['Noa', 'reserve/Yossi'] } }]);
  assert.deepEqual(line('M-003 period add: 2026-11-10..2026-11-11 (Dana)'), [{ type: 'period', id: 'M-003', add: { from: '2026-11-10', to: '2026-11-11', people: ['Dana'] } }]);
  assert.deepEqual(line('M-003 period add: 2026-11-25.. (Dana, Noa)'), [{ type: 'period', id: 'M-003', add: { from: '2026-11-25', to: '', people: ['Dana', 'Noa'] } }]);
  assert.deepEqual(line('M-003 period add: 2026-11-10..2026-11-11'), [{ type: 'period', id: 'M-003', add: { from: '2026-11-10', to: '2026-11-11' } }], 'no parentheses, no people');
  assert.deepEqual(line('M-003 period 0: 2026-11-10..2026-11-20'), [{ type: 'period', id: 'M-003', set: { index: 0, from: '2026-11-10', to: '2026-11-20' } }]);
  assert.match(parseChangeLine('M-003 period 0 people:', null).error, /Say who worked/);
});

test('period: setting names, unknown, and nobody; dates alone keep the names', async () => {
  const dir = await freshCopy();
  let r = await roundTrip(dir, { type: 'period', id: 'M-007', set: { index: 0, people: ['amir', 'me'] } });
  assert.deepEqual(r.lines, ['M-007 work period 0 people: unknown → Amir, me']);
  r = await ok(dir, { type: 'period', id: 'M-007', set: { index: 1, people: null } });
  assert.deepEqual(r.lines, ['M-007 work period 1 people: Amir → unknown']);
  assert.equal(await headerLine(dir, 'M-007', 'periods'), 'periods: 2026-09-01..2026-09-19, 2026-10-20..2026-10-31');
  r = await ok(dir, { type: 'period', id: 'M-007', set: { index: 0, people: [] } });
  assert.equal(await headerLine(dir, 'M-007', 'periods'), 'periods: 2026-09-01..2026-09-19 (), 2026-10-20..2026-10-31');
  r = await ok(dir, { type: 'period', id: 'M-007', set: { index: 0, to: '2026-09-20' } });
  assert.deepEqual(r.lines, ['M-007 work period: 2026-09-01..2026-09-19 () → 2026-09-01..2026-09-20 ()']);
  r = await ok(dir, { type: 'period', id: 'M-013', add: { from: '2026-11-10', to: '2026-11-11', people: ['Noa', 'reserve/Yossi'] } });
  assert.deepEqual(r.lines, ['M-013 work period added 2026-11-10..2026-11-11 (Noa, reserve/Yossi)']);
  r = await ok(dir, { type: 'period', id: 'M-007', set: { index: 1, people: null } });
  assert.deepEqual(r.lines, [], 'nothing changes, nothing is logged');
});

test('period names must be person files or reserve/<name>; the reserve person is created in the group', async () => {
  const dir = await freshCopy();
  await refused(dir, { type: 'period', id: 'M-013', add: { from: '2026-11-10', to: '2026-11-11', people: ['Dnaa'] } }, /There is no person Dnaa on the team; add them with "person new: Dnaa"\./);
  await refused(dir, { type: 'period', id: 'M-013', add: { from: '2026-11-10', to: '2026-11-11', people: ['reserve'] } }, /needs the real name after it/);
  const before = await texts(dir);
  await ok(dir, { type: 'person-set', name: 'Noa', field: 'left', value: '2026-11-30' });
  const r = await ok(dir, { type: 'period', id: 'M-013', add: { from: '2026-11-10', to: '2026-11-11', people: ['Noa'] } });
  assert.deepEqual(r.lines, ['M-013 work period added 2026-11-10..2026-11-11 (Noa)']);
  assert.notDeepEqual(await texts(dir), before);
});

test('a departed person can only be named on periods that ended by their left date', async () => {
  const dir = await freshCopy();
  await ok(dir, { type: 'person-set', name: 'Yael', field: 'left', value: '2026-11-10' });
  await refused(dir, { type: 'period', id: 'M-013', add: { from: '2026-11-08', to: '2026-11-12', people: ['Yael'] } }, /Yael left the team on 2026-11-10, so they cannot be named on a work period that runs past it/);
  await refused(dir, { type: 'period', id: 'M-013', set: { index: 0, people: ['Yael'] } }, /no work period number 0/);
  await ok(dir, { type: 'period', id: 'M-013', add: { from: '2026-11-08', to: '2026-11-10', people: ['Yael'] } });
  await refused(dir, { type: 'period', id: 'M-007', set: { index: 1, to: '2026-11-12', people: ['Yael'] } }, /Yael left the team on 2026-11-10/);
  const ok2 = await ok(dir, { type: 'period', id: 'M-007', set: { index: 0, people: ['Yael'] } });
  assert.deepEqual(ok2.lines, ['M-007 work period 0 people: unknown → Yael']);
  // setting `left` late, or removing the person afterwards, is never refused
  await ok(dir, { type: 'person-set', name: 'Yael', field: 'left', value: '2026-11-01' });
  await ok(dir, { type: 'person', id: 'M-011', remove: 'Yael' });
});

test('check: period names without a person file are warnings; a leaver still on an open mission is too', async () => {
  const dir = await freshCopy();
  await write(dir, 'missions/M-004/mission.md', (await read(dir, 'missions/M-004/mission.md')).replace('(me)', '(me, Ghost, reserve/Yossi)'));
  await ok(dir, { type: 'person-set', name: 'Amir', field: 'left', value: '2026-12-31' });
  const c = await checkData(dir, { today: TODAY });
  assert.equal(c.ok, true);
  assert.ok(c.warnings.some((w) => /M-004.*Ghost has no person file/.test(w)), c.warnings.join('\n'));
  assert.ok(!c.warnings.some((w) => /Yossi/.test(w)));
  assert.ok(c.warnings.some((w) => /M-002.*Amir leaves on 31 Dec and is still on M-002/.test(w)), c.warnings.join('\n'));
});

// ---- next: lines ----

test('adding a person whose next: names the mission removes that line in the same group; undo brings it back', async () => {
  const dir = await freshCopy();
  const r = await roundTrip(dir, { type: 'person', id: 'M-013', add: 'Amir' });
  assert.deepEqual(r.lines, ['M-013 who+: Amir', 'Amir next-: M-013 (from 2027-01-04) (now on it)']);
  assert.deepEqual(r.state.people.find((p) => p.name === 'Amir').next, []);
  // someone else's plan for the mission stays, and a person with no plan changes nothing
  const r2 = await ok(dir, { type: 'person', id: 'M-013', add: 'me' });
  assert.deepEqual(r2.lines, ['M-013 who+: me']);
  assert.deepEqual(r2.state.people.find((p) => p.name === 'Amir').next, [{ id: 'M-013', from: '2027-01-04', idx: 0 }]);
  // reserve and the new-mission path do not touch plans
  const r3 = await ok(dir, { type: 'new', title: 'x', people: ['Amir'] });
  assert.ok(!r3.lines.some((l) => /next-/.test(l)));
});

test('marking a mission done removes every next: line for it', async () => {
  const dir = await freshCopy();
  await ok(dir, { type: 'person-entry', name: 'Noa', kind: 'next', add: { id: 'M-013' } });
  const r = await roundTrip(dir, { type: 'set', id: 'M-013', field: 'status', value: 'done' });
  assert.deepEqual(r.lines, ['M-013 status: Can start → Done', 'Amir next-: M-013 (from 2027-01-04) (done)', 'Noa next-: M-013 (done)']);
  const s = (await ok(dir, { type: 'set', id: 'M-013', field: 'status', value: 'done' })).state;
  assert.deepEqual(s.people.flatMap((p) => p.next.map((n) => n.id)).filter((id) => id === 'M-013'), []);
});

// ---- rename ----

test('person-rename changes the header, the people: and the periods: of every mission in one group; undo restores it', async () => {
  const dir = await freshCopy();
  const before = await texts(dir);
  const r = await ok(dir, parseChangeText('Amir rename: Amir Levi', null).changes);
  assert.deepEqual(r.lines, ['Amir name: Amir → Amir Levi (on 3 missions)']);
  assert.ok((await read(dir, 'people/amir/person.md')).startsWith('---\nname: Amir Levi\n'), 'the folder keeps its name');
  assert.equal(await headerLine(dir, 'M-002', 'people'), 'people: Amir Levi, Noa');
  assert.equal(await headerLine(dir, 'M-002', 'periods'), 'periods: 2026-10-12..2026-11-08 (Amir Levi), 2026-11-09.. (Amir Levi, Noa)');
  assert.equal(await headerLine(dir, 'M-007', 'periods'), 'periods: 2026-09-01..2026-09-19, 2026-10-20..2026-10-31 (Amir Levi)');
  assert.equal(await headerLine(dir, 'M-015', 'people'), 'people: Amir Levi');
  assert.equal(r.state.people.some((p) => p.name === 'Amir'), false);
  assert.equal((await logEntries(dir)).length, 1);
  assert.equal((await checkData(dir, { today: TODAY })).problems.length, 0);
  const u = await undoLast(dir, opts);
  assert.equal(u.ok, true, u.error);
  assert.deepEqual(await texts(dir), before);
});

test('person-rename: a name that is not allowed, a clash, the reserve person, and a change of case', async () => {
  const dir = await freshCopy();
  await refused(dir, { type: 'person-rename', name: 'Amir', to: 'Amir, Jr' }, /cannot be a name/);
  await refused(dir, { type: 'person-rename', name: 'Amir', to: 'noa' }, /There is already a person Noa/);
  await refused(dir, { type: 'person-rename', name: 'Amir', to: 'reserve' }, /kept for people from outside the team/);
  await refused(dir, { type: 'person-rename', name: 'Dnaa', to: 'X' }, /There is no person Dnaa/);
  await refused(dir, { type: 'person-rename', name: 'reserve', to: 'Outsiders' }, /reserve person/);
  assert.deepEqual((await ok(dir, { type: 'person-rename', name: 'Amir', to: 'Amir' })).lines, []);
  const r = await ok(dir, { type: 'person-rename', name: 'amir', to: 'AMIR' });
  assert.deepEqual(r.lines, ['Amir name: Amir → AMIR (on 3 missions)']);
  assert.match(parseChangeLine('Amir rename:', null).error, /Write it as: Amir rename:/);
});
