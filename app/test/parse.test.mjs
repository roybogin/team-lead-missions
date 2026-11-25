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
