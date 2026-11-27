// People: person.md, the person-* changes, their change lines, reserve, and the check.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyChanges, undoLast, readState, checkData } from '../lib/store.mjs';
import { parseChangeLine, parseChangeText } from '../lib/changes.mjs';
import * as F from '../lib/format.mjs';
import { freshCopy, read, write, exists, tree, logEntries, SAMPLE, TODAY } from './helpers.mjs';

const opts = { by: 'test', today: TODAY };
const apply = (dir, changes) => applyChanges(dir, changes, opts);
const person = (state, name) => state.people.find((p) => p.name.toLowerCase() === name.toLowerCase());
const texts = async (dir) => {
  const t = await tree(dir);
  const out = Object.fromEntries(Object.entries(t).filter(([k]) => !k.endsWith('/')).map(([k, v]) => [k, v.text]));
  delete out['changes.jsonl'];
  return out;
};
async function ok(dir, changes) {
  const r = await apply(dir, changes);
  assert.equal(r.ok, true, r.error);
  return r;
}
async function refused(dir, changes, pattern) {
  const before = await texts(dir);
  const r = await apply(dir, changes);
  assert.equal(r.ok, false, 'expected a refusal');
  assert.match(r.error, pattern);
  assert.deepEqual(await texts(dir), before, 'a refusal writes nothing');
}
// Apply, then undo, and check that every file is back as it was.
async function roundTrip(dir, changes) {
  const before = await texts(dir);
  const r = await ok(dir, changes);
  assert.notDeepEqual(await texts(dir), before);
  const u = await undoLast(dir, opts);
  assert.equal(u.ok, true, u.error);
  assert.deepEqual(await texts(dir), before);
  return r;
}

test('sample people: every name, reserve, and a mission with reserve/<name>', async () => {
  const s = await readState(SAMPLE);
  assert.deepEqual(s.people.map((p) => p.name), ['Amir', 'Gil', 'me', 'Noa', 'reserve', 'Yael']);
  assert.equal(person(s, 'Dana'), undefined, 'Dana stays a partner in Legal');
  const amir = person(s, 'Amir');
  assert.equal(amir.folder, 'amir');
  assert.deepEqual(amir.away[1], { from: '2026-12-20', to: '2027-01-03', reason: 'vacation', idx: 1 });
  assert.deepEqual(amir.next, [{ id: 'M-013', from: '2027-01-04', idx: 0 }]);
  assert.deepEqual(amir.goals, [{ text: 'Run the schema review on his own', by: '2027-03-31', idx: 0 }]);
  assert.deepEqual(amir.events, [{ from: '2026-12-14', to: '2026-12-16', text: 'Kubernetes course', idx: 0 }]);
  assert.deepEqual(person(s, 'me').next, [{ id: 'M-010', from: '', idx: 0 }]);
  assert.equal(person(s, 'reserve').away.length, 0);
  assert.deepEqual(s.missions.find((m) => m.id === 'M-005').people, ['Yael', 'reserve/Yossi']);
  const names = new Set(s.missions.flatMap((m) => m.people).filter((n) => !n.startsWith('reserve/')));
  for (const n of names) assert.ok(person(s, n), `${n} has a person file`);
  assert.deepEqual(await checkData(SAMPLE), { ok: true, problems: [], warnings: [] });
});

