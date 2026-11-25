import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMailFile, safeFileName, uniqueFileName, htmlToText, RTF_ONLY_TEXT } from '../lib/mailfile.mjs';
import { buildMsg, buildCompoundFile, utf16 } from './cfb.mjs';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const eml = (name) => parseMailFile(name, fs.readFileSync(path.join(FIX, name)));
// Noon UTC, so the local date is the same day in every time zone from -11 to +11.
const noon = (y, m, d) => new Date(Date.UTC(y, m - 1, d, 12));
const header = (buf) => { const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); return { nFat: dv.getUint32(0x2c, true), nDifat: dv.getUint32(0x48, true), firstDir: dv.getUint32(0x30, true), firstMiniFat: dv.getUint32(0x3c, true), shift: dv.getUint16(0x1e, true) }; };

// Each damaged input must give a sentence, quickly.
function refusedFast(name, bytes, pattern) {
  const t0 = Date.now();
  const r = parseMailFile(name, bytes);
  const ms = Date.now() - t0;
  assert.ok(ms < 1000, `${name} took ${ms} ms`);
  assert.equal(r.ok, false, `${name} was accepted`);
  assert.equal(typeof r.error, 'string');
  assert.match(r.error, /\.$/, 'the error is a sentence');
  if (pattern) assert.match(r.error, pattern);
  return r;
}

// ---------- .eml fixtures ----------

test('eml: plain ASCII with CRLF line endings', () => {
  const r = eml('plain-ascii.eml');
  assert.deepEqual(r, {
    ok: true, subject: 'Printer queue on floor 3', from: 'Dana Example <dana@example.org>', date: '2026-11-17',
    body: 'Hi,\n\nThe printer queue on floor 3 is stuck again. Can someone look at it\nbefore Friday?\n\nThanks,\nDana\n',
  });
});

test('eml: UTF-8 Hebrew subject (encoded word) and 8-bit body', () => {
  const r = eml('hebrew-utf8.eml');
  assert.equal(r.ok, true);
  assert.equal(r.subject, 'תשובה לשאלון הביקורת');
  assert.equal(r.from, 'נועה <noa@example.org>');
  assert.equal(r.date, '2026-11-18');
  assert.match(r.body, /^שלום,\n\nמצורפת התשובה לשאלון\. סעיף 4/);
});

test('eml: multipart/mixed holding multipart/alternative; quoted-printable plain text wins over HTML', () => {
  const r = eml('alternative-qp.eml');
  assert.equal(r.ok, true);
  assert.equal(r.subject, 'Device budget for Q1');
  assert.equal(r.from, 'Finance, Team <finance@example.org>');
  assert.equal(r.date, '2026-11-19');
  assert.equal(r.body, 'Hello,\n\nThe device budget for Q1 is 12 000 €. That’s the final number for this quarter, and it includes the docking stations.\n\nRegards,\nFinance\n');
  assert.ok(!r.body.includes('HTML version'));
  assert.ok(!r.body.includes('JVBER'), 'the attachment is not text');
});

test('eml: base64 HTML-only mail is reduced to text', () => {
  const r = eml('html-base64.eml');
  assert.equal(r.ok, true);
  assert.equal(r.subject, 'Wiki clean-up notes');
  assert.equal(r.from, 'noa@example.org');
  assert.equal(r.body, 'Hello team,\n\nThe budget is attached & ready.\n\n- Item one\n- Item two\n\nThanks – Noa\n');
  assert.ok(!/Ignore me|color:red|alert/.test(r.body), 'head, style and script are dropped');
});

test('eml: folded From and Subject with encoded words in windows-1255, iso-8859-1, iso-8859-8, windows-1252', () => {
  const r = eml('folded-from.eml');
  assert.equal(r.ok, true);
  assert.equal(r.from, 'דנה כהן (Café team) <dana.cohen@example.org>');
  assert.equal(r.subject, 'תקציב רבעון – draft');
  assert.equal(r.date, '2026-11-23');
  assert.equal(r.body, 'שלום, this line mixes Hebrew in windows-1255 with English.\n');
});

