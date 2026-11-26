import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChangeLine, parseChangeText } from '../lib/changes.mjs';
import { readState } from '../lib/store.mjs';
import { SAMPLE } from './helpers.mjs';

const one = (line, state) => {
  const r = parseChangeLine(line, state);
  assert.equal(r.ok, true, `${line}: ${r.error}`);
  return r.changes;
};
const strip = (cs) => cs.map(({ type, ...rest }) => ({ type, ...rest }));

test('every change line in DESIGN.md parses to the right change', () => {
  const cases = [
    ['M-013 above M-009', [{ type: 'move', id: 'M-013', where: 'above', other: 'M-009' }]],
    ['M-013 below M-009', [{ type: 'move', id: 'M-013', where: 'below', other: 'M-009' }]],
    ['M-013 move above M-009', [{ type: 'move', id: 'M-013', where: 'above', other: 'M-009' }]],
    ['M-010 to top', [{ type: 'rank', id: 'M-010', to: 'top' }]],
    ['M-010 to bottom', [{ type: 'rank', id: 'M-010', to: 'bottom' }]],
    ['M-010 rank 3', [{ type: 'rank', id: 'M-010', to: 3 }]],
    ['M-010 up 2', [{ type: 'rank', id: 'M-010', up: 2 }]],
    ['M-010 higher', [{ type: 'rank', id: 'M-010', up: 1 }]],
    ['M-010 down 1', [{ type: 'rank', id: 'M-010', down: 1 }]],
    ['M-010 lower', [{ type: 'rank', id: 'M-010', down: 1 }]],
    ['M-013 more important than M-009', [{ type: 'move', id: 'M-013', where: 'above', other: 'M-009' }]],
    ['M-013 less important than M-009', [{ type: 'move', id: 'M-013', where: 'below', other: 'M-009' }]],
    ['M-008 can start', [{ type: 'set', id: 'M-008', field: 'status', value: 'start' }]],
    ['M-008 status: blocked', [{ type: 'set', id: 'M-008', field: 'status', value: 'blocked' }]],
    ['M-008 done', [{ type: 'set', id: 'M-008', field: 'status', value: 'done' }]],
    ['M-008 status: blocked -> can start', [{ type: 'set', id: 'M-008', field: 'status', value: 'start', expect: 'blocked' }]],
    ['M-006 length: long', [{ type: 'set', id: 'M-006', field: 'length', value: 'long' }]],
    ['M-006 medium', [{ type: 'set', id: 'M-006', field: 'length', value: 'medium' }]],
    ['M-006 due 2026-12-20', [{ type: 'set', id: 'M-006', field: 'due', value: '2026-12-20' }]],
    ['M-006 due: none', [{ type: 'set', id: 'M-006', field: 'due', value: '' }]],
    ['M-006 waiting on: Dana in Legal', [{ type: 'set', id: 'M-006', field: 'waiting', value: 'Dana in Legal' }]],
    ['M-006 title: Plan capacity for Q1', [{ type: 'set', id: 'M-006', field: 'title', value: 'Plan capacity for Q1' }]],
    ['M-006 partners: Product, Finance', [{ type: 'set', id: 'M-006', field: 'partners', value: 'Product, Finance' }]],
    ['M-006 note: talk to Dana first', [{ type: 'note', id: 'M-006', text: 'talk to Dana first' }]],
    ['M-011 add Noa', [{ type: 'person', id: 'M-011', add: 'Noa' }]],
    ['M-011 add Noa and Amir', [{ type: 'person', id: 'M-011', add: 'Noa' }, { type: 'person', id: 'M-011', add: 'Amir' }]],
    ['M-011 remove Noa', [{ type: 'person', id: 'M-011', remove: 'Noa' }]],
    ['M-006 link: Budget sheet | \\\\share\\budget.xlsx', [{ type: 'link', id: 'M-006', add: { name: 'Budget sheet', target: '\\\\share\\budget.xlsx' } }]],
    ['M-006 link remove: Budget sheet', [{ type: 'link', id: 'M-006', remove: 'Budget sheet' }]],
    ['M-006 link remove: 0', [{ type: 'link', id: 'M-006', remove: 0 }]],
    ['M-006 period add: 2026-11-10..2026-11-18', [{ type: 'period', id: 'M-006', add: { from: '2026-11-10', to: '2026-11-18' } }]],
    ['M-006 period add: 2026-11-25..', [{ type: 'period', id: 'M-006', add: { from: '2026-11-25', to: '' } }]],
    ['M-006 period 0: 2026-11-10..2026-11-20', [{ type: 'period', id: 'M-006', set: { index: 0, from: '2026-11-10', to: '2026-11-20' } }]],
    ['M-006 period remove: 0', [{ type: 'period', id: 'M-006', remove: 0 }]],
    ['M-006 mail: Budget approved | Yael | 2026-11-20 | Finance approved the full amount.', [{ type: 'mail', id: 'M-006', add: { subject: 'Budget approved', from: 'Yael', date: '2026-11-20', body: 'Finance approved the full amount.\n' } }]],
    ['M-006 mail remove: 2026-11-20-budget-approved.md', [{ type: 'mail', id: 'M-006', remove: '2026-11-20-budget-approved.md' }]],
    ['M-006 attach: C:\\Users\\me\\Downloads\\Budget approved.msg', [{ type: 'attach', id: 'M-006', path: 'C:\\Users\\me\\Downloads\\Budget approved.msg', name: 'Budget approved.msg' }]],
    ['M-006 notes replace: Only this text stays in the notes.', [{ type: 'notes', id: 'M-006', text: 'Only this text stays in the notes.\n' }]],
    ['M-006 note edit: Dana is out => Dana is back', [{ type: 'notes', id: 'M-006', find: 'Dana is out', replace: 'Dana is back' }]],
    ['new: Clean the wiki', [{ type: 'new', title: 'Clean the wiki' }]],
    ['new long: Rewrite the importer', [{ type: 'new', title: 'Rewrite the importer', length: 'long' }]],
  ];
  for (const [line, want] of cases) assert.deepEqual(strip(one(line)), want, line);
});

