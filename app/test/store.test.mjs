import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readState, applyChanges, undoLast, readLog, checkData } from '../lib/store.mjs';
import { freshCopy, read, write, exists, file, tree, logEntries, TODAY, SAMPLE, SAMPLE_ORDER } from './helpers.mjs';

const opts = { by: 'test', today: TODAY };

test('readState on sample-data: 15 missions, 14 in order', async () => {
  const s = await readState(SAMPLE);
  assert.equal(s.missions.length, 15);
  assert.equal(s.order.length, 14);
  assert.deepEqual(s.order, SAMPLE_ORDER);
  assert.deepEqual(s.missions.map((m) => m.id), Array.from({ length: 15 }, (_, i) => 'M-' + String(i + 1).padStart(3, '0')));
  const m3 = s.missions.find((m) => m.id === 'M-003');
  assert.deepEqual(Object.keys(m3).sort(), ['created', 'due', 'id', 'length', 'links', 'mails', 'notes', 'partners', 'people', 'periods', 'blocked', 'status', 'title', 'waiting'].sort());
  assert.equal(m3.status, 'blocked');
  assert.deepEqual(m3.people, ['me']);
  assert.deepEqual(m3.periods, [{ from: '2026-11-10', to: '2026-11-18', people: ['me'] }]);
  assert.deepEqual(m3.blocked, [{ from: '2026-11-19', to: '' }]);
  assert.equal(m3.links.length, 2);
  assert.deepEqual(m3.mails.map((x) => x.name), ['2026-11-09-questionnaire.md', '2026-11-12-audit-scope.md', '2026-11-18-section-4-timing.md']);
  assert.equal(m3.mails[0].file, '2026-11-09-questionnaire.eml');
  assert.equal(m3.mails[0].from, 'Auditor');
  assert.equal(s.missions.find((m) => m.id === 'M-015').status, 'done');
  assert.deepEqual(s.missions.find((m) => m.id === 'M-010').people, []);
  assert.deepEqual(await checkData(SAMPLE), { ok: true, problems: [], warnings: [] });
});

test('a group with one invalid change writes nothing at all', async () => {
  const dir = await freshCopy();
  await applyChanges(dir, { type: 'note', id: 'M-001', text: 'make a log' }, opts);
  const before = await tree(dir);
  const r = await applyChanges(dir, [
    { type: 'move', id: 'M-013', where: 'above', other: 'M-009' },
    { type: 'set', id: 'M-006', field: 'title', value: 'New title' },
    { type: 'new', title: 'Should not appear' },
    { type: 'mail', id: 'M-006', add: { subject: 'Nope', date: '2026-11-20' } },
    { type: 'set', id: 'M-008', field: 'status', value: 'sleepy' },
  ], opts);
  assert.equal(r.ok, false);
  assert.match(r.error, /"sleepy" is not a status/);
  assert.deepEqual(await tree(dir), before);
  assert.equal((await logEntries(dir)).length, 1);
});

test('an empty folder works; a missing folder is refused', async () => {
  const empty = await fs.mkdtemp(path.join(os.tmpdir(), 'missions-empty-'));
  try {
    assert.deepEqual(await readState(empty), { missions: [], order: [], people: [] });
    const r = await applyChanges(empty, { type: 'new', title: 'First one' }, opts);
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.created, ['M-001']);
    assert.equal(await fs.readFile(path.join(empty, 'order.txt'), 'utf8'), 'M-001\n');
  } finally { await fs.rm(empty, { recursive: true, force: true }); }
  const missing = path.join(os.tmpdir(), 'missions-not-there-' + process.pid);
  const r = await applyChanges(missing, { type: 'new', title: 'x' }, opts);
  assert.equal(r.ok, false);
  assert.match(r.error, /There is no data folder/);
  await assert.rejects(readState(missing), /There is no data folder/);
});

// A hand-written mission file: CRLF, a BOM-free header with unknown keys between known ones,
// repeated links, odd spacing, and notes that contain --- lines and a header-like line.
const NOTES = [
  '# Background',
  'Long notes.',
  '---',
  'title: this is not a header line',
  '---',
  ...Array.from({ length: 200 }, (_, i) => `Line ${i + 1}: a long body of notes, with commas, | pipes and \\\\share\\paths.`),
  '',
  '  trailing spaces stay   ',
  '',
].join('\r\n');
const HAND = [
  '---',
  'title:   Answer the audit questionnaire',
  'owner-team: Platform',
  'status: blocked',
  'Length: medium',
  'people: me, Dana',
  'jira: AUD-12',
  'waiting: Dana in Legal',
  'link: Last year | https://intranet.example/audit/2025',
  'colour:',
  'link: Folder | \\\\share\\missions\\M-003',
  'periods: 2026-11-10..2026-11-18',
  '---',
  NOTES,
].join('\r\n');