test('eml: the sample mail of M-003', () => {
  const r = parseMailFile('q.eml', fs.readFileSync(path.join(FIX, '..', '..', '..', 'sample-data', 'missions', 'M-003', 'mails', '2026-11-09-questionnaire.eml')));
  assert.equal(r.ok, true);
  assert.equal(r.subject, 'Audit 2026: questionnaire attached');
  assert.equal(r.date, '2026-11-09');
});

test('eml: a date without a usable value gives an empty date; a missing body gives empty text', () => {
  const r = parseMailFile('x.eml', Buffer.from('Subject: No date here\r\nFrom: a@b.c\r\nDate: someday\r\n\r\n'));
  assert.equal(r.ok, true);
  assert.equal(r.date, '');
  assert.equal(r.body, '');
});

// ---------- .msg built in memory ----------

test('msg: a small mail lives in the mini stream; subject, sender, date and text are read', () => {
  const bytes = buildMsg({ subject: 'Laptop order for Noa', senderName: 'Dana Example', senderSmtp: 'dana@example.org', body: 'Please order the laptop.\r\nThanks', submitTime: noon(2026, 11, 20), recipients: true });
  assert.ok(bytes.length <= 4096, 'every stream is below the 4096-byte cutoff');
  assert.deepEqual(parseMailFile('Laptop order.msg', bytes), { ok: true, subject: 'Laptop order for Noa', from: 'Dana Example <dana@example.org>', date: '2026-11-20', body: 'Please order the laptop.\nThanks\n' });
});

test('msg: a body over 4096 bytes lives in regular sectors; delivery time is the fallback date', () => {
  const body = 'Line of the long report.\n'.repeat(400); // 10 000 characters, 20 000 bytes in UTF-16
  const bytes = buildMsg({ subject: 'Long report', senderName: 'Finance', body, deliveryTime: noon(2026, 10, 2) });
  const r = parseMailFile('long.msg', bytes);
  assert.equal(r.ok, true);
  assert.equal(r.date, '2026-10-02');
  assert.equal(r.body, body);
  assert.equal(r.from, 'Finance');
});

test('msg: a FAT of several sectors without a DIFAT', () => {
  const body = 'x'.repeat(70000);
  const bytes = buildMsg({ subject: 'Big FAT', body });
  const h = header(bytes);
  assert.ok(h.nFat > 1, `only ${h.nFat} FAT sector`);
  assert.equal(h.nDifat, 0);
  const r = parseMailFile('big.msg', bytes);
  assert.equal(r.ok, true);
  assert.equal(r.body, body + '\n');
});

test('msg: more than 109 FAT sectors, so the DIFAT chain is used', () => {
  const body = 'y'.repeat(4000000);
  const bytes = buildMsg({ subject: 'DIFAT', body });
  assert.ok(header(bytes).nDifat >= 1);
  const t0 = Date.now();
  const r = parseMailFile('difat.msg', bytes);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(r.ok, true);
  assert.equal(r.subject, 'DIFAT');
  assert.equal(r.body.length, body.length + 1);
});

test('msg: 4096-byte sectors (version 4)', () => {
  const bytes = buildMsg({ subject: 'Version four', body: 'z'.repeat(5000), sectorShift: 12 });
  assert.equal(header(bytes).shift, 12);
  const r = parseMailFile('v4.msg', bytes);
  assert.equal(r.ok, true);
  assert.equal(r.subject, 'Version four');
  assert.equal(r.body, 'z'.repeat(5000) + '\n');
});

test('msg: 8-bit strings in the message code page (windows-1255)', () => {
  const heb = (s) => new Uint8Array([...s].map((c) => { const n = c.codePointAt(0); return n >= 0x5d0 && n <= 0x5ea ? n - 0x5d0 + 0xe0 : n; }));
  const bytes = buildMsg({ subject8: new Uint8Array([...heb('תקציב'), 0]), body8: new Uint8Array([...heb('שלום'), 0]), codepage: 1255 });
  const r = parseMailFile('ansi.msg', bytes);
  assert.equal(r.ok, true);
  assert.equal(r.subject, 'תקציב');
  assert.equal(r.body, 'שלום\n');
});

