// Every row of the "Change objects" table, through the store, on a fresh copy of the sample.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, readState } from '../lib/store.mjs';
import { freshCopy, read, write, exists, logEntries, TODAY, SAMPLE_ORDER } from './helpers.mjs';

const opts = { by: 'test', today: TODAY };
const apply = (dir, changes, o = opts) => applyChanges(dir, changes, o);
const mission = (state, id) => state.missions.find((m) => m.id === id);
const order = async (dir) => (await read(dir, 'order.txt')).split('\n').filter(Boolean);

async function ok(dir, changes, o) {
  const r = await apply(dir, changes, o);
  assert.equal(r.ok, true, r.error);
  return r;
}
async function refused(dir, changes, pattern) {
  const r = await apply(dir, changes);
  assert.equal(r.ok, false, 'expected a refusal');
  assert.match(r.error, pattern);
  return r;
}

test('set: every field, with the line in the header and the log', async () => {
  const dir = await freshCopy();
  const r = await ok(dir, [
    { type: 'set', id: 'M-006', field: 'title', value: 'Plan capacity for Q1' },
    { type: 'set', id: 'M-006', field: 'length', value: 'long' },
    { type: 'set', id: 'M-006', field: 'waiting', value: 'Dana in Legal' },
    { type: 'set', id: 'M-006', field: 'due', value: '2026-12-20' },
    { type: 'set', id: 'M-006', field: 'due', value: '2026-12-21' },
    { type: 'set', id: 'M-006', field: 'due', value: '2026-12-20' },
    { type: 'set', id: 'M-006', field: 'partners', value: 'Product, Finance' },
    { type: 'set', id: 'M-006', field: 'status', value: 'blocked' },
  ]);
  // The sample's deadline is already 2026-12-20, so the first due change adds no line.
  assert.deepEqual(r.lines, [
    'M-006 title: Plan capacity for next quarter → Plan capacity for Q1',
    'M-006 length: Medium → Long',
    'M-006 waiting on: empty → Dana in Legal',
    'M-006 deadline: 2026-12-20 → 2026-12-21',
    'M-006 deadline: 2026-12-21 → 2026-12-20',
    'M-006 partners: Product → Product, Finance',
    'M-006 status: Can start → Blocked on someone',
    `M-006 blocked from ${TODAY}`,
  ]);
  const text = await read(dir, 'missions/M-006/mission.md');
  for (const l of ['title: Plan capacity for Q1', 'length: long', 'waiting: Dana in Legal', 'due: 2026-12-20', 'partners: Product, Finance', 'status: blocked']) {
    assert.ok(text.split('\n').includes(l), l);
  }
  const m = mission(r.state, 'M-006');
  assert.equal(m.title, 'Plan capacity for Q1');
  assert.equal(m.status, 'blocked');
  const log = await logEntries(dir);
  assert.equal(log.length, 1);
  assert.equal(log[0].by, 'test');
  assert.deepEqual(log[0].lines, r.lines);
  assert.deepEqual(Object.keys(log[0].files), ['missions/M-006/mission.md']);
});

test('set: clearing the deadline, and refusals for bad fields and values', async () => {
  const dir = await freshCopy();
  const r = await ok(dir, { type: 'set', id: 'M-6', field: 'due', value: '' });
  assert.deepEqual(r.lines, ['M-006 deadline: 2026-12-20 → empty']);
  await refused(dir, { type: 'set', id: 'M-006', field: 'people', value: 'Noa' }, /cannot be set/);
  await refused(dir, { type: 'set', id: 'M-006', field: 'status', value: 'sleepy' }, /not a status/);
  await refused(dir, { type: 'set', id: 'M-006', field: 'length', value: 'huge' }, /not a length/);
  await refused(dir, { type: 'set', id: 'M-006', field: 'due', value: '2026-02-30' }, /not a real date/);
  await refused(dir, { type: 'set', id: 'M-006', field: 'title', value: '  ' }, /needs a title/);
  await refused(dir, { type: 'set', id: 'M-006', field: 'title', value: 'two\nlines' }, /one line/);
  await refused(dir, { type: 'set', id: 'M-099', field: 'title', value: 'x' }, /^There is no mission M-099\.$/);
  await refused(dir, { type: 'fly', id: 'M-006' }, /not a kind of change/);
});