test('round trip: unknown keys, repeated links, CRLF and --- inside notes survive byte for byte', async () => {
  const dir = await freshCopy();
  const rel = 'missions/M-003/mission.md';
  await write(dir, rel, HAND);
  const s = await readState(dir);
  const m3 = s.missions.find((m) => m.id === 'M-003');
  assert.equal(m3.notes, NOTES);
  assert.equal(m3.length, 'medium');
  assert.equal(m3.title, 'Answer the audit questionnaire');
  assert.deepEqual(m3.links, [{ name: 'Last year', target: 'https://intranet.example/audit/2025' }, { name: 'Folder', target: '\\\\share\\missions\\M-003' }]);

  const statBefore = await fs.stat(file(dir, rel), { bigint: true });
  const r = await applyChanges(dir, [{ type: 'move', id: 'M-013', where: 'above', other: 'M-003' }, { type: 'note', id: 'M-006', text: 'x' }], opts);
  assert.equal(r.ok, true, r.error);
  assert.equal(await read(dir, rel), HAND);
  const statAfter = await fs.stat(file(dir, rel), { bigint: true });
  assert.equal(statAfter.ino, statBefore.ino, 'an untouched file is not rewritten');
  assert.equal(statAfter.mtimeNs, statBefore.mtimeNs);

  await applyChanges(dir, { type: 'set', id: 'M-003', field: 'waiting', value: 'Legal sign-off' }, opts);
  const after = await read(dir, rel);
  const a = HAND.split('\r\n'), b = after.split('\r\n');
  assert.equal(b.length, a.length);
  const diff = a.map((l, i) => (l === b[i] ? null : [l, b[i]])).filter(Boolean);
  assert.deepEqual(diff, [['waiting: Dana in Legal', 'waiting: Legal sign-off']]);
});

