import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../lib/format.mjs';

test('ids: every spelling means the same mission', () => {
  for (const s of ['M-3', 'm3', 'M 3', 'M-003', 'm-0003', ' M3 ']) assert.equal(F.normalizeId(s), 'M-003', s);
  assert.equal(F.normalizeId('M-1234'), 'M-1234');
  for (const s of ['3', 'X-3', 'M-', 'M-3a', '', null]) assert.equal(F.normalizeId(s), null, String(s));
});

test('dates must be real', () => {
  assert.ok(F.isDate('2026-02-28'));
  assert.ok(F.isDate('2028-02-29'));
  for (const d of ['2026-02-29', '2026-13-01', '2026-1-01', '26-01-01', 'today', '']) assert.equal(F.isDate(d), false, d);
});

test('parseDoc and serializeDoc are exact inverses', () => {
  const texts = [
    '---\ntitle: A\n---\nnotes\n',
    '---\r\ntitle: A\r\nweird line\r\n\r\n---\r\n---\r\nnot header\r\n',
    '---\ntitle: A\n---',
    'no header at all\n',
    '',
    '﻿---\ntitle: A\n---\n',
    '---\ntitle: A\nunclosed\n',
    '---  \ntitle:A\n--- \nx',
  ];
  for (const t of texts) assert.equal(F.serializeDoc(F.parseDoc(t)), t, JSON.stringify(t));
});

test('header values: missing keys, defaults, people, periods and links', () => {
  const doc = F.parseDoc('---\ntitle: T\npeople: me,  Dana ,\nperiods: 2026-11-10..2026-11-18, 2026-11-25..\nlink: A | x|y\nlink: plain\n---\n');
  const m = F.missionFromDoc('M-001', doc);
  assert.equal(m.status, 'start');
  assert.equal(m.length, 'short');
  assert.equal(m.waiting, '');
  assert.deepEqual(m.people, ['me', 'Dana']);
  assert.deepEqual(m.periods, [{ from: '2026-11-10', to: '2026-11-18', people: null }, { from: '2026-11-25', to: '', people: null }]);
  assert.deepEqual(m.links, [{ name: 'A', target: 'x|y' }, { name: '', target: 'plain' }]);
});

test('setValue changes one line only and adds missing keys in the usual place', () => {
  const doc = F.parseDoc('---\ntitle: T\nx-custom: 1\nstatus: start\ncreated: 2026-01-01\n---\nN\n');
  F.setValue(doc, 'due', '2026-12-01');
  F.setValue(doc, 'status', 'working');
  F.setValue(doc, 'waiting', '');
  assert.equal(F.serializeDoc(doc), '---\ntitle: T\nx-custom: 1\nstatus: working\ndue: 2026-12-01\ncreated: 2026-01-01\n---\nN\n');
});

test('order.txt parse and write', () => {
  assert.deepEqual(F.parseOrder('M-003\r\n\r\n m9 \nnonsense\nM-12 # comment\n'), ['M-003', 'M-009', null, 'M-012']);
  assert.equal(F.serializeOrder(['M-001', 'M-002'], '\r\n'), 'M-001\r\nM-002\r\n');
  assert.equal(F.serializeOrder([]), '');
});

test('mail files', () => {
  const text = F.serializeMail({ subject: 'S', from: 'F', date: '2026-11-01', file: 'a.msg', body: 'Body\n' });
  assert.equal(text, '---\nsubject: S\nfrom: F\ndate: 2026-11-01\nfile: a.msg\n---\nBody\n');
  assert.deepEqual(F.parseMail('x.md', text), { name: 'x.md', subject: 'S', from: 'F', date: '2026-11-01', file: 'a.msg', body: 'Body\n' });
  assert.equal(F.slug('RE: Audit scope, test environments!'), 're-audit-scope-test-environments');
  assert.equal(F.slug('???'), 'mail');
});