test('person.md: unknown keys, CRLF, notes and a BOM survive; new lines go in the usual place', async () => {
  const dir = await freshCopy();
  const rel = 'people/noa/person.md';
  const hand = ['---', 'name:  Noa', 'colour: green', 'away: 2026-12-01..2026-12-03 | reserve duty', 'created: 2026-10-01', '---', 'Notes', '---', 'name: not a header', ''].join('\r\n');
  await write(dir, rel, '﻿' + hand);
  const s = await readState(dir);
  assert.equal(person(s, 'Noa').notes, 'Notes\r\n---\r\nname: not a header\r\n');
  await ok(dir, { type: 'person-entry', name: 'noa', kind: 'goal', add: { text: 'Mentor Yael', by: '2027-01-31' } });
  await ok(dir, { type: 'person-entry', name: 'noa', kind: 'away', add: { from: '2026-12-20', to: '2026-12-24', reason: 'vacation' } });
  const text = await read(dir, rel);
  assert.ok(text.startsWith('﻿---\r\n'));
  assert.equal(text.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF');
  assert.deepEqual(text.split('\r\n').slice(1, 8), ['name:  Noa', 'colour: green', 'away: 2026-12-01..2026-12-03 | reserve duty', 'away: 2026-12-20..2026-12-24 | vacation', 'goal: Mentor Yael | 2027-01-31', 'created: 2026-10-01', '---']);
});

test('person-new: file, folder, log line, and undo removes the folder', async () => {
  const dir = await freshCopy();
  const before = await texts(dir);
  const r = await ok(dir, { type: 'person-new', name: 'Rina Cohen' });
  assert.deepEqual(r.lines, ['person+: Rina Cohen']);
  assert.equal(await read(dir, 'people/rina-cohen/person.md'), '---\nname: Rina Cohen\ncreated: 2026-11-25\n---\n');
  assert.equal(person(r.state, 'rina cohen').folder, 'rina-cohen');
  const log = await logEntries(dir);
  assert.equal(log[0].files['people/rina-cohen/person.md'].before, null);
  const u = await undoLast(dir, opts);
  assert.equal(u.ok, true, u.error);
  assert.equal(await exists(dir, 'people/rina-cohen'), false);
  assert.deepEqual(await texts(dir), before);
});

test('person-new: a clash in the folder gets a suffix; names that are taken or not allowed are refused', async () => {
  const dir = await freshCopy();
  await ok(dir, { type: 'person-new', name: 'Noa!' });
  assert.ok(await exists(dir, 'people/noa-2/person.md'));
  await refused(dir, { type: 'person-new', name: 'NOA' }, /There is already a person Noa/);
  await refused(dir, { type: 'person-new', name: '' }, /needs a name/);
  await refused(dir, { type: 'person-new', name: 'Dana, Noa' }, /contains ","/);
  await refused(dir, { type: 'person-new', name: 'a/b' }, /contains "\/"/);
  await refused(dir, { type: 'person-new', name: 'Dana and Noa' }, /the word "and"/);
  await refused(dir, { type: 'person-new', name: 'Dana Away' }, /"away" is a word/);
  await refused(dir, { type: 'person-new', name: 'M-7' }, /looks like a mission id/);
  await refused(dir, { type: 'person-new', name: 'Reserve' }, /kept for people from outside the team/);
  await refused(dir, [{ type: 'person-new', name: 'Rina' }, { type: 'person-new', name: 'rina' }], /already a person Rina/);
});

test('person-set left: set, expect, clear, and undo', async () => {
  const dir = await freshCopy();
  const r = await roundTrip(dir, { type: 'person-set', name: 'amir', field: 'left', value: '2027-01-31' });
  assert.deepEqual(r.lines, ['Amir left: empty → 2027-01-31']);
  await ok(dir, { type: 'person-set', name: 'Amir', field: 'left', value: '2027-01-31' });
  assert.equal(person(await readState(dir), 'Amir').left, '2027-01-31');
  await refused(dir, { type: 'person-set', name: 'Amir', field: 'left', value: '2027-02-28', expect: '2027-01-01' }, /left is 2027-01-31 now, not 2027-01-01/);
  await refused(dir, { type: 'person-set', name: 'Amir', field: 'left', value: 'soon' }, /not a real date/);
  await refused(dir, { type: 'person-set', name: 'Amir', field: 'created', value: '2026-01-01' }, /cannot be set; use left/);
  const c = await ok(dir, { type: 'person-set', name: 'Amir', field: 'left', value: 'none', expect: '2027-01-31' });
  assert.deepEqual(c.lines, ['Amir left: 2027-01-31 → empty']);
  assert.equal(person(c.state, 'Amir').left, '');
  const same = await ok(dir, { type: 'person-set', name: 'Amir', field: 'left', value: '' });
  assert.deepEqual(same.lines, []);
});

test('entries carry the number of their raw line, so an unreadable line in front never shifts a change', async () => {
  const dir = await freshCopy();
  await write(dir, 'people/noa/person.md', ['---', 'name: Noa', 'away: soon', 'away: 2026-12-01..2026-12-03 | reserve duty', 'away: 2026-12-10..2026-12-11 | vacation', 'next: M-010 | 2026-12-06', '---', ''].join('\n'));
  const s = await readState(dir);
  assert.deepEqual(person(s, 'Noa').away.map((a) => [a.idx, a.from]), [[1, '2026-12-01'], [2, '2026-12-10']]);
  assert.equal(person(s, 'Noa').next[0].idx, 0);
  // the number the board reads off the state is the number `person-entry` counts by
  await ok(dir, { type: 'person-entry', name: 'Noa', kind: 'away', set: { index: 2, from: '2026-12-12', to: '2026-12-13' } });
  const text = await read(dir, 'people/noa/person.md');
  assert.ok(text.includes('away: soon\naway: 2026-12-01..2026-12-03 | reserve duty\naway: 2026-12-12..2026-12-13 | vacation\n'), text);
});

test('person-entry away: add (range, single day, open), set, remove, and undo of each', async () => {
  const dir = await freshCopy();
  let r = await roundTrip(dir, { type: 'person-entry', name: 'Noa', kind: 'away', add: { from: '2026-12-20', to: '2026-12-24', reason: 'vacation' } });
  assert.deepEqual(r.lines, ['Noa away+: 2026-12-20..2026-12-24 (vacation)']);
  r = await roundTrip(dir, { type: 'person-entry', name: 'Noa', kind: 'away', add: { from: '2026-11-27', to: '2026-11-27', reason: 'sick' } });
  assert.deepEqual(r.lines, ['Noa away+: 2026-11-27 (sick)']);
  assert.ok((await read(dir, 'people/noa/person.md')).includes('away: 2026-12-01..2026-12-03 | reserve duty\n'));
  r = await ok(dir, { type: 'person-entry', name: 'Noa', kind: 'away', add: { from: '2026-12-10' } });
  assert.deepEqual(r.lines, ['Noa away+: 2026-12-10..']);
  assert.deepEqual(person(r.state, 'Noa').away[1], { from: '2026-12-10', to: '', reason: '', idx: 1 });
  await undoLast(dir, opts);

  r = await roundTrip(dir, { type: 'person-entry', name: 'Noa', kind: 'away', set: { index: 0, to: '2026-12-05' } });
  assert.deepEqual(r.lines, ['Noa away: 2026-12-01..2026-12-03 (reserve duty) → 2026-12-01..2026-12-05 (reserve duty)']);
  r = await roundTrip(dir, { type: 'person-entry', name: 'Noa', kind: 'away', set: { index: 0, reason: 'course' } });
  assert.deepEqual(r.lines, ['Noa away: 2026-12-01..2026-12-03 (reserve duty) → 2026-12-01..2026-12-03 (course)']);
  r = await roundTrip(dir, { type: 'person-entry', name: 'Noa', kind: 'away', remove: 0 });
  assert.deepEqual(r.lines, ['Noa away-: 2026-12-01..2026-12-03 (reserve duty)']);
  assert.deepEqual((await ok(dir, { type: 'person-entry', name: 'Noa', kind: 'away', set: { index: 0, from: '2026-12-01' } })).lines, []);

  await refused(dir, { type: 'person-entry', name: 'Noa', kind: 'away', add: { from: '2026-12-05', to: '2026-12-01' } }, /ends before it starts/);
  await refused(dir, { type: 'person-entry', name: 'Noa', kind: 'away', add: { from: '2026-13-05' } }, /not a real date/);
  await refused(dir, { type: 'person-entry', name: 'Noa', kind: 'away', add: { to: '2026-12-05' } }, /not a real date/);
  await refused(dir, { type: 'person-entry', name: 'Noa', kind: 'away', remove: 4 }, /Noa has no away number 4; it has 1 \(counted from 0\)/);
  await refused(dir, { type: 'person-entry', name: 'Noa', kind: 'away', remove: 0, add: { from: '2026-12-05' } }, /exactly one of add, set or remove/);
  await refused(dir, { type: 'person-entry', name: 'Noa', kind: 'sick', add: {} }, /needs a kind/);
  await refused(dir, { type: 'person-entry', name: 'Noaa', kind: 'away', add: { from: '2026-12-05' } }, /There is no person Noaa on the team; add them with "person new: Noaa"/);
});

test('person-entry next: add, remove by mission id or index, refusals, and undo', async () => {
  const dir = await freshCopy();
  let r = await roundTrip(dir, { type: 'person-entry', name: 'Yael', kind: 'next', add: { id: 'm13', from: '2027-02-01' } });
  assert.deepEqual(r.lines, ['Yael next+: M-013 (from 2027-02-01)']);
  r = await roundTrip(dir, { type: 'person-entry', name: 'Yael', kind: 'next', add: { id: 'M-013' } });
  assert.deepEqual(r.lines, ['Yael next+: M-013']);
  r = await roundTrip(dir, { type: 'person-entry', name: 'Yael', kind: 'next', remove: 'M-7' });
  assert.deepEqual(r.lines, ['Yael next-: M-007 (from 2027-01-04)']);
  assert.deepEqual(person(r.state, 'Yael').next, []);
  r = await roundTrip(dir, { type: 'person-entry', name: 'Yael', kind: 'next', remove: { index: 0 } });
  r = await roundTrip(dir, { type: 'person-entry', name: 'Yael', kind: 'next', set: { index: 0, from: '2027-03-01' } });
  assert.deepEqual(r.lines, ['Yael next: M-007 (from 2027-01-04) → M-007 (from 2027-03-01)']);
  await refused(dir, { type: 'person-entry', name: 'Yael', kind: 'next', add: { id: 'M-007' } }, /already has M-007 planned/);
  await refused(dir, { type: 'person-entry', name: 'Yael', kind: 'next', add: { id: 'M-015' } }, /M-015 is done; a plan needs an open mission/);
  await refused(dir, { type: 'person-entry', name: 'Yael', kind: 'next', add: { id: 'M-099' } }, /There is no mission M-099/);
  await refused(dir, { type: 'person-entry', name: 'Yael', kind: 'next', add: { id: 'M-013', from: 'Monday' } }, /not a real date/);
  await refused(dir, { type: 'person-entry', name: 'Yael', kind: 'next', remove: 'M-013' }, /Yael has no plan for M-013/);
});

test('person-entry goal and event: add, set, remove, and undo', async () => {
  const dir = await freshCopy();
  let r = await roundTrip(dir, { type: 'person-entry', name: 'me', kind: 'goal', add: { text: 'Learn Rust', by: '2027-06-30' } });
  assert.deepEqual(r.lines, ['me goal+: Learn Rust (by 2027-06-30)']);
  r = await roundTrip(dir, { type: 'person-entry', name: 'me', kind: 'goal', set: { index: 0, by: '' } });
  assert.deepEqual(r.lines, ['me goal: Hand the backlog review to the team (by 2027-01-31) → Hand the backlog review to the team']);
  r = await roundTrip(dir, { type: 'person-entry', name: 'me', kind: 'goal', remove: 0 });
  assert.deepEqual(r.lines, ['me goal-: Hand the backlog review to the team (by 2027-01-31)']);
  await refused(dir, { type: 'person-entry', name: 'me', kind: 'goal', add: { text: 'a | b' } }, /cannot contain "\|"/);
  await refused(dir, { type: 'person-entry', name: 'me', kind: 'goal', add: { text: ' ' } }, /needs some text/);

  r = await roundTrip(dir, { type: 'person-entry', name: 'Amir', kind: 'event', add: { from: '2027-06-30', text: 'contract ends' } });
  assert.deepEqual(r.lines, ['Amir event+: 2027-06-30 (contract ends)']);
  assert.deepEqual(person(r.state, 'Amir').events[1], { from: '2027-06-30', to: '2027-06-30', text: 'contract ends', idx: 1 });
  r = await roundTrip(dir, { type: 'person-entry', name: 'Amir', kind: 'event', set: { index: 0, to: '2026-12-17' } });
  assert.deepEqual(r.lines, ['Amir event: 2026-12-14..2026-12-16 (Kubernetes course) → 2026-12-14..2026-12-17 (Kubernetes course)']);
  r = await roundTrip(dir, { type: 'person-entry', name: 'Amir', kind: 'event', remove: 0 });
  await refused(dir, { type: 'person-entry', name: 'Amir', kind: 'event', add: { from: '2026-12-14', to: '2026-12-10', text: 'x' } }, /ends before it starts/);
  await refused(dir, { type: 'person-entry', name: 'Amir', kind: 'event', add: { from: '2026-12-14' } }, /needs some text/);
});

test('person-note and person-notes: append, replace with expect, edit one place, and undo', async () => {
  const dir = await freshCopy();
  let r = await roundTrip(dir, { type: 'person-note', name: 'noa', text: 'asked about the course\nsecond line' });
  assert.deepEqual(r.lines, ['Noa note+: 2026-11-25: asked about the course']);
  r = await ok(dir, { type: 'person-note', name: 'noa', text: 'asked about the course' });
  assert.equal(person(r.state, 'Noa').notes, 'Prefers to pair on the hard parts.\n2026-11-25: asked about the course\n');
  r = await roundTrip(dir, { type: 'person-notes', name: 'noa', find: 'hard parts', replace: 'tricky parts' });
  assert.deepEqual(r.lines, ['Noa notes: hard parts → tricky parts']);
  r = await roundTrip(dir, { type: 'person-notes', name: 'noa', text: 'Fresh notes\n', expect: person(await readState(dir), 'Noa').notes });
  assert.deepEqual(r.lines, ['Noa notes updated']);
  const stale = await apply(dir, { type: 'person-notes', name: 'noa', text: 'x', expect: 'old' });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'notes-changed');
  assert.match(stale.notes, /Prefers to pair/);
  await refused(dir, { type: 'person-notes', name: 'noa', find: 'nowhere', replace: 'x' }, /do not contain "nowhere"/);
  await refused(dir, { type: 'person-note', name: 'noa', text: '  ' }, /needs some text/);
  r = await ok(dir, { type: 'person-note', name: 'reserve', text: 'Outside people.' });
  assert.deepEqual(r.lines, ['reserve note+: 2026-11-25: Outside people.']);
});