test('msg: no plain text, HTML body (binary, in the internet code page) reduced to text', () => {
  const html = new Uint8Array([...Buffer.from('<html><body><p>Hello</p><p>'), 0xf9, 0xec, 0xe5, 0xed, ...Buffer.from(' &amp; bye</p></body></html>')]);
  const r = parseMailFile('html.msg', buildMsg({ subject: 'HTML only', html, internetCp: 1255 }));
  assert.equal(r.ok, true);
  assert.equal(r.body, 'Hello\n\nשלום & bye\n');
});

test('msg: HTML body as a Unicode string', () => {
  const r = parseMailFile('html16.msg', buildMsg({ subject: 'HTML 16', htmlUnicode: '<div>One<br>Two</div>' }));
  assert.equal(r.body, 'One\nTwo\n');
});

test('msg: only compressed RTF gives the "open the original" sentence', () => {
  const r = parseMailFile('rtf.msg', buildMsg({ subject: 'RTF only', rtf: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) }));
  assert.equal(r.ok, true);
  assert.equal(r.body, RTF_ONLY_TEXT + '\n');
});

test('msg: no date gives an empty date (the store then uses today); an Exchange address is skipped for an SMTP one', () => {
  const r = parseMailFile('nodate.msg', buildMsg({ subject: 'No date', senderName: 'Amir', senderEmail: '/O=EXCHANGELABS/OU=EXCHANGE/CN=RECIPIENTS/CN=AMIR', sentRepEmail: 'amir@example.org' }));
  assert.equal(r.date, '');
  assert.equal(r.from, 'Amir <amir@example.org>');
});

test('msg: an Office file that is not a mail is refused', () => {
  const bytes = buildCompoundFile([{ name: 'WordDocument', bytes: new Uint8Array(100) }]);
  refusedFast('report.msg', bytes, /not an Outlook mail/);
});

// ---------- refusals and damaged files ----------

test('a file that is neither .msg nor .eml is refused with a sentence', () => {
  refusedFast('budget.pdf', Buffer.from('%PDF-1.4'), /"budget\.pdf" is not a mail/);
  refusedFast('notes', Buffer.from('x'), /only Outlook mails \(\.msg\) and saved mails \(\.eml\)/);
  refusedFast('fake.msg', Buffer.from('Subject: hi\r\n\r\nbody'), /not an Outlook mail file/);
  refusedFast('random.eml', Buffer.from([0, 1, 2, 3, 255, 254, 10, 10, 65]), /does not look like a saved mail/);
  refusedFast('note.eml', Buffer.from('Note: this is not a mail\n\ntext'), /no mail headers/);
});

test('damaged: an empty file', () => {
  refusedFast('empty.msg', new Uint8Array(0), /is empty/);
  refusedFast('empty.eml', Buffer.alloc(0), /is empty/);
});

test('damaged: truncated files', () => {
  const big = buildMsg({ subject: 'Truncated', body: 'x'.repeat(70000) });
  refusedFast('half.msg', big.subarray(0, big.length >> 1), /damaged/);
  refusedFast('header-only.msg', big.subarray(0, 512), /damaged/);
  refusedFast('short.msg', big.subarray(0, 300), /ends too early/);
  const small = buildMsg({ subject: 'Small', body: 'hi' });
  refusedFast('small-cut.msg', small.subarray(0, 1600), /damaged/);
});

function setFat(buf, sector, value) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const ss = 1 << dv.getUint16(0x1e, true);
  const per = ss / 4;
  const fatSector = dv.getUint32(0x4c + 4 * Math.floor(sector / per), true);
  dv.setUint32((fatSector + 1) * ss + 4 * (sector % per), value, true);
}

test('damaged: a FAT chain that loops', () => {
  const a = buildMsg({ subject: 'Loop', body: 'x'.repeat(70000) });
  setFat(a, header(a).firstDir, header(a).firstDir); // the directory chain points at itself
  refusedFast('dirloop.msg', a, /loops/);
  const b = buildMsg({ subject: 'Loop', body: 'x'.repeat(70000) });
  // The body stream is the last thing written: point its last sector back to its first.
  const lastSector = b.length / 512 - 2, bodySectors = Math.ceil(140002 / 512);
  setFat(b, lastSector, lastSector - bodySectors + 1);
  refusedFast('bodyloop.msg', b, /loops/);
});