test('set with expect: applies when current, refuses a stale value', async () => {
  const dir = await freshCopy();
  const before = await read(dir, 'missions/M-008/mission.md');
  const r = await refused(dir, { type: 'set', id: 'M-008', field: 'status', value: 'start', expect: 'working' }, /M-008 status is Blocked on someone now, not Being worked on/);
  assert.match(r.error, /nothing was changed/);
  await refused(dir, { type: 'set', id: 'M-006', field: 'title', value: 'X', expect: 'Old title' }, /not Old title/);
  assert.equal(await read(dir, 'missions/M-008/mission.md'), before);
  assert.equal(await exists(dir, 'changes.jsonl'), false);
  const good = await ok(dir, { type: 'set', id: 'M-008', field: 'status', value: 'start', expect: 'blocked' });
  assert.deepEqual(good.lines, ['M-008 status: Blocked on someone → Can start', `M-008 blocked until ${TODAY}`]);
});

test('setting a field to its current value writes nothing', async () => {
  const dir = await freshCopy();
  const r = await ok(dir, { type: 'set', id: 'M-008', field: 'status', value: 'Blocked' });
  assert.deepEqual(r.lines, []);
  assert.equal(await exists(dir, 'changes.jsonl'), false);
});

test('move: above and below another open mission', async () => {
  const dir = await freshCopy();
  const r = await ok(dir, { type: 'move', id: 'M-013', where: 'above', other: 'M-008' });
  assert.deepEqual(r.lines, ['M-013 move above M-008']);
  let o = await order(dir);
  assert.equal(o.indexOf('M-013'), o.indexOf('M-008') - 1);
  await ok(dir, { type: 'move', id: 'M-009', where: 'below', other: 'M-007' });
  o = await order(dir);
  assert.equal(o.indexOf('M-009'), o.indexOf('M-007') + 1);
  assert.deepEqual(r.state.order, SAMPLE_ORDER.filter((x) => x !== 'M-013').flatMap((x) => (x === 'M-008' ? ['M-013', 'M-008'] : [x])));
});

test('move: refuses itself, a done mission and an unknown one', async () => {
  const dir = await freshCopy();
  await refused(dir, { type: 'move', id: 'M-013', where: 'above', other: 'M-013' }, /itself/);
  await refused(dir, { type: 'move', id: 'M-013', where: 'above', other: 'M-015' }, /M-015 is done/);
  await refused(dir, { type: 'move', id: 'M-013', where: 'above', other: 'M-099' }, /There is no mission M-099/);
  await refused(dir, { type: 'move', id: 'M-013', where: 'sideways', other: 'M-009' }, /above or below/);
  assert.equal(await exists(dir, 'changes.jsonl'), false);
});

test('rank: top, bottom and a 1-based position', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'rank', id: 'M-010', to: 'top' });
  assert.equal(r.state.order[0], 'M-010');
  assert.deepEqual(r.lines, ['M-010 to top']);
  r = await ok(dir, { type: 'rank', id: 'M-010', to: 'bottom' });
  assert.equal(r.state.order.at(-1), 'M-010');
  r = await ok(dir, { type: 'rank', id: 'M-010', to: 3 });
  assert.equal(r.state.order[2], 'M-010');
  assert.deepEqual(r.lines, ['M-010 rank 3']);
  assert.deepEqual(await order(dir), r.state.order);
  await refused(dir, { type: 'rank', id: 'M-010', to: 0 }, /not a place/);
  await refused(dir, { type: 'rank', id: 'M-015', to: 'top' }, /done/);
});

test('person: add and remove one person', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, [{ type: 'person', id: 'M-010', add: 'Noa' }, { type: 'person', id: 'M-010', add: 'Amir' }]);
  assert.deepEqual(r.lines, ['M-010 who+: Noa', 'Noa next-: M-010 (from 2026-12-06) (now on it)', 'M-010 who+: Amir']);
  assert.ok((await read(dir, 'missions/M-010/mission.md')).includes('\npeople: Noa, Amir\n'));
  r = await ok(dir, { type: 'person', id: 'M-010', remove: 'noa' });
  assert.deepEqual(r.lines, ['M-010 who-: Noa']);
  assert.deepEqual(mission(r.state, 'M-010').people, ['Amir']);
  r = await ok(dir, { type: 'person', id: 'M-010', add: 'Amir' });
  assert.deepEqual(r.lines, []);
  await refused(dir, { type: 'person', id: 'M-010', remove: 'Dana' }, /Dana is not on M-010/);
});