test('the mission person add refuses names with no person file and people who have left', async () => {
  const dir = await freshCopy();
  await refused(dir, { type: 'person', id: 'M-010', add: 'Dnaa' }, /There is no person Dnaa on the team; add them with "person new: Dnaa"\./);
  await refused(dir, { type: 'new', title: 'x', people: ['Dnaa'] }, /There is no person Dnaa/);
  // the name is written as the person file spells it
  const r = await roundTrip(dir, { type: 'person', id: 'M-010', add: 'noa' });
  assert.deepEqual(r.lines, ['M-010 who+: Noa', 'Noa next-: M-010 (from 2026-12-06) (now on it)']);
  assert.deepEqual(person(r.state, 'Noa').name, 'Noa');
  await ok(dir, { type: 'person-set', name: 'Yael', field: 'left', value: '2026-11-24' });
  await refused(dir, { type: 'person', id: 'M-010', add: 'Yael' }, /Yael left the team on 2026-11-24/);
  // still on the team on the last day, and after a future left date
  await ok(dir, { type: 'person-set', name: 'Yael', field: 'left', value: TODAY });
  await ok(dir, { type: 'person', id: 'M-010', add: 'Yael' });
  // names already in a file are carried along: removing a departed person works
  await ok(dir, { type: 'person-set', name: 'Yael', field: 'left', value: '2026-11-01' });
  await ok(dir, { type: 'person', id: 'M-010', remove: 'Yael' });
  // a person created earlier in the same group can be added
  const g = await roundTrip(dir, [{ type: 'person-new', name: 'Rina' }, { type: 'person', id: 'M-013', add: 'rina' }]);
  assert.deepEqual(g.lines, ['person+: Rina', 'M-013 who+: Rina']);
  const n = await roundTrip(dir, { type: 'new', title: 'With people', people: ['me', 'Amir'] });
  assert.deepEqual(n.lines, ['M-022 new: With people']);
});