test('every status word in DESIGN.md is understood', () => {
  const words = {
    start: ['can start', 'ready', 'not started', 'unblocked'],
    working: ['working', 'being worked on', 'in progress', 'started'],
    partial: ['partly done', 'partial', 'parked', 'paused'],
    blocked: ['blocked', 'waiting'],
    done: ['done', 'finished', 'closed'],
  };
  for (const [key, list] of Object.entries(words)) {
    for (const w of list) {
      assert.deepEqual(one(`M-008 ${w}`), [{ type: 'set', id: 'M-008', field: 'status', value: key }], w);
      assert.equal(one(`M-008 status: ${w.toUpperCase()}`)[0].value, key, 'status: ' + w);
    }
  }
});

test('forgiving about case, id spelling and a trailing comma or full stop', () => {
  const want = [{ type: 'set', id: 'M-013', field: 'status', value: 'start' }];
  for (const line of ['m13 can start', 'M 13 can start', 'M-13 can start', 'M-013 can start,', 'M-013 Can Start.', 'm-0013 CAN START', '  M13 can start ;']) {
    assert.deepEqual(one(line), want, line);
  }
  assert.deepEqual(one('m13 above m9'), [{ type: 'move', id: 'M-013', where: 'above', other: 'M-009' }]);
  assert.deepEqual(one('M 10 TO TOP.'), [{ type: 'rank', id: 'M-010', to: 'top' }]);
  assert.deepEqual(one('M-011 add Noa,'), [{ type: 'person', id: 'M-011', add: 'Noa' }]);
  assert.deepEqual(one('M-011 add Noa, Amir'), [{ type: 'person', id: 'M-011', add: 'Noa' }, { type: 'person', id: 'M-011', add: 'Amir' }]);
  // Free text is kept exactly as typed: only commands forgive a trailing comma or full stop.
  assert.deepEqual(one('New: Clean the wiki.'), [{ type: 'new', title: 'Clean the wiki.' }]);
  assert.deepEqual(one('M-004 note: Laptop is ordered.'), [{ type: 'note', id: 'M-004', text: 'Laptop is ordered.' }]);
  assert.deepEqual(one('M-004 title: Onboard Dana, the new hire.'), [{ type: 'set', id: 'M-004', field: 'title', value: 'Onboard Dana, the new hire.' }]);
});

