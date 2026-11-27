// Runs the real command line against fresh copies of the sample data.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freshCopy, read, tree, logEntries, SAMPLE_ORDER } from './helpers.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'missions.mjs');

function run(args, env = {}) {
  const e = { ...process.env, MISSIONS_TODAY: '2026-11-25' };
  delete e.MISSIONS_DATA;
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...e, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const lines = (s) => s.split('\n').filter(Boolean);

test('list shows the open missions in order and filters', async () => {
  const d = await freshCopy();
  const r = run(['--data', d, 'list']);
  assert.equal(r.code, 0);
  const ls = lines(r.out);
  assert.equal(ls.length, 14);
  ls.forEach((l, i) => {
    const cols = l.split(/\s+/);
    assert.equal(cols[0], String(i + 1));
    assert.equal(cols[1], SAMPLE_ORDER[i]);
  });
  assert.match(ls[2], /M-003\s+blocked\s+medium\s+me\s+2026-12-15\s+Answer the audit questionnaire$/);
  assert.ok(!/\x1b\[/.test(r.out));

  const b = lines(run(['--data', d, 'list', '--status', 'blocked']).out);
  assert.ok(b.length >= 1 && b.every((l) => /\sblocked\s/.test(l)));
  const lg = lines(run(['--data', d, 'list', '--length', 'long']).out);
  assert.ok(lg.length >= 1 && lg.every((l) => /\slong\s/.test(l)));
  assert.ok(lg.length < 14);

  const all = lines(run(['--data', d, 'list', '--all']).out);
  assert.equal(all.length, 21);
  assert.match(all[14], /^\s*M-015\s+done/);
  assert.equal(run(['--data', d, 'list', '--status', 'flying']).code, 1);
});

test('show prints every field, mails and notes; unknown id fails', async () => {
  const d = await freshCopy();
  const r = run(['--data', d, 'show', 'M-003']);
  assert.equal(r.code, 0);
  assert.match(r.out, /Answer the audit questionnaire/);
  assert.match(r.out, /Dana in Legal/);
  assert.match(r.out, /Audit 2026: questionnaire attached/);
  assert.match(r.out, /Section 4 timing/);
  assert.match(r.out, /2026-11-09-questionnaire\.eml/);
  assert.match(r.out, /\\\\share\\missions\\M-003/);
  assert.match(r.out, /2026-11-10\.\.2026-11-18/);
  assert.match(r.out, /Finance owns question 31/);
  assert.equal(run(['--data', d, 'show', 'm3']).out, r.out);
  const bad = run(['--data', d, 'show', 'M-099']);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /M-099/);
  assert.equal(bad.out, '');
});

test('apply a move prints the log line and neighbours and writes order.txt', async () => {
  const d = await freshCopy();
  const r = run(['--data', d, 'apply', 'M-013 above M-009']);
  assert.equal(r.code, 0);
  assert.match(r.out, /^M-013 move above M-009$/m);
  assert.match(r.out, /^> 1\s+M-013/m);
  assert.match(r.out, /^\s+2\s+M-009/m);
  assert.ok((await read(d, 'order.txt')).startsWith('M-013'));
});

test('apply with two lines is one group; a bad second line changes nothing', async () => {
  const d = await freshCopy();
  const r = run(['--data', d, 'apply', 'M-001 medium', 'M-001 due 2026-12-30']);
  assert.equal(r.code, 0);
  const log = await logEntries(d);
  assert.equal(log.length, 1);
  assert.equal(log[0].lines.length, 2);

  const before = await tree(d);
  const bad = run(['--data', d, 'apply', 'M-001 due 2026-12-30', 'M-099 done']);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /M-099/);
  assert.deepEqual(await tree(d), before);
  const bad2 = run(['--data', d, 'apply', 'M-001 due 2026-12-30', 'gibberish']);
  assert.equal(bad2.code, 1);
  assert.deepEqual(await tree(d), before);
});

test('apply --by records who', async () => {
  const d = await freshCopy();
  assert.equal(run(['--data', d, 'apply', 'M-001 medium', '--by', 'glm']).code, 0);
  assert.equal((await logEntries(d)).at(-1).by, 'glm');
  assert.match(await read(d, 'changes.jsonl'), /"by":"glm"/);
  run(['--data', d, 'apply', 'M-001 short']);
  assert.equal((await logEntries(d)).at(-1).by, 'cli');
});