test('reserve/<name>: the reserve person is created in the same group the first time, and undo removes it', async () => {
  const dir = await freshCopy();
  await fs.rm(path.join(dir, 'people', 'reserve'), { recursive: true });
  await fs.writeFile(path.join(dir, 'missions', 'M-005', 'mission.md'), (await read(dir, 'missions/M-005/mission.md')).replace('Yael, reserve/Yossi', 'Yael'));
  const before = await texts(dir);
  assert.equal(person(await readState(dir), 'reserve'), undefined);
  const r = await ok(dir, { type: 'person', id: 'M-010', add: 'Reserve/ Yossi' });
  assert.deepEqual(r.lines, ['person+: reserve', 'M-010 who+: reserve/Yossi']);
  assert.equal(await read(dir, 'people/reserve/person.md'), '---\nname: reserve\ncreated: 2026-11-25\n---\n');
  assert.deepEqual(r.state.missions.find((m) => m.id === 'M-010').people, ['reserve/Yossi']);
  const again = await ok(dir, { type: 'person', id: 'M-013', add: 'reserve/Dina' });
  assert.deepEqual(again.lines, ['M-013 who+: reserve/Dina'], 'created only once');
  await undoLast(dir, opts);
  const u = await undoLast(dir, opts);
  assert.equal(u.ok, true, u.error);
  assert.equal(await exists(dir, 'people/reserve'), false, 'the folder goes too');
  assert.deepEqual(await texts(dir), before);
  await refused(dir, { type: 'person', id: 'M-010', add: 'reserve' }, /needs the real name after it/);
  await refused(dir, { type: 'person', id: 'M-010', add: 'reserve/' }, /needs the real name after it/);
  await refused(dir, { type: 'person', id: 'M-010', add: 'reserve/Yossi/Dana' }, /contains "\/"/);
  await refused(dir, { type: 'person', id: 'M-010', add: 'reserve/Yo(ssi)' }, /contains "\("/);
  const c = await ok(dir, [{ type: 'person', id: 'M-010', add: 'reserve/Yossi' }, { type: 'person', id: 'M-010', remove: 'reserve/yossi' }]);
  assert.deepEqual(c.lines.slice(-1), ['M-010 who-: reserve/Yossi']);
});