test('round trip: new header lines and notes on a CRLF file use CRLF; a BOM is kept', async () => {
  const dir = await freshCopy();
  const rel = 'missions/M-003/mission.md';
  await write(dir, rel, '﻿' + HAND);
  let r = await applyChanges(dir, [
    { type: 'set', id: 'M-003', field: 'due', value: '2026-12-15' },
    { type: 'link', id: 'M-003', add: { name: 'Draft', target: 'https://intranet.example/draft' } },
    { type: 'note', id: 'M-003', text: 'one more line' },
  ], opts);
  assert.equal(r.ok, true, r.error);
  const text = await read(dir, rel);
  assert.ok(text.startsWith('﻿---\r\n'));
  assert.equal(text.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF');
  assert.ok(text.includes('\r\nwaiting: Dana in Legal\r\ndue: 2026-12-15\r\n'), 'due placed after waiting');
  assert.ok(text.includes('link: Folder | \\\\share\\missions\\M-003\r\nlink: Draft | https://intranet.example/draft\r\n'), 'link placed after the last link');
  assert.ok(text.endsWith(NOTES + TODAY + ': one more line\r\n'));
  assert.ok(text.includes('owner-team: Platform\r\n') && text.includes('jira: AUD-12\r\n') && text.includes('colour:\r\n'));
  r = await applyChanges(dir, { type: 'notes', id: 'M-003', text: 'a\nb\n' }, opts);
  assert.ok((await read(dir, rel)).endsWith('---\r\na\r\nb\r\n'));
});

test('a mission whose header is not closed is refused rather than rewritten', async () => {
  const dir = await freshCopy();
  const rel = 'missions/M-013/mission.md';
  const broken = '---\ntitle: Clean up\nstatus: start\nno end here\n';
  await write(dir, rel, broken);
  const r = await applyChanges(dir, { type: 'set', id: 'M-013', field: 'title', value: 'x' }, opts);
  assert.equal(r.ok, false);
  assert.match(r.error, /no closing ---/);
  assert.equal(await read(dir, rel), broken);
});

test('a file that is not UTF-8 is never rewritten', async () => {
  const dir = await freshCopy();
  const rel = 'missions/M-013/mission.md';
  const bytes = Buffer.concat([Buffer.from('---\ntitle: Clean up\nstatus: start\n---\n'), Buffer.from([0xe0, 0xe1, 0xe2, 0x0a])]);
  await fs.writeFile(file(dir, rel), bytes);
  const r = await applyChanges(dir, { type: 'note', id: 'M-013', text: 'x' }, opts);
  assert.equal(r.ok, false);
  assert.match(r.error, /not saved as UTF-8/);
  assert.ok((await fs.readFile(file(dir, rel))).equals(bytes));
  assert.ok((await checkData(dir)).problems.some((p) => /UTF-8/.test(p)));
});

test('the log: one entry per group with full before and after texts', async () => {
  const dir = await freshCopy();
  const orderBefore = await read(dir, 'order.txt');
  const r = await applyChanges(dir, [{ type: 'set', id: 'M-013', field: 'status', value: 'blocked' }, { type: 'move', id: 'M-013', where: 'above', other: 'M-008' }], { by: 'board', today: TODAY, now: new Date('2026-11-25T14:02:11.120Z') });
  const [e] = await logEntries(dir);
  assert.equal(e.time, '2026-11-25T14:02:11.120Z');
  assert.equal(r.time, e.time);
  assert.equal(e.by, 'board');
  assert.deepEqual(e.lines, ['M-013 status: Can start → Blocked on someone', 'M-013 blocked from 2026-11-25', 'M-013 move above M-008']);
  assert.deepEqual(Object.keys(e.files).sort(), ['missions/M-013/mission.md', 'order.txt']);
  assert.equal(e.files['order.txt'].before, orderBefore);
  assert.equal(e.files['order.txt'].after, await read(dir, 'order.txt'));
  await applyChanges(dir, { type: 'note', id: 'M-013', text: 'y' }, { today: TODAY, now: new Date('2026-11-25T14:02:11.120Z') });
  const log = await readLog(dir);
  assert.equal(log.length, 2);
  assert.equal(log[0].lines[0], `M-013 note+: ${TODAY}: y`, 'newest first');
  assert.equal(log[0].by, 'cli');
  assert.ok(log[0].time > log[1].time, 'times stay unique');
  assert.equal((await readLog(dir, 1)).length, 1);
});

test('undo restores files exactly, and a second undo undoes the entry before', async () => {
  const dir = await freshCopy();
  const start = await tree(dir);
  const pick = (t) => Object.fromEntries(Object.entries(t).filter(([k]) => !k.endsWith('/')).map(([k, v]) => [k, v.text]));
  await applyChanges(dir, { type: 'move', id: 'M-013', where: 'above', other: 'M-009' }, opts);
  const middle = pick(await tree(dir));
  await applyChanges(dir, [{ type: 'set', id: 'M-008', field: 'status', value: 'done' }, { type: 'person', id: 'M-008', add: 'Amir' }], opts);
  let u = await undoLast(dir, opts);
  assert.equal(u.ok, true, u.error);
  assert.deepEqual(u.lines, ['undo: M-008 status: Blocked on someone → Done', 'undo: M-008 blocked until 2026-11-25', 'undo: M-008 who+: Amir']);
  const afterOne = pick(await tree(dir));
  delete afterOne['changes.jsonl']; delete middle['changes.jsonl'];
  assert.deepEqual(afterOne, middle);
  assert.equal(u.state.missions.find((m) => m.id === 'M-008').status, 'blocked');
  u = await undoLast(dir, opts);
  assert.equal(u.ok, true, u.error);
  assert.deepEqual(u.lines, ['undo: M-013 move above M-009']);
  const back = pick(await tree(dir));
  delete back['changes.jsonl'];
  assert.deepEqual(back, pick(start));
  const log = await logEntries(dir);
  assert.equal(log.length, 4, 'undo appends, never deletes');
  assert.equal(log[2].undo, log[1].time);
  assert.equal(log[3].undo, log[0].time);
  const none = await undoLast(dir, opts);
  assert.equal(none.ok, false);
  assert.equal(none.error, 'There is nothing to undo.');
});

test('undo refuses when a touched file changed afterwards', async () => {
  const dir = await freshCopy();
  await applyChanges(dir, { type: 'set', id: 'M-006', field: 'title', value: 'Plan capacity for Q1' }, opts);
  const rel = 'missions/M-006/mission.md';
  const edited = (await read(dir, rel)) + 'edited by hand\n';
  await write(dir, rel, edited);
  const before = await tree(dir);
  const u = await undoLast(dir, opts);
  assert.equal(u.ok, false);
  assert.equal(u.error, 'M-006 was changed since; undo it by hand.');
  assert.deepEqual(await tree(dir), before);
});

test('undo of new and of mail add removes the created files', async () => {
  const dir = await freshCopy();
  const orderBefore = await read(dir, 'order.txt');
  const n = await applyChanges(dir, { type: 'new', title: 'Clean the wiki' }, opts);
  assert.ok(await exists(dir, 'missions/M-016/mission.md'));
  const m = await applyChanges(dir, { type: 'mail', id: 'M-003', add: { subject: 'Follow-up', from: 'Dana', date: '2026-11-24', body: 'Hi' } }, opts);
  assert.equal(m.ok, true, m.error);
  const mailRel = 'missions/M-003/mails/2026-11-24-follow-up.md';
  assert.ok(await exists(dir, mailRel));
  assert.equal((await undoLast(dir, opts)).ok, true);
  assert.equal(await exists(dir, mailRel), false);
  assert.equal((await readState(dir)).missions.find((x) => x.id === 'M-003').mails.length, 3);
  assert.equal((await undoLast(dir, opts)).ok, true);
  assert.equal(await exists(dir, 'missions/M-016'), false, 'the folder goes too');
  assert.equal(await read(dir, 'order.txt'), orderBefore);
  assert.equal((await readState(dir)).missions.length, 15);
  assert.deepEqual(n.created, ['M-016']);
});

test('undo of mail remove brings the file back', async () => {
  const dir = await freshCopy();
  const rel = 'missions/M-012/mails/2026-11-12-device-budget-q1.md';
  const text = await read(dir, rel);
  await applyChanges(dir, { type: 'mail', id: 'M-012', remove: '2026-11-12-device-budget-q1.md' }, opts);
  assert.equal(await exists(dir, rel), false);
  assert.equal((await undoLast(dir, opts)).ok, true);
  assert.equal(await read(dir, rel), text);
});

test('checkData reports a damaged folder without throwing', async () => {
  const dir = await freshCopy();
  const m5 = await read(dir, 'missions/M-005/mission.md');
  await write(dir, 'missions/M-005/mission.md', m5.replace('status: partial', 'status: blokced'));
  await fs.rm(file(dir, 'missions/M-007/mission.md'));
  const m6 = await read(dir, 'missions/M-006/mission.md');
  await write(dir, 'missions/M-006/mission.md', m6.replace('due: 2026-12-20', 'due: 2026-13-01'));
  await write(dir, 'missions/M-012/mails/2026-11-12-device-budget-q1.md', '---\nsubject: Device budget Q1\nfrom: Finance\ndate: 12 Nov\nfile: gone.msg\n---\nx\n');
  await fs.mkdir(file(dir, 'missions/notes'));
  await write(dir, 'order.txt', 'M-009\nM-099\nM-015\nM-009\nhello\n');
  await fs.writeFile(path.join(dir, 'changes.jsonl'), '{"time":"x"}\nnot json\n');
  const r = await checkData(dir);
  assert.equal(r.ok, false);
  const has = (re) => assert.ok(r.problems.some((p) => re.test(p)), `expected a problem matching ${re}\n${r.problems.join('\n')}`);
  has(/^missions\/M-005\/mission\.md: status "blokced" is not one of/);
  has(/^missions\/M-007: mission\.md is missing/);
  has(/^missions\/M-006\/mission\.md: due "2026-13-01" is not a real date/);
  has(/device-budget-q1\.md: date "12 Nov" is not a real date/);
  has(/gone\.msg/);
  has(/^missions\/notes: is not a mission id/);
  has(/order\.txt line 2: there is no mission M-099/);
  has(/order\.txt line 3: M-015 is done/);
  has(/order\.txt line 4: M-009 is listed twice/);
  has(/order\.txt line 5: "hello" is not a mission id/);
  has(/order\.txt: M-001 is open but not listed/);
  has(/changes\.jsonl line 2: is not valid JSON/);
  // The rest of the folder still reads.
  const s = await readState(dir);
  assert.equal(s.missions.length, 14);
  assert.equal(s.missions.find((m) => m.id === 'M-005').status, 'start');
  const gone = await checkData(path.join(dir, 'nope'));
  assert.equal(gone.ok, false);
  assert.match(gone.problems[0], /There is no data folder/);
});

test('two changes at the same time are both kept', async () => {
  const dir = await freshCopy();
  const results = await Promise.all([
    applyChanges(dir, { type: 'rank', id: 'M-013', to: 'top' }, opts),
    applyChanges(dir, { type: 'rank', id: 'M-010', to: 'top' }, opts),
    applyChanges(dir, { type: 'new', title: 'A' }, opts),
    applyChanges(dir, { type: 'new', title: 'B' }, opts),
  ]);
  for (const r of results) assert.equal(r.ok, true, r.error);
  const s = await readState(dir);
  assert.deepEqual(s.order.slice(0, 2).sort(), ['M-010', 'M-013']);
  assert.deepEqual(s.order.slice(-2).sort(), ['M-016', 'M-017']);
  assert.equal((await logEntries(dir)).length, 4);
});

test('no temp files are left behind', async () => {
  const dir = await freshCopy();
  await applyChanges(dir, [{ type: 'new', title: 'A' }, { type: 'mail', id: 'M-003', add: { subject: 'S', date: '2026-11-25' } }, { type: 'rank', id: 'M-003', to: 'top' }], opts);
  await undoLast(dir, opts);
  const leftovers = Object.keys(await tree(dir)).filter((k) => /\.tmp$/.test(k));
  assert.deepEqual(leftovers, []);
});