test('apply new prints the new id', async () => {
  const d = await freshCopy();
  const r = run(['--data', d, 'apply', 'new: Clean the wiki']);
  assert.equal(r.code, 0);
  assert.match(r.out, /M-022/);
  assert.match(await read(d, 'missions/M-022/mission.md'), /title: Clean the wiki/);
  assert.match(run(['--data', d, 'list']).out, /M-022\s.*Clean the wiki$/m);
});

test('undo reverts the last apply; log shows newest first', async () => {
  const d = await freshCopy();
  const orig = await read(d, 'order.txt');
  run(['--data', d, 'apply', 'M-013 above M-009']);
  run(['--data', d, 'apply', 'M-001 medium', '--by', 'glm']);
  run(['--data', d, 'undo']);
  assert.equal((await logEntries(d)).length, 3);
  run(['--data', d, 'undo']);
  assert.equal(await read(d, 'order.txt'), orig);

  const l = run(['--data', d, 'log', '-n', '2']);
  assert.equal(l.code, 0);
  const ls = lines(l.out);
  assert.equal(ls.length, 4);
  assert.match(ls[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z\s+cli/);
  assert.match(ls[1], /undo: M-013 move above M-009/);
  assert.match(ls[2], /cli/);
  assert.match(ls[3], /undo: M-001 /);
  const none = run(['--data', d, 'undo']);
  assert.equal(none.code, 1);
  assert.match(none.err, /nothing to undo/i);
});

test('check passes on the sample and names a broken mission', async () => {
  const d = await freshCopy();
  const ok = run(['--data', d, 'check']);
  assert.equal(ok.code, 0, ok.err);
  const p = path.join(d, 'missions', 'M-004', 'mission.md');
  const fs = await import('node:fs/promises');
  const text = await fs.readFile(p, 'utf8');
  await fs.writeFile(p, text.replace(/^status:.*$/m, 'status: flying'));
  const bad = run(['--data', d, 'check']);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /M-004/);
  assert.match(bad.err, /flying/);
});

test('--data works before or after the command; MISSIONS_DATA is the fallback', async () => {
  const d = await freshCopy();
  const a = run(['--data', d, 'list']);
  const b = run(['list', '--data', d]);
  const c = run(['list'], { MISSIONS_DATA: d });
  assert.equal(a.code, 0);
  assert.equal(a.out, b.out);
  assert.equal(a.out, c.out);
  assert.equal(run(['apply', 'M-001 medium', '--data', d, '--by', 'x']).code, 0);
});