test('reserve cannot get away, next, goal, event or left; it can have notes', async () => {
  const dir = await freshCopy();
  for (const kind of ['away', 'next', 'goal', 'event']) {
    await refused(dir, { type: 'person-entry', name: 'reserve', kind, add: { from: '2026-12-01', id: 'M-010', text: 'x', to: '2026-12-02' } }, /The reserve person cannot have/);
  }
  await refused(dir, { type: 'person-set', name: 'reserve', field: 'left', value: '2026-12-01' }, /The reserve person cannot have/);
  await ok(dir, { type: 'person-note', name: 'reserve', text: 'ok' });
});

test('change lines: person lines are recognised by shape, before mission lines', () => {
  const one = (l) => { const r = parseChangeLine(l, null); assert.equal(r.ok, true, l + ': ' + r.error); return r.changes; };
  assert.deepEqual(one('person new: Dana'), [{ type: 'person-new', name: 'Dana' }]);
  assert.deepEqual(one('Dana Levi away: 2026-12-20..2027-01-03 | vacation'), [{ type: 'person-entry', name: 'Dana Levi', kind: 'away', add: { from: '2026-12-20', to: '2027-01-03', reason: 'vacation' } }]);
  assert.deepEqual(one('Dana away: 2026-11-27 | sick')[0].add, { from: '2026-11-27', to: '2026-11-27', reason: 'sick' });
  assert.deepEqual(one('Dana away: 2026-11-27.. | sick')[0].add, { from: '2026-11-27', to: '', reason: 'sick' });
  assert.deepEqual(one('Dana away 0: 2026-12-20..2026-12-24')[0].set, { index: 0, from: '2026-12-20', to: '2026-12-24' });
  assert.deepEqual(one('Dana away remove: 0')[0].remove, 0);
  assert.deepEqual(one('Dana next: M-012')[0].add, { id: 'M-012' });
  assert.deepEqual(one('dana next: m12 | 2027-01-04')[0].add, { id: 'M-012', from: '2027-01-04' });
  assert.deepEqual(one('Dana next remove: M-012')[0].remove, 'M-012');
  assert.deepEqual(one('Dana goal: Run a design review | 2027-03-31')[0].add, { text: 'Run a design review', by: '2027-03-31' });
  assert.deepEqual(one('Dana goal: Run a design review')[0].add, { text: 'Run a design review' });
  assert.deepEqual(one('Dana goal remove: 0')[0].remove, 0);
  assert.deepEqual(one('Dana event: 2026-12-14..2026-12-16 | Kubernetes course')[0].add, { from: '2026-12-14', to: '2026-12-16', text: 'Kubernetes course' });
  assert.deepEqual(one('Dana event: 2027-06-30 | contract ends')[0].add, { from: '2027-06-30', to: '2027-06-30', text: 'contract ends' });
  assert.deepEqual(one('Dana event remove: 0')[0].remove, 0);
  assert.deepEqual(one('Dana note: ask about M-003'), [{ type: 'person-note', name: 'Dana', text: 'ask about M-003' }]);
  assert.deepEqual(one('Dana note edit: mornings => afternoons'), [{ type: 'person-notes', name: 'Dana', find: 'mornings', replace: 'afternoons' }]);
  assert.deepEqual(one('Dana notes replace: Only this.'), [{ type: 'person-notes', name: 'Dana', text: 'Only this.\n' }]);
  assert.deepEqual(one('Dana left: 2027-01-31'), [{ type: 'person-set', name: 'Dana', field: 'left', value: '2027-01-31' }]);
  assert.deepEqual(one('Dana left: none'), [{ type: 'person-set', name: 'Dana', field: 'left', value: '' }]);
  // mission lines stay mission lines
  assert.deepEqual(one('M-006 note: talk to Dana first'), [{ type: 'note', id: 'M-006', text: 'talk to Dana first' }]);
  assert.deepEqual(one('M-006 waiting on: Dana in Legal'), [{ type: 'set', id: 'M-006', field: 'waiting', value: 'Dana in Legal' }]);
  assert.deepEqual(one('M-006 notes replace: next: all new'), [{ type: 'notes', id: 'M-006', text: 'next: all new\n' }]);
  assert.deepEqual(one('new: Plan the next: step'), [{ type: 'new', title: 'Plan the next: step' }]);
  // errors
  for (const l of ['Dana event: 2026-12-14.. | x', 'Dana event: 2026-12-14', 'Dana next: Monday', 'Dana goal:', 'Dana note:', 'Dana note edit: nothing here', 'Dana away remove:']) {
    assert.equal(parseChangeLine(l, null).ok, false, l);
  }
  assert.deepEqual(parseChangeLine('Dana rename: Dana Levi', null).changes, [{ type: 'person-rename', name: 'Dana', to: 'Dana Levi' }]);
});