test('a note that already starts with a date gets no second date', async () => {
  const dir = await freshCopy();
  const r = await ok(dir, { type: 'note', id: 'M-006', text: '2026-11-20: from the old page' });
  assert.deepEqual(r.lines, ['M-006 note+: 2026-11-20: from the old page']);
  assert.equal(mission(r.state, 'M-006').notes, '2026-11-20: from the old page\n');
});

test('note appends on a new line; notes replaces the whole text', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'note', id: 'M-005', text: 'talk to Dana first' });
  assert.deepEqual(r.lines, ['M-005 note+: 2026-11-25: talk to Dana first']);
  assert.equal(mission(r.state, 'M-005').notes, 'Yael found the cause, then got pulled onto the release. Half a day left.\n2026-11-25: talk to Dana first\n');
  r = await ok(dir, { type: 'note', id: 'M-006', text: 'first note' });
  assert.equal(mission(r.state, 'M-006').notes, '2026-11-25: first note\n');
  r = await ok(dir, { type: 'note', id: 'M-006', text: 'later' }, { by: 'test', today: '2026-12-02' });
  assert.equal(mission(r.state, 'M-006').notes, '2026-11-25: first note\n2026-12-02: later\n', 'the day is the injected today');
  r = await ok(dir, { type: 'notes', id: 'M-005', text: '# New\nAll new.\n' });
  assert.deepEqual(r.lines, ['M-005 notes updated']);
  assert.ok((await read(dir, 'missions/M-005/mission.md')).endsWith('---\n# New\nAll new.\n'));
  await refused(dir, { type: 'note', id: 'M-005', text: '  ' }, /needs some text/);
});

test('period: add, set and remove', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'period', id: 'M-013', add: { from: '2026-11-01', to: '2026-11-03' } });
  assert.deepEqual(mission(r.state, 'M-013').periods, [{ from: '2026-11-01', to: '2026-11-03', people: null }]);
  r = await ok(dir, { type: 'period', id: 'M-013', set: { index: 0, from: '2026-11-02', to: '2026-11-04' } });
  assert.deepEqual(mission(r.state, 'M-013').periods, [{ from: '2026-11-02', to: '2026-11-04', people: null }]);
  assert.ok((await read(dir, 'missions/M-013/mission.md')).includes('\nperiods: 2026-11-02..2026-11-04\n'));
  r = await ok(dir, { type: 'period', id: 'M-013', remove: 0 });
  assert.deepEqual(mission(r.state, 'M-013').periods, []);
  await refused(dir, { type: 'period', id: 'M-013', add: { from: '2026-11-05', to: '2026-11-01' } }, /ends before it starts/);
  await refused(dir, { type: 'period', id: 'M-013', add: { from: '2026-11-31', to: '' } }, /not a real date/);
  await refused(dir, { type: 'period', id: 'M-002', add: { from: '2026-11-20', to: '' } }, /already has an open work period/);
  await refused(dir, { type: 'period', id: 'M-013', remove: 4 }, /no work period number 4/);
});

test('period: an open period is refused on a mission that is not being worked on', async () => {
  const dir = await freshCopy();
  const open = /is not being worked on, so its work period needs an end date/;
  await refused(dir, { type: 'period', id: 'M-012', add: { from: '2026-11-26', to: '' } }, open);
  assert.equal(await read(dir, 'missions/M-012/mission.md'), await read(await freshCopy(), 'missions/M-012/mission.md'));
  // a closed one-day period is fine, and so is reopening it only on a working mission
  let r = await ok(dir, { type: 'period', id: 'M-012', add: { from: '2026-11-26', to: '2026-11-26' } });
  assert.deepEqual(mission(r.state, 'M-012').periods, [{ from: '2026-11-26', to: '2026-11-26', people: null }]);
  await refused(dir, { type: 'period', id: 'M-012', set: { index: 0, to: '' } }, open);
  // closing the open period of a working mission, then adding a closed one, stays allowed
  r = await ok(dir, { type: 'period', id: 'M-002', add: { from: '2026-11-26', to: '2026-11-26' } });
  assert.equal(mission(r.state, 'M-002').periods.length, 3);
  // a status change and a period in one group: working opens its own period, a second open one is refused
  await refused(dir, [{ type: 'set', id: 'M-013', field: 'status', value: 'working' }, { type: 'period', id: 'M-013', add: { from: '2026-11-26', to: '' } }], /already has an open work period/);
});