test('help, no arguments and unknown commands', async () => {
  const d = await freshCopy();
  for (const args of [[], ['help']]) {
    const r = run(args, { MISSIONS_DATA: d });
    assert.equal(r.code, 0);
    assert.equal((r.out.match(/^\s+apply "/gm) || []).length, 5);
  }
  const r = run(['frobnicate', '--data', d]);
  assert.equal(r.code, 1);
  assert.match(r.err, /frobnicate/);
});

test('quotes, pipes, Hebrew and Windows paths survive apply and show', async () => {
  const d = await freshCopy();
  const title = 'Fix "quoted" | pipe שלום עולם';
  assert.equal(run(['--data', d, 'apply', `M-001 title: ${title}`]).code, 0);
  const note = 'see C:\\Users\\dana\\docs\\plan v2.docx | it\'s "ok" בדיקה';
  assert.equal(run(['--data', d, 'apply', `M-001 note: ${note}`]).code, 0);
  const r = run(['--data', d, 'show', 'M-001']);
  assert.ok(r.out.includes(title));
  assert.ok(r.out.includes(note));
  assert.ok(run(['--data', d, 'list']).out.includes(title));
});

test('show --json prints the mission with its position; show names each mail file', async () => {
  const d = await freshCopy();
  const j = JSON.parse(run(['--data', d, 'show', 'M-003', '--json']).out);
  assert.equal(j.id, 'M-003');
  assert.equal(j.position, 3);
  assert.equal(j.links[1].target, '\\\\share\\missions\\M-003');
  assert.equal(j.mails[0].file, '2026-11-09-questionnaire.eml');
  assert.match(j.notes, /Finance owns question 31/);
  assert.equal(JSON.parse(run(['--data', d, 'show', 'M-015', '--json']).out).position, null);
  assert.match(run(['--data', d, 'show', 'M-003']).out, /^  2026-11-09-questionnaire\.md \| 2026-11-09 \| Auditor \| .* \| original: 2026-11-09-questionnaire\.eml$/m);
});

test('apply attach: reads the file by path; a missing file changes nothing', async () => {
  const d = await freshCopy();
  const eml = path.join(path.dirname(SCRIPT), 'test', 'fixtures', 'plain-ascii.eml');
  let r = run(['--data', d, 'apply', `M-004 attach: ${eml}`, 'M-004 status: blocked', '--by', 'glm']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^M-004 mail added: Printer queue on floor 3$/m);
  assert.ok(await read(d, 'missions/M-004/mails/plain-ascii.eml'));
  const before = await tree(d);
  r = run(['--data', d, 'apply', 'M-004 due 2026-12-01', `M-004 attach: ${eml}.missing`]);
  assert.equal(r.code, 1);
  assert.match(r.err, /There is no file .*missing; give the full path/);
  assert.deepEqual(await tree(d), before);
});

test('find: plain words to missions, best first, with where they matched', async () => {
  const d = await freshCopy();
  let ls = lines(run(['--data', d, 'find', 'the', 'certificates', 'mission']).out);
  assert.deepEqual(ls, ['2  M-001  start  Renew the build server certificates  (title)']);
  ls = lines(run(['--data', d, 'find', 'the thing with Yael about logins']).out);
  assert.match(ls[0], /^7\s+M-005\s+partial\s+Fix the flaky login test\s+\(title, people, notes\)$/);
  assert.ok(ls.length > 1 && ls.length <= 8);
  assert.match(lines(run(['--data', d, 'find', 'dana']).out)[0], /M-003 .*\(waiting, notes, mails\)$/);
  assert.match(lines(run(['--data', d, 'find', 'archive']).out)[0], /^-\s+M-015\s+done/);
  let r = run(['--data', d, 'find', 'printer']);
  assert.equal(r.code, 0);
  assert.equal(r.out, 'No mission matches "printer".\n');
  r = run(['--data', d, 'find', 'the', 'mission']);
  assert.equal(r.code, 1);
  assert.match(r.err, /Give some words/);
});

test('people, person and away print today\'s state; show prints period names, blocked ranges and notes', async () => {
  const d = await freshCopy();
  const env = { MISSIONS_TODAY: '2026-11-27' };
  const people = run(['--data', d, 'people'], env);
  assert.equal(people.code, 0);
  assert.match(people.out, /^Amir\s+away, back Sun\s+M-002, M-007$/m);
  assert.match(people.out, /^Noa\s+away from Tue\s+/m);
  const away = run(['--data', d, 'away'], env);
  assert.match(away.out, /Amir\s+2026-11-26\.\.2026-11-27 \| sick\s+away, back Sun/);
  assert.match(away.out, /M-014\s+Design review.*Everyone on it is away 1–3 Dec/);
  assert.doesNotMatch(run(['--data', d, 'away', '--days', '2'], env).out, /Everyone on it/);
  assert.equal(run(['--data', d, 'away', '--days', 'x'], env).code, 1);
  const noa = run(['--data', d, 'person', 'noa'], env);
  assert.match(noa.out, /\[0\] 2026-12-01\.\.2026-12-03 \| reserve duty/);
  assert.match(noa.out, /Planned for Noa \(from 6 Dec\)/);
  assert.equal(JSON.parse(run(['--data', d, 'person', 'Noa', '--json'], env).out).name, 'Noa');
  const nobody = run(['--data', d, 'person', 'Nobody'], env);
  assert.equal(nobody.code, 1);
  assert.match(nobody.err, /There is no person Nobody/);
  const show = run(['--data', d, 'show', 'M-002'], env).out;
  assert.match(show, /\[1\] 2026-11-09\.\. \(Amir, Noa\) \(open\)/);
  assert.match(show, /Amir away, back Sun/);
  assert.match(run(['--data', d, 'show', 'M-003'], env).out, /blocked:\n  \[0\] 2026-11-19\.\. \(open\)/);
  assert.match(run(['--data', d, 'show', 'M-010'], env).out, /Planned for Noa \(from 6 Dec\)/);
  assert.match(run(['--data', d, 'find', 'Yossi'], env).out, /M-005/);
});