test('change lines: "person new" and the new person in one apply, names resolved at apply time', async () => {
  const dir = await freshCopy();
  const before = await texts(dir);
  const p = parseChangeText('person new: Rina\nRina away: 2026-12-01..2026-12-03 | vacation\nRina next: M-010 | 2026-12-06\nM-010 add Rina\nRina note: joins on 1 Dec', null);
  assert.equal(p.ok, true, p.error);
  const r = await ok(dir, p.changes);
  assert.deepEqual(r.lines, [
    'person+: Rina',
    'Rina away+: 2026-12-01..2026-12-03 (vacation)',
    'Rina next+: M-010 (from 2026-12-06)',
    'M-010 who+: Rina',
    'Rina next-: M-010 (from 2026-12-06) (now on it)',
    'Rina note+: 2026-11-25: joins on 1 Dec',
  ]);
  assert.equal(await read(dir, 'people/rina/person.md'),
    '---\nname: Rina\naway: 2026-12-01..2026-12-03 | vacation\ncreated: 2026-11-25\n---\n2026-11-25: joins on 1 Dec\n');
  assert.equal((await logEntries(dir)).length, 1, 'one log entry for the group');
  const u = await undoLast(dir, opts);
  assert.equal(u.ok, true, u.error);
  assert.deepEqual(await texts(dir), before);
  // the same lines in the wrong order are refused: the person must exist first
  const bad = parseChangeText('Rina away: 2026-12-01..2026-12-03 | vacation\nperson new: Rina', null);
  const rr = await apply(dir, bad.changes);
  assert.equal(rr.ok, false);
  assert.match(rr.error, /There is no person Rina/);
});