test('link: add and remove', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'link', id: 'M-003', add: { name: 'Budget sheet', target: '\\\\share\\budget.xlsx' } });
  assert.deepEqual(r.lines, ['M-003 link added: Budget sheet']);
  const text = await read(dir, 'missions/M-003/mission.md');
  assert.ok(text.includes('link: Mission folder | \\\\share\\missions\\M-003\nlink: Budget sheet | \\\\share\\budget.xlsx\n---\n'));
  assert.equal(mission(r.state, 'M-003').links.length, 3);
  r = await ok(dir, { type: 'link', id: 'M-003', remove: 0 });
  assert.deepEqual(r.lines, ["M-003 link removed: Last year's submission"]);
  assert.deepEqual(mission(r.state, 'M-003').links.map((l) => l.name), ['Mission folder', 'Budget sheet']);
  await refused(dir, { type: 'link', id: 'M-003', add: { name: 'x', target: '' } }, /needs a target/);
  await refused(dir, { type: 'link', id: 'M-003', remove: 7 }, /no link number 7/);
});

test('mail: add creates a file, remove deletes it', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'mail', id: 'M-006', add: { subject: 'Capacity: first draft', from: 'Product', date: '2026-11-24', body: 'Here is the draft.\n' } });
  assert.deepEqual(r.lines, ['M-006 mail added: Capacity: first draft']);
  const rel = 'missions/M-006/mails/2026-11-24-capacity-first-draft.md';
  assert.equal(await read(dir, rel), '---\nsubject: Capacity: first draft\nfrom: Product\ndate: 2026-11-24\n---\nHere is the draft.\n');
  assert.deepEqual(mission(r.state, 'M-006').mails, [{ name: '2026-11-24-capacity-first-draft.md', subject: 'Capacity: first draft', from: 'Product', date: '2026-11-24', file: '', body: 'Here is the draft.\n' }]);
  r = await ok(dir, { type: 'mail', id: 'M-006', add: { subject: 'Capacity: first draft', from: 'Product', date: '2026-11-24', body: 'Again.' } });
  assert.ok(await exists(dir, 'missions/M-006/mails/2026-11-24-capacity-first-draft-2.md'));
  r = await ok(dir, { type: 'mail', id: 'M-006', remove: '2026-11-24-capacity-first-draft.md' });
  assert.deepEqual(r.lines, ['M-006 mail removed: Capacity: first draft']);
  assert.equal(await exists(dir, rel), false);
  await refused(dir, { type: 'mail', id: 'M-006', remove: '../../order.txt' }, /not a mail file name/);
  await refused(dir, { type: 'mail', id: 'M-006', remove: 'nothing.md' }, /has no mail nothing\.md/);
  await refused(dir, { type: 'mail', id: 'M-006', add: { subject: 'x', date: '2026-13-01' } }, /not a real date/);
});

test('new: creates a mission last in importance, status start unless given', async () => {
  const dir = await freshCopy();
  const r = await ok(dir, { type: 'new', title: 'Clean the wiki' });
  assert.deepEqual(r.lines, ['M-016 new: Clean the wiki']);
  assert.deepEqual(r.created, ['M-016']);
  assert.equal(r.state.order.at(-1), 'M-016');
  assert.equal((await order(dir)).at(-1), 'M-016');
  const m = mission(r.state, 'M-016');
  assert.equal(m.status, 'start');
  assert.equal(m.length, 'short');
  assert.equal(m.created, TODAY);
  const w = await ok(dir, { type: 'new', title: 'Rewrite the importer', length: 'long', status: 'working', people: ['Noa'], due: '2027-01-10' });
  const m2 = mission(w.state, 'M-017');
  assert.equal(m2.length, 'long');
  assert.deepEqual(m2.periods, [{ from: TODAY, to: '', people: ['Noa'] }]);
  assert.deepEqual(m2.people, ['Noa']);
  assert.deepEqual(w.lines, ['M-017 new: Rewrite the importer', `M-017 work started ${TODAY}`]);
  await refused(dir, { type: 'new', title: '' }, /needs a title/);
});