test('damaged: a mini FAT chain that loops', () => {
  const a = buildMsg({ subject: 'Mini loop', body: 'a'.repeat(300) });
  const dv = new DataView(a.buffer);
  const miniFatOff = (header(a).firstMiniFat + 1) * 512;
  for (let i = 0; i < 128; i++) if (dv.getUint32(miniFatOff + 4 * i, true) === 0xfffffffe) { dv.setUint32(miniFatOff + 4 * i, i, true); }
  refusedFast('miniloop.msg', a, /loops/);
});

test('damaged: a DIFAT chain that loops', () => {
  const a = buildMsg({ subject: 'DIFAT loop', body: 'y'.repeat(4000000) });
  const dv = new DataView(a.buffer);
  const difat = dv.getUint32(0x44, true);
  dv.setUint32((difat + 1) * 512 + 508, difat, true); // the DIFAT sector names itself as the next one
  dv.setUint32(0x2c, dv.getUint32(0x2c, true) + 200, true); // and the header asks for more FAT sectors than it lists
  refusedFast('difatloop.msg', a, /loops/);
});

test('damaged: random bytes after the OLE signature, and a real header over random sectors', () => {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed >>> 24; };
  const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  for (let n = 0; n < 40; n++) {
    const b = new Uint8Array(512 * (2 + (n % 30)));
    for (let i = 0; i < b.length; i++) b[i] = rnd();
    b.set(sig, 0);
    refusedFast(`random-${n}.msg`, b);
  }
  // Keep a valid header and scramble the rest: the result must be a sentence or a mail, never a throw.
  const good = buildMsg({ subject: 'Fuzz', senderName: 'X', body: 'b'.repeat(6000) });
  for (let n = 0; n < 200; n++) {
    const b = good.slice();
    const flips = 1 + (n % 20);
    for (let k = 0; k < flips; k++) b[512 + ((rnd() << 8 | rnd()) % (b.length - 512))] = rnd();
    if (n % 7 === 0) for (let i = 0x2c; i < 0x4c; i++) b[i] = rnd();
    const t0 = Date.now();
    const r = parseMailFile('fuzz.msg', b);
    assert.ok(Date.now() - t0 < 1000);
    assert.equal(typeof r.ok, 'boolean');
    if (!r.ok) assert.match(r.error, /\.$/);
  }
});

test('the 25 MB limit', () => {
  refusedFast('huge.eml', new Uint8Array(25 * 1024 * 1024 + 1), /too large/);
});

// ---------- names and HTML ----------

test('safeFileName: no folders, no reserved Windows names, nothing hidden or too long', () => {
  assert.equal(safeFileName('Budget Q1.msg'), 'Budget Q1.msg');
  assert.equal(safeFileName('..\\..\\evil.msg'), 'evil.msg');
  assert.equal(safeFileName('../../etc/passwd.eml'), 'passwd.eml');
  assert.equal(safeFileName('CON.msg'), '_CON.msg');
  assert.equal(safeFileName('lpt1.eml'), '_lpt1.eml');
  assert.equal(safeFileName('nul.txt.msg'), '_nul.txt.msg');
  assert.equal(safeFileName('.hidden.msg'), 'hidden.msg');
  assert.equal(safeFileName('RE: what? <now>.msg'), 'RE_ what_ _now_.msg');
  assert.equal(safeFileName('trailing dots... .msg'), 'trailing dots.msg');
  assert.equal(safeFileName('.msg'), 'msg');
  assert.equal(safeFileName('שאלון.MSG'), 'שאלון.msg');
  assert.ok(safeFileName('a'.repeat(300) + '.eml').length <= 104);
  assert.equal(uniqueFileName('a.msg', new Set(['a.msg', 'a-2.msg'])), 'a-3.msg');
  assert.equal(uniqueFileName('A.msg', new Set(['a.msg'])), 'A-2.msg');
});

test('htmlToText survives unclosed tags and comments quickly', () => {
  const t0 = Date.now();
  htmlToText('<'.repeat(200000) + '<!--'.repeat(50000) + '<script>'.repeat(10000));
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(htmlToText('a<!-- x -->b<br/>c &lt;d&gt; &#x5D0;'), 'ab\nc <d> א');
});

test('utf16 helper adds the terminating null like Outlook', () => {
  assert.equal(utf16('ab').length, 6);
});