test('undo of a person change is refused when the file changed afterwards', async () => {
  const dir = await freshCopy();
  await ok(dir, { type: 'person-entry', name: 'Noa', kind: 'goal', add: { text: 'x' } });
  await write(dir, 'people/noa/person.md', (await read(dir, 'people/noa/person.md')) + 'by hand\n');
  const u = await undoLast(dir, opts);
  assert.equal(u.ok, false);
  assert.equal(u.error, 'people/noa was changed since; undo it by hand.');
});

test('checkData: problems stay problems, normal states are warnings, ok depends on problems only', async () => {
  const dir = await freshCopy();
  for (const f of ['dup', 'broken', 'noname']) await fs.mkdir(path.join(dir, 'people', f));
  await write(dir, 'people/dup/person.md', '---\nname: NOA\n---\n');
  await write(dir, 'people/broken/person.md', '---\nname: a, b\naway: tomorrow | sick\nnext: M-1 | later\nleft: soon\nevent: 2026-12-02..2026-12-01 | x\n---\n');
  await write(dir, 'people/noname/person.md', '---\ncreated: 2026-11-01\n---\n');
  await fs.mkdir(path.join(dir, 'people', 'empty'));
  const r = await checkData(dir, { today: TODAY });
  assert.equal(r.ok, false);
  const has = (re) => assert.ok(r.problems.some((p) => re.test(p)), `expected a problem matching ${re}\n${r.problems.join('\n')}`);
  has(/people\/noa\/person\.md: the name Noa is already used by people\/dup\/person\.md/);
  has(/people\/broken\/person\.md: "a, b" cannot be a name: it contains ","/);
  has(/people\/broken\/person\.md: the away line "tomorrow \| sick" is not an absence/);
  has(/people\/broken\/person\.md: the next line "M-1 \| later" is not a plan/);
  has(/people\/broken\/person\.md: left "soon" is not a real date/);
  has(/people\/broken\/person\.md: the event 2026-12-02\.\.2026-12-01 ends before it starts/);
  has(/people\/noname\/person\.md: it has no name/);
  has(/people\/empty: person\.md is missing/);
  assert.deepEqual(r.warnings, []);
});