test('new: next number after the highest even when it is done, and never reused', async () => {
  const dir = await freshCopy();
  const before = await readState(dir);
  assert.equal(mission(before, 'M-015').status, 'done');
  const two = await ok(dir, [{ type: 'new', title: 'One' }, { type: 'new', title: 'Two' }]);
  assert.deepEqual(two.created, ['M-016', 'M-017']);
  const { undoLast } = await import('../lib/store.mjs');
  assert.equal((await undoLast(dir, opts)).ok, true);
  assert.equal(await exists(dir, 'missions/M-016'), false);
  const again = await ok(dir, { type: 'new', title: 'Three' });
  assert.deepEqual(again.created, ['M-018']);
});

test('status rules: working opens and closes periods on the injected date', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'set', id: 'M-001', field: 'status', value: 'working' }, { today: '2026-11-20' });
  assert.deepEqual(r.lines, ['M-001 status: Can start → Being worked on', 'M-001 work started 2026-11-20']);
  assert.deepEqual(mission(r.state, 'M-001').periods, [{ from: '2026-11-20', to: '', people: ['Noa'] }]);
  r = await ok(dir, { type: 'set', id: 'M-001', field: 'status', value: 'blocked' }, { today: '2026-11-25' });
  assert.deepEqual(r.lines, ['M-001 status: Being worked on → Blocked on someone', 'M-001 work paused 2026-11-25', 'M-001 blocked from 2026-11-25']);
  assert.deepEqual(mission(r.state, 'M-001').periods, [{ from: '2026-11-20', to: '2026-11-25', people: ['Noa'] }]);
  r = await ok(dir, { type: 'set', id: 'M-001', field: 'status', value: 'working' }, { today: '2026-11-27' });
  assert.deepEqual(mission(r.state, 'M-001').periods, [{ from: '2026-11-20', to: '2026-11-25', people: ['Noa'] }, { from: '2026-11-27', to: '', people: ['Noa'] }]);
  assert.ok((await read(dir, 'missions/M-001/mission.md')).includes('\nperiods: 2026-11-20..2026-11-25 (Noa), 2026-11-27.. (Noa)\nblocked: 2026-11-25..2026-11-27\n'));
  // Already open: entering working again does not open a second one.
  r = await ok(dir, { type: 'set', id: 'M-002', field: 'status', value: 'working' });
  assert.deepEqual(r.lines, []);
  // A clock function works as well as a date.
  r = await ok(dir, { type: 'set', id: 'M-002', field: 'status', value: 'partial' }, { now: () => new Date(2026, 11, 2, 9, 0) });
  assert.deepEqual(mission(r.state, 'M-002').periods, [{ from: '2026-10-12', to: '2026-11-08', people: ['Amir'] }, { from: '2026-11-09', to: '2026-12-02', people: ['Amir', 'Noa'] }]);
});

test('status rules: done leaves the order, reopening puts it last', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'set', id: 'M-014', field: 'status', value: 'done' });
  assert.deepEqual(r.lines, ['M-014 status: Being worked on → Done', `M-014 work ended ${TODAY}`]);
  assert.equal((await order(dir)).includes('M-014'), false);
  assert.equal(r.state.order.includes('M-014'), false);
  r = await ok(dir, { type: 'set', id: 'M-015', field: 'status', value: 'start' });
  assert.equal((await order(dir)).at(-1), 'M-015');
  assert.equal(r.state.order.at(-1), 'M-015');
  assert.deepEqual(mission(r.state, 'M-015').periods, [{ from: '2026-11-04', to: '2026-11-06', people: ['Amir'] }]);
});

test('order.txt forgiveness: missing, unknown, done, blank and duplicate lines', async () => {
  const dir = await freshCopy();
  await write(dir, 'order.txt', 'M-003\n\n  m9  \nM-099\nM-015\nM-003\nM-1\n\n');
  const s = await readState(dir);
  const rest = ['M-002', 'M-004', 'M-005', 'M-006', 'M-007', 'M-008', 'M-010', 'M-011', 'M-012', 'M-013', 'M-014'];
  assert.deepEqual(s.order, ['M-003', 'M-009', 'M-001', ...rest]);
  // Reading does not touch the file; the next order change writes a clean one.
  assert.equal(await read(dir, 'order.txt'), 'M-003\n\n  m9  \nM-099\nM-015\nM-003\nM-1\n\n');
  await ok(dir, { type: 'move', id: 'M-001', where: 'above', other: 'M-003' });
  assert.equal(await read(dir, 'order.txt'), ['M-001', 'M-003', 'M-009', ...rest].join('\n') + '\n');
});