test('canonical log lines read back as the same change', () => {
  assert.deepEqual(one('M-013 status: Can start → Blocked on someone'), [{ type: 'set', id: 'M-013', field: 'status', value: 'blocked', expect: 'start' }]);
  assert.deepEqual(one('M-013 move above M-008'), [{ type: 'move', id: 'M-013', where: 'above', other: 'M-008' }]);
  assert.deepEqual(one('M-011 who+: Noa'), [{ type: 'person', id: 'M-011', add: 'Noa' }]);
  assert.deepEqual(one('M-011 who-: Noa'), [{ type: 'person', id: 'M-011', remove: 'Noa' }]);
  assert.deepEqual(one('M-006 note+: talk to Dana first'), [{ type: 'note', id: 'M-006', text: 'talk to Dana first' }]);
});

test('text after the subject is taken as written, ids inside it are not subjects', () => {
  assert.deepEqual(one('M-006 note: ask Noa about M-009 first'), [{ type: 'note', id: 'M-006', text: 'ask Noa about M-009 first' }]);
  assert.deepEqual(one('M-006 title: Merge M-2 and M-3 reports'), [{ type: 'set', id: 'M-006', field: 'title', value: 'Merge M-2 and M-3 reports' }]);
});

test('lines that cannot be understood return an error with examples', () => {
  for (const line of ['', 'hello there', 'M-006 make it nicer', 'M-006 status: sleepy', 'M-006 due 2026-02-30', 'M-006 due tomorrow']) {
    const r = parseChangeLine(line);
    assert.equal(r.ok, false, line);
    assert.equal(typeof r.error, 'string');
    assert.ok(r.error.length > 10, line);
  }
  assert.match(parseChangeLine('M-006 make it nicer').error, /M-013 above M-009/);
  assert.match(parseChangeLine('hello there').error, /M-013 above M-009/);
});

test('with a state, unknown missions are refused by name', async () => {
  const state = await readState(SAMPLE);
  assert.equal(parseChangeLine('M-099 done', state).error, 'There is no mission M-099.');
  assert.equal(parseChangeLine('M-013 above M-099', state).error, 'There is no mission M-099.');
  assert.equal(parseChangeLine('M-013 above M-009', state).ok, true);
});

test('several lines parse into one group, and one bad line refuses the group', () => {
  const r = parseChangeText('M-013 above M-009\n\nM-011 add Noa and Amir\r\nM-008 done');
  assert.equal(r.ok, true);
  assert.equal(r.changes.length, 4);
  const bad = parseChangeText('M-013 above M-009\nM-008 fly away');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /^Line 2/);
});

test('the new kinds of line: aliases, a mail with only a subject, deleting by edit, and refusals', () => {
  assert.deepEqual(one('M-006 remove link: Budget sheet'), [{ type: 'link', id: 'M-006', remove: 'Budget sheet' }]);
  assert.deepEqual(one('M-006 add period: 2026-11-25..'), [{ type: 'period', id: 'M-006', add: { from: '2026-11-25', to: '' } }]);
  assert.deepEqual(one('M-006 remove period 1'), [{ type: 'period', id: 'M-006', remove: 1 }]);
  assert.deepEqual(one('M-006 remove mail: old.md'), [{ type: 'mail', id: 'M-006', remove: 'old.md' }]);
  assert.deepEqual(one('M-006 mail: Only a subject'), [{ type: 'mail', id: 'M-006', add: { subject: 'Only a subject', from: '', date: '', body: '' } }]);
  assert.equal(one('M-006 mail: S | F | 2026-11-20 | a | b')[0].add.body, 'a | b\n');
  assert.deepEqual(one('M-006 note edit: Dana is out =>'), [{ type: 'notes', id: 'M-006', find: 'Dana is out', replace: '' }]);
  assert.equal(one('M-006 note edit: a -> b => c => d')[0].find, 'a -> b');
  assert.equal(one('M-006 note edit: a -> b => c => d')[0].replace, 'c => d');
  assert.equal(one('M-006 attach: "C:\\x\\Reply.msg"')[0].path, 'C:\\x\\Reply.msg');
  for (const [line, re] of [
    ['M-006 note edit: no arrow here', /note edit: old text => new text/],
    ['M-006 period add: 2026-11-10', /from\.\.to/],
    ['M-006 period 0: soon', /from\.\.to/],
    ['M-006 mail: | Yael', /needs a subject/],
  ]) {
    const r = parseChangeLine(line);
    assert.equal(r.ok, false, line);
    assert.match(r.error, re, line);
  }
});