test('checkData warnings: no person file, a leaver still on a mission, overlapping and forgotten absences', async () => {
  const dir = await freshCopy();
  await ok(dir, [
    { type: 'person-entry', name: 'Noa', kind: 'away', add: { from: '2026-12-02', to: '2026-12-08' } },
    { type: 'person-entry', name: 'Yael', kind: 'away', add: { from: '2026-11-01', reason: 'sick' } },
    { type: 'person-entry', name: 'Amir', kind: 'away', add: { from: '2026-11-24', reason: 'sick' } },
    { type: 'person-set', name: 'Amir', field: 'left', value: '2026-12-31' },
    { type: 'person-set', name: 'me', field: 'left', value: '2026-11-01' },
    { type: 'person', id: 'M-010', add: 'reserve/Yossi' },
  ]);
  await write(dir, 'missions/M-013/mission.md', (await read(dir, 'missions/M-013/mission.md')).replace('people:', 'people: Dnaa, reserve'));
  const r = await checkData(dir, { today: TODAY });
  assert.equal(r.ok, true, r.problems.join('\n'));
  assert.deepEqual(r.problems, []);
  const w = r.warnings.join('\n');
  assert.match(w, /missions\/M-013\/mission\.md: Dnaa has no person file; add them with "person new: Dnaa"\./);
  assert.match(w, /missions\/M-013\/mission\.md: "reserve" needs the real name after it/);
  assert.match(w, /missions\/M-002\/mission\.md: Amir leaves on 31 Dec and is still on M-002\./);
  assert.match(w, /missions\/M-003\/mission\.md: me left on 1 Nov and is still on M-003\./);
  assert.match(w, /people\/noa\/person\.md: the absences 2026-12-01\.\.2026-12-03 \| reserve duty and 2026-12-02\.\.2026-12-08 overlap\./);
  assert.match(w, /people\/yael\/person\.md: Yael has been away since 2026-11-01 with no return date/);
  assert.ok(!/Amir has been away/.test(w), 'two workdays is not forgotten yet');
  // a person who left and a mission that is done raise nothing
  assert.ok(!/M-015/.test(w));
});

test('format: person lines and the work week', () => {
  assert.deepEqual(F.parseAway('2026-11-27 | sick'), { from: '2026-11-27', to: '2026-11-27', reason: 'sick' });
  assert.equal(F.formatAway(F.parseAway('2026-11-27..2026-11-27 | sick')), '2026-11-27 | sick');
  assert.equal(F.parseAway('2026-11-27..2026-11-26 | sick').to, '2026-11-26');
  assert.equal(F.parseAway('2026-13-01 | sick'), null);
  assert.deepEqual(F.parseNext('m7 | 2027-01-04'), { id: 'M-007', from: '2027-01-04' });
  assert.equal(F.parseEvent('2026-12-01.. | x'), null);
  assert.equal(F.parseEvent('2026-12-01 |'), null);
  assert.deepEqual(F.reserveName('Reserve / Yossi'), { name: 'Yossi' });
  assert.equal(F.reserveName('reservoir/Yossi'), null);
  // 2026-11-27 is a Friday: not a workday; Sunday to Thursday are
  assert.equal(F.isWorkday('2026-11-27'), false);
  assert.equal(F.isWorkday('2026-11-28'), false);
  assert.equal(F.isWorkday('2026-11-29'), true);
  assert.equal(F.workdaysBetween('2026-11-22', '2026-11-28'), 5);
  assert.equal(F.shortDate('2027-01-04'), '4 Jan');
});

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'missions.mjs');
const cli = (args) => {
  const env = { ...process.env, MISSIONS_TODAY: TODAY };
  delete env.MISSIONS_DATA;
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

test('command line: person lines in one apply, undo leaves the copy as it was, check prints warnings and exits 0', async () => {
  const dir = await freshCopy();
  const before = await texts(dir);
  const a = cli(['--data', dir, 'apply', 'person new: Rina', 'Rina away: 2026-12-01..2026-12-03 | vacation']);
  assert.equal(a.code, 0, a.err);
  assert.equal(a.out, 'person+: Rina\nRina away+: 2026-12-01..2026-12-03 (vacation)\n');
  assert.equal(cli(['--data', dir, 'check']).out, 'OK: no problems found.\n');
  const u = cli(['--data', dir, 'undo']);
  assert.equal(u.code, 0, u.err);
  assert.deepEqual(await texts(dir), before);

  await write(dir, 'missions/M-013/mission.md', (await read(dir, 'missions/M-013/mission.md')).replace('people:', 'people: Dnaa'));
  const c = cli(['--data', dir, 'check']);
  assert.equal(c.code, 0);
  assert.equal(c.out, 'OK: no problems found.\nwarning: missions/M-013/mission.md: Dnaa has no person file; add them with "person new: Dnaa".\n');
  await write(dir, 'people/noa/person.md', '---\nname: Noa\naway: soon\n---\n');
  const bad = cli(['--data', dir, 'check']);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /people\/noa\/person\.md: the away line "soon"/);
  assert.match(bad.out, /^warning: missions\/M-013/);
});