test('order.txt missing: open missions by id, and CRLF kept when found', async () => {
  const dir = await freshCopy();
  const { rm } = await import('node:fs/promises');
  await rm((await import('./helpers.mjs')).file(dir, 'order.txt'));
  const s = await readState(dir);
  assert.deepEqual(s.order, [...SAMPLE_ORDER].sort());
  await write(dir, 'order.txt', SAMPLE_ORDER.join('\r\n') + '\r\n');
  await ok(dir, { type: 'rank', id: 'M-013', to: 'top' });
  assert.equal(await read(dir, 'order.txt'), ['M-013', ...SAMPLE_ORDER.slice(0, -1)].join('\r\n') + '\r\n');
});

test('remove also takes {index} or {name} objects', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'link', id: 'M-003', remove: { index: 1 } });
  assert.deepEqual(r.lines, ['M-003 link removed: Mission folder']);
  r = await ok(dir, { type: 'period', id: 'M-007', remove: { index: 0 } });
  assert.deepEqual(r.state.missions.find((m) => m.id === 'M-007').periods, [{ from: '2026-10-20', to: '2026-10-31', people: ['Amir'] }]);
  r = await ok(dir, { type: 'mail', id: 'M-012', remove: { name: '2026-11-12-device-budget-q1' } });
  assert.deepEqual(r.lines, ['M-012 mail removed: Device budget Q1']);
});

test('ids are read forgivingly in change objects', async () => {
  const dir = await freshCopy();
  const r = await ok(dir, { type: 'move', id: 'm13', where: 'above', other: 'M 9' });
  assert.deepEqual(r.lines, ['M-013 move above M-009']);
  await refused(dir, { type: 'move', id: 'thirteen', where: 'above', other: 'M-009' }, /not a mission id/);
});

test('notes with expect: matching saves; differing is refused with a code and the current notes, writing nothing', async () => {
  const dir = await freshCopy();
  const rel = 'missions/M-005/mission.md';
  const current = mission((await readState(dir)), 'M-005').notes;
  let r = await ok(dir, { type: 'notes', id: 'M-005', text: 'Mine.\n', expect: current });
  assert.deepEqual(r.lines, ['M-005 notes updated']);

  const fileBefore = await read(dir, rel), logBefore = (await logEntries(dir)).length;
  r = await refused(dir, { type: 'notes', id: 'M-005', text: 'Other.\n', expect: current }, /changed by someone else/);
  assert.equal(r.code, 'notes-changed');
  assert.equal(r.notes, 'Mine.\n');
  assert.equal(await read(dir, rel), fileBefore);
  assert.equal((await logEntries(dir)).length, logBefore);
});

test('notes with expect: CRLF file against an LF expect, and trailing whitespace, are not a difference', async () => {
  const dir = await freshCopy();
  const rel = 'missions/M-005/mission.md';
  const text = (await read(dir, rel)).replace(/\r?\n/g, '\r\n');
  await write(dir, rel, text);
  const state = await readState(dir);
  const notesLf = mission(state, 'M-005').notes.replace(/\r\n/g, '\n');
  const r = await ok(dir, { type: 'notes', id: 'M-005', text: 'New text\n', expect: notesLf.replace(/\s+$/, '') });
  assert.deepEqual(r.lines, ['M-005 notes updated']);
  assert.ok((await read(dir, rel)).endsWith('New text\r\n'));
});

test('notes without expect behaves as before', async () => {
  const dir = await freshCopy();
  await ok(dir, { type: 'note', id: 'M-005', text: 'agent line' });
  const r = await ok(dir, { type: 'notes', id: 'M-005', text: 'Whole new\n' });
  assert.deepEqual(r.lines, ['M-005 notes updated']);
  assert.equal(r.code, undefined);
});