test('relative moves in plain words', () => {
  for (const [line, want] of [
    ['M-003 more important', { up: 1 }], ['M-003 move up 2 places', { up: 2 }], ['M-003 raise by 3', { up: 3 }],
    ['M-003 less urgent', { down: 1 }], ['M-003 down by 2 spots', { down: 2 }], ['M-003 is more urgent than M-001', null],
  ]) {
    const c = one(line)[0];
    if (want) assert.deepEqual(c, { type: 'rank', id: 'M-003', ...want }, line);
    else assert.deepEqual(c, { type: 'move', id: 'M-003', where: 'above', other: 'M-001' }, line);
  }
  assert.deepEqual(one('M-003 up 2'), one('M-003 up 2'));
});

test('plain position phrases place the mission at a position', () => {
  const to = (line, n) => assert.deepEqual(strip(one(line)), [{ type: 'rank', id: 'M-009', to: n }], line);
  const leads = ['', 'is ', 'to ', 'move to ', 'make it ', 'should be ', 'IS '];
  for (const lead of leads) {
    to(`M-009 ${lead}priority 3`, 3);
    to(`M-009 ${lead}priority: 3`, 3);
    to(`M-009 ${lead}importance 3`, 3);
    to(`M-009 ${lead}third priority`, 3);
    to(`M-009 ${lead}third`, 3);
    to(`M-009 ${lead}3rd`, 3);
    to(`M-009 ${lead}#3`, 3);
    to(`M-009 ${lead}number 3`, 3);
    to(`M-009 ${lead}the 3rd most important`, 3);
    to(`M-009 ${lead}second most important`, 2);
    to(`M-009 ${lead}third in importance`, 3);
    to(`M-009 ${lead}top priority`, 'top');
    to(`M-009 ${lead}highest priority`, 'top');
    to(`M-009 ${lead}the most important`, 'top');
    to(`M-009 ${lead}lowest priority`, 'bottom');
    to(`M-009 ${lead}least important`, 'bottom');
    to(`M-009 ${lead}last`, 'bottom');
  }
  to('m-009 IS THIRD PRIORITY.', 3);
  to('M-009 Priority 12', 12);
  const words = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth',
    'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];
  words.forEach((w, i) => to(`M-009 is ${w} priority`, i + 1));
  for (const [s, n] of [['1st', 1], ['2nd', 2], ['3rd', 3], ['4th', 4], ['11th', 11], ['21st', 21], ['22nd', 22], ['103rd', 103]]) to(`M-009 ${s}`, n);
});

test('position phrases do not swallow other commands, and a bare number is not understood', () => {
  const same = (line, change) => assert.deepEqual(strip(one(line)), [change], line);
  same('M-009 title: Third attempt', { type: 'set', id: 'M-009', field: 'title', value: 'Third attempt' });
  same('M-009 title: priority 3', { type: 'set', id: 'M-009', field: 'title', value: 'priority 3' });
  same('M-009 waiting on: third priority', { type: 'set', id: 'M-009', field: 'waiting', value: 'third priority' });
  same('M-006 due 2026-12-20', { type: 'set', id: 'M-006', field: 'due', value: '2026-12-20' });
  same('M-006 note: move it to priority 3', { type: 'note', id: 'M-006', text: 'move it to priority 3' });
  same('M-006 note: it is the third priority', { type: 'note', id: 'M-006', text: 'it is the third priority' });
  same('M-010 rank 3', { type: 'rank', id: 'M-010', to: 3 });
  same('M-010 to top', { type: 'rank', id: 'M-010', to: 'top' });
  for (const bad of ['M-006 second note: talk to Dana', 'M-009 3', 'M-009 priority', 'M-009 priority 0', 'M-009 is 3rd note: x', 'M-009 blah blah']) {
    const r = parseChangeLine(bad);
    assert.equal(r.ok, false, bad);
    assert.match(r.error, /^Not understood: /);
  }
});

test('the "Not understood" hint is short: three examples, one or two lines', () => {
  const r = parseChangeLine('M-009 blah blah');
  assert.equal(r.error.replace('Not understood: "M-009 blah blah". ', '').length < 100, true);
  assert.ok(r.error.includes('M-009 priority 3'));
});