test('link remove by name or target; refusals for none and several', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'link', id: 'M-003', remove: 'mission FOLDER' });
  assert.deepEqual(r.lines, ['M-003 link removed: Mission folder']);
  r = await ok(dir, { type: 'link', id: 'M-003', remove: 'https://intranet.example/audit/2025' });
  assert.deepEqual(mission(r.state, 'M-003').links, []);
  await refused(dir, { type: 'link', id: 'M-003', remove: 'Budget' }, /no link named "budget"/);
  await ok(dir, [{ type: 'link', id: 'M-006', add: { name: 'Sheet', target: 'a' } }, { type: 'link', id: 'M-006', add: { name: 'sheet', target: 'b' } }]);
  await refused(dir, { type: 'link', id: 'M-006', remove: 'Sheet' }, /2 links named "sheet"; remove one by its number/);
});

test('notes find and replace: one place only, empty replace deletes, line endings kept', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'notes', id: 'M-003', find: 'She said end of next week.', replace: 'She is out till Monday.' });
  assert.deepEqual(r.lines, ['M-003 notes: She said end of next week. → She is out till Monday.']);
  const notes = mission(r.state, 'M-003').notes;
  assert.match(notes, /waiting on Dana\. She is out till Monday\.\n/);
  assert.doesNotMatch(notes, /end of next week/);
  r = await ok(dir, { type: 'notes', id: 'M-003', find: ' She is out till Monday.', replace: '' });
  assert.match(r.lines[0], /→ removed$/);
  assert.match(mission(r.state, 'M-003').notes, /- Section 4 is waiting on Dana\.\n/);
  await refused(dir, { type: 'notes', id: 'M-003', find: 'not in there', replace: 'x' }, /do not contain "not in there"/);
  await refused(dir, { type: 'notes', id: 'M-003', find: 'Section 4', replace: 'x' }, /more than once/);
  await refused(dir, { type: 'notes', id: 'M-003', find: '  ', replace: 'x' }, /which text/);
  const before = await read(dir, 'missions/M-003/mission.md');
  await write(dir, 'missions/M-003/mission.md', before.replace(/\n/g, '\r\n'));
  await ok(dir, { type: 'notes', id: 'M-003', find: 'Amir.\n- Section 4 is waiting', replace: 'Amir.\n- Section 4 waits' });
  const after = await read(dir, 'missions/M-003/mission.md');
  assert.match(after, /Amir\.\r\n- Section 4 waits/);
  assert.doesNotMatch(after, /[^\r]\n/);
});

test('mail remove takes the name of the original too', async () => {
  const dir = await freshCopy();
  const r = await ok(dir, { type: 'mail', id: 'M-003', remove: '2026-11-09-questionnaire.eml' });
  assert.deepEqual(r.lines, ['M-003 mail removed: Audit 2026: questionnaire attached']);
  assert.equal(await exists(dir, 'missions/M-003/mails/2026-11-09-questionnaire.md'), false);
  assert.equal(await exists(dir, 'missions/M-003/mails/2026-11-09-questionnaire.eml'), true);
  await ok(dir, { type: 'mail', id: 'M-003', remove: '2026-11-12-audit-scope' });
  await refused(dir, { type: 'mail', id: 'M-003', remove: 'other.msg' }, /has no mail other\.msg\.md/);
});

test('rank up and down: by places, stopping at the ends; refusals', async () => {
  const dir = await freshCopy();
  let r = await ok(dir, { type: 'rank', id: 'M-003', up: 1 });
  assert.deepEqual(r.lines, ['M-003 up 1']);
  assert.deepEqual((await order(dir)).slice(0, 3), ['M-009', 'M-003', 'M-001']);
  r = await ok(dir, { type: 'rank', id: 'M-003', up: 5 });
  assert.deepEqual(r.lines, ['M-003 up 1']);
  assert.equal((await order(dir))[0], 'M-003');
  r = await ok(dir, { type: 'rank', id: 'M-003', up: 1 });
  assert.deepEqual(r.lines, []);
  r = await ok(dir, { type: 'rank', id: 'M-003', down: 2 });
  assert.deepEqual(r.lines, ['M-003 down 2']);
  assert.equal((await order(dir))[2], 'M-003');
  r = await ok(dir, { type: 'rank', id: 'M-003', down: 99 });
  assert.equal((await order(dir)).at(-1), 'M-003');
  await refused(dir, { type: 'rank', id: 'M-003', up: 0 }, /not a number of places/);
  await refused(dir, { type: 'rank', id: 'M-003', up: 1, down: 1 }, /not both/);
  await refused(dir, { type: 'rank', id: 'M-015', up: 1 }, /is done/);
});
