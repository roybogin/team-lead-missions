// Read a dropped mail file: a saved mail (.eml, RFC 5322 / MIME) or an Outlook mail (.msg, an OLE2
// compound file holding MAPI properties). No file access here.
//
// parseMailFile(name, bytes) returns { ok: true, subject, from, date, body } or { ok: false, error }.
// `date` is YYYY-MM-DD in local time, or '' when the file carries no date. It never throws: a damaged
// file gives a sentence, and every loop over sectors, chains and parts is bounded.

export const MAIL_FILE_LIMIT = 25 * 1024 * 1024;
export const RTF_ONLY_TEXT = 'The text could not be read from this mail. Open the original file.';

class MailError extends Error {}
const fail = (error) => ({ ok: false, error });

const extOf = (name) => { const m = /\.([^.\\/]*)$/.exec(String(name || '')); return m ? '.' + m[1].toLowerCase() : ''; };
const quoted = (name) => `"${String(name || 'The file').split(/[\\/]/).pop()}"`;

export function parseMailFile(name, bytes) {
  const label = quoted(name);
  try {
    const ext = extOf(name);
    if (ext !== '.msg' && ext !== '.eml') return fail(`${label} is not a mail: only Outlook mails (.msg) and saved mails (.eml) can be attached.`);
    const buf = toBytes(bytes);
    if (!buf) return fail(`${label} could not be read.`);
    if (!buf.length) return fail(`${label} is empty.`);
    if (buf.length > MAIL_FILE_LIMIT) return fail(`${label} is too large (the limit is 25 MB).`);
    const ole = buf.length >= 8 && OLE_SIGNATURE.every((b, i) => buf[i] === b);
    let mail;
    if (ole) mail = readMsg(buf, label);
    else if (ext === '.msg') return fail(`${label} is not an Outlook mail file; it may be damaged. Drag the mail out of Outlook again.`);
    else mail = readEml(buf, label);
    return { ok: true, subject: oneLine(mail.subject), from: oneLine(mail.from), date: mail.date || '', body: cleanBody(mail.body) };
  } catch (e) {
    if (e instanceof MailError) return fail(e.message);
    return fail(`${label} could not be read; it seems to be damaged.`);
  }
}

// ---------- small text helpers ----------

function toBytes(b) {
  if (b instanceof Uint8Array) return b;
  if (b instanceof ArrayBuffer) return new Uint8Array(b);
  if (ArrayBuffer.isView(b)) return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  return null;
}

// One byte per character, 0x00-0xFF (true ISO-8859-1, unlike TextDecoder's "latin1").
function binaryString(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return out;
}
function bytesOf(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function decoderFor(label) {
  try { return new TextDecoder(label); } catch { return null; }
}
const isUtf8 = (bytes) => { try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return true; } catch { return false; } };
const hasHigh = (bytes) => { for (let i = 0; i < bytes.length; i++) if (bytes[i] > 0x7f) return true; return false; };

// Decode bytes in a named charset. Unknown or missing charsets: UTF-8 when valid, else windows-1252.
function decodeText(bytes, charset) {
  let label = String(charset || '').trim().toLowerCase().replace(/^["']|["']$/g, '').replace(/\*.*$/, '');
  if (!label || label === 'us-ascii' || label === 'ascii' || label === 'unknown-8bit' || label === 'x-unknown') {
    if (!hasHigh(bytes)) return new TextDecoder('utf-8').decode(bytes);
    label = isUtf8(bytes) ? 'utf-8' : 'windows-1252';
  }
  const d = decoderFor(label);
  if (d) return d.decode(bytes);
  return new TextDecoder(isUtf8(bytes) ? 'utf-8' : 'windows-1252').decode(bytes);
}

function oneLine(s) {
  return String(s || '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function cleanBody(s) {
  let t = String(s || '').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  t = t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  t = t.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').replace(/\s+$/, '');
  return t ? t + '\n' : '';
}

function localDate(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  if (isNaN(d) || d.getFullYear() < 1980 || d.getFullYear() > 2200) return '';
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// ASCII-only lower case, so indexes stay the same as in the original text.
const asciiLower = (s) => s.replace(/[A-Z]+/g, (c) => c.toLowerCase());

// ---------- HTML to text ----------

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™', hellip: '…',
  mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•',
  middot: '·', euro: '€', pound: '£', shy: '', zwnj: '', zwj: '', lrm: '', rlm: '', deg: '°', times: '×',
};
function decodeEntities(s) {
  return s.replace(/&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z]{2,8});?/g, (all, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (n === 0xa0) return ' ';
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return '�';
      return String.fromCodePoint(n);
    }
    const v = ENTITIES[e.toLowerCase()];
    return v === undefined ? all : v;
  });
}

const BLOCK_TAGS = new Set(['p', 'div', 'br', 'tr', 'ul', 'ol', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'hr', 'section', 'article', 'header', 'footer', 'dt', 'dd', 'title']);
const DROP_WHOLE = ['script', 'style', 'head', 'xml'];

export function htmlToText(html) {
  const src = String(html || '');
  const low = asciiLower(src);
  let out = '';
  let pos = 0;
  const text = (s) => { if (s) out += decodeEntities(s.replace(/[ \t\r\n\f]+/g, ' ')); };
  while (pos < src.length) {
    const lt = src.indexOf('<', pos);
    if (lt < 0) { text(src.slice(pos)); break; }
    text(src.slice(pos, lt));
    if (low.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      pos = end < 0 ? src.length : end + 3;
      continue;
    }
    const gt = src.indexOf('>', lt + 1);
    if (gt < 0) { text(src.slice(lt)); break; }
    const tagM = /^<\/?\s*([a-z][a-z0-9:-]*)/.exec(low.slice(lt, Math.min(gt + 1, lt + 40)));
    const tag = tagM ? tagM[1] : '';
    const closing = low[lt + 1] === '/';
    pos = gt + 1;
    if (!closing && DROP_WHOLE.includes(tag)) {
      const end = low.indexOf('</' + tag, pos);
      if (end < 0) { pos = src.length; break; }
      const endGt = src.indexOf('>', end);
      pos = endGt < 0 ? src.length : endGt + 1;
      continue;
    }
    if (tag === 'li' && !closing) out += '\n- ';
    else if (BLOCK_TAGS.has(tag)) out += '\n';
    else if ((tag === 'td' || tag === 'th') && !closing) out += ' ';
  }
  return out.split('\n').map((l) => l.replace(/[ \u00a0]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---------- .eml ----------

function splitEntity(s) {
  // Headers end at the first empty line.
  let i = 0;
  let headerEnd = -1, bodyStart = s.length;
  if (s.startsWith('\r\n') || s.startsWith('\n')) return { headers: new Map(), body: s.replace(/^\r?\n/, ''), any: false };
  for (;;) {
    const nl = s.indexOf('\n', i);
    if (nl < 0) { headerEnd = s.length; break; }
    const next = nl + 1;
    if (s.startsWith('\r\n', next)) { headerEnd = nl; bodyStart = next + 2; break; }
    if (s[next] === '\n') { headerEnd = nl; bodyStart = next + 1; break; }
    i = next;
  }
  const headers = new Map();
  let last = null, any = false;
  for (const line of s.slice(0, headerEnd).split('\n').map((l) => l.replace(/\r$/, ''))) {
    if (/^[ \t]/.test(line) && last) { last.v += ' ' + line.trim(); continue; }
    const m = /^([!-9;-~]+)[ \t]*:(.*)$/.exec(line);
    if (!m) { last = null; continue; }
    any = true;
    const key = m[1].toLowerCase();
    if (!headers.has(key)) headers.set(key, []);
    last = { v: m[2].trim() };
    headers.get(key).push(last);
  }
  const get = new Map([...headers].map(([k, list]) => [k, list.map((x) => x.v)]));
  return { headers: get, body: s.slice(bodyStart), any };
}
const header = (h, key) => (h.get(key) || [])[0] || '';

// RFC 2047 encoded words; raw 8-bit header text is read as UTF-8, else windows-1252.
export function decodeHeader(value) {
  const s = String(value || '');
  const re = /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g;
  let out = '', last = 0, m, pend = null;
  const flush = () => { if (pend) { out += decodeText(new Uint8Array(pend.bytes), pend.charset); pend = null; } };
  const raw = (t) => { if (!t) return; flush(); const b = bytesOf(t); out += hasHigh(b) ? decodeText(b, '') : t; };
  while ((m = re.exec(s))) {
    const gap = s.slice(last, m.index);
    if (!(pend && /^\s*$/.test(gap))) raw(gap);
    const charset = m[1].replace(/\*.*$/, '').toLowerCase();
    let bytes;
    if (m[2].toLowerCase() === 'b') bytes = base64Bytes(m[3]);
    else bytes = bytesOf(m[3].replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (x, h) => String.fromCharCode(parseInt(h, 16))));
    // Adjacent words in one charset are joined first: senders split a character across two words.
    if (pend && pend.charset !== charset) flush();
    if (!pend) pend = { charset, bytes: [] };
    for (const b of bytes) pend.bytes.push(b);
    last = m.index + m[0].length;
  }
  raw(s.slice(last));
  flush();
  return out;
}

function base64Bytes(s) {
  const clean = String(s).replace(/[^A-Za-z0-9+/]/g, '');
  const out = [];
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let acc = 0, bits = 0;
  for (let i = 0; i < clean.length; i++) {
    acc = (acc << 6) | A.indexOf(clean[i]);
    bits += 6;
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); }
    acc &= 0xffff;
  }
  return new Uint8Array(out);
}
function base64Decode(s) {
  if (typeof Buffer !== 'undefined') { const b = Buffer.from(s.replace(/[^A-Za-z0-9+/]/g, ''), 'base64'); return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); }
  return base64Bytes(s);
}
function qpDecode(s) {
  return bytesOf(s.replace(/=[ \t]*\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (x, h) => String.fromCharCode(parseInt(h, 16))));
}

// "type/sub; a=b; c="d"" -> { value: 'type/sub', params: { a: 'b', c: 'd' } }
function parseParams(v) {
  const s = String(v || '');
  const parts = [];
  let cur = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') q = !q;
    if (c === '\\' && q && i + 1 < s.length) { cur += s[++i]; continue; }
    if (c === ';' && !q) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  const params = {};
  for (const p of parts.slice(1)) {
    const i = p.indexOf('=');
    if (i < 0) continue;
    const k = p.slice(0, i).trim().toLowerCase();
    let val = p.slice(i + 1).trim().replace(/^"(.*)"$/s, '$1');
    if (k.endsWith('*')) { const m = /^([^']*)'[^']*'(.*)$/.exec(val); if (m) { val = decodeText(bytesOf(m[2].replace(/%([0-9A-Fa-f]{2})/g, (x, h) => String.fromCharCode(parseInt(h, 16)))), m[1]); } params[k.slice(0, -1)] = val; continue; }
    params[k] = val;
  }
  return { value: parts[0].trim().toLowerCase(), params };
}

function splitMultipart(body, boundary) {
  const delim = '--' + boundary;
  const parts = [];
  let pos = 0, start = -1;
  for (let guard = 0; guard < 10000; guard++) {
    const at = body.indexOf(delim, pos);
    if (at < 0) break;
    pos = at + delim.length;
    if (at > 0 && body[at - 1] !== '\n') continue;
    const close = body.startsWith('--', pos);
    if (start >= 0) {
      let end = at;
      if (body[end - 1] === '\n') end--;
      if (body[end - 1] === '\r') end--;
      parts.push(body.slice(start, Math.max(start, end)));
    }
    if (close) { start = -1; break; }
    const nl = body.indexOf('\n', pos);
    if (nl < 0) { start = -1; break; }
    start = nl + 1;
    pos = start;
  }
  if (start >= 0) parts.push(body.slice(start));
  return parts;
}

function partText(h, body, type) {
  const cte = header(h, 'content-transfer-encoding').trim().toLowerCase();
  const bytes = cte === 'base64' ? base64Decode(body) : cte === 'quoted-printable' ? qpDecode(body) : bytesOf(body);
  let charset = type.params.charset;
  if (!charset && type.value === 'text/html') {
    const m = /<meta[^>]{0,200}charset\s*=\s*["']?([A-Za-z0-9._:-]+)/i.exec(binaryString(bytes.subarray(0, 4096)));
    if (m) charset = m[1];
  }
  return decodeText(bytes, charset);
}

function collectParts(h, body, depth, out) {
  if (depth > 20 || out.count++ > 500) return;
  const raw = header(h, 'content-type');
  const type = parseParams(raw || 'text/plain');
  const disposition = parseParams(header(h, 'content-disposition')).value;
  if (type.value.startsWith('multipart/')) {
    if (!type.params.boundary) { return; }
    for (const p of splitMultipart(body, type.params.boundary)) {
      const e = splitEntity(p);
      collectParts(e.headers, e.body, depth + 1, out);
    }
    return;
  }
  if (disposition === 'attachment') return;
  if (type.value === 'text/plain' || (!raw && depth === 0)) out.plain.push(partText(h, body, type));
  else if (type.value === 'text/html') out.html.push(partText(h, body, type));
}

function formatAddress(s) {
  const v = oneLine(s);
  const m = /^(.*?)\s*<([^<>]*)>\s*$/.exec(v);
  if (!m) return v.replace(/^"(.*)"$/, '$1');
  const name = m[1].trim().replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1').trim();
  const addr = m[2].trim();
  if (!name || name === addr) return addr;
  return addr ? `${name} <${addr}>` : name;
}

function readEml(buf, label) {
  const s = binaryString(buf);
  const e = splitEntity(s);
  const known = ['from', 'subject', 'date', 'message-id', 'received', 'mime-version', 'to', 'return-path'];
  if (!e.any || !known.some((k) => e.headers.has(k))) {
    throw new MailError(`${label} does not look like a saved mail: it has no mail headers (From, Subject, Date).`);
  }
  const out = { plain: [], html: [], count: 0 };
  collectParts(e.headers, e.body, 0, out);
  const body = out.plain.length ? out.plain.join('\n\n') : out.html.map(htmlToText).join('\n\n');
  const dateRaw = header(e.headers, 'date').replace(/\([^()]*\)/g, ' ').trim();
  return {
    subject: decodeHeader(header(e.headers, 'subject')),
    from: formatAddress(decodeHeader(header(e.headers, 'from'))),
    date: dateRaw ? localDate(Date.parse(dateRaw)) : '',
    body,
  };
}

// ---------- .msg: the compound file ----------

const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const MAXREGSECT = 0xfffffffa;
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

// Opens an OLE2 compound file. Returns { entries, children(i), read(entry) }.
export function openCompoundFile(buf, label = 'The file') {
  const bad = (why) => new MailError(`${label} could not be read: the file is damaged (${why}).`);
  if (buf.length < 512) throw bad('it ends too early');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u16 = (o) => dv.getUint16(o, true);
  const u32 = (o) => dv.getUint32(o, true);
  if (u16(0x1c) !== 0xfffe) throw bad('its byte order mark is wrong');
  const shift = u16(0x1e);
  if (shift !== 9 && shift !== 12) throw bad('its sector size is not 512 or 4096');
  if (u16(0x20) !== 6) throw bad('its mini sector size is not 64');
  const ss = 1 << shift;
  const per = ss / 4;
  const nFat = u32(0x2c), firstDir = u32(0x30), cutoff = u32(0x38);
  const firstMiniFat = u32(0x3c), nMiniFat = u32(0x40), firstDifat = u32(0x44), nDifat = u32(0x48);
  if (cutoff !== 4096) throw bad('its mini stream cutoff is not 4096');
  const sectorCount = Math.ceil((buf.length - ss) / ss); // sectors that start inside the file
  if (sectorCount <= 0) throw bad('it ends too early');
  if (nFat === 0 || nFat > sectorCount) throw bad('its sector table size is impossible');
  if (nDifat > sectorCount) throw bad('its sector table index size is impossible');

  const sectorAt = (s, what) => {
    if (s > MAXREGSECT || s >= sectorCount) throw bad(`${what} points outside the file`);
    const off = (s + 1) * ss;
    return off;
  };

  // FAT sector numbers: 109 in the header, the rest in the DIFAT chain.
  const fatSecs = [];
  for (let i = 0; i < 109 && fatSecs.length < nFat; i++) fatSecs.push(u32(0x4c + 4 * i));
  let d = firstDifat;
  const seenDifat = new Set();
  while (fatSecs.length < nFat) {
    if (d === ENDOFCHAIN || d === FREESECT) throw bad('its sector table is incomplete');
    if (seenDifat.has(d) || seenDifat.size >= sectorCount) throw bad('the sector table index loops');
    seenDifat.add(d);
    const off = sectorAt(d, 'the sector table index');
    if (off + ss > buf.length) throw bad('it ends too early');
    for (let i = 0; i < per - 1 && fatSecs.length < nFat; i++) fatSecs.push(u32(off + 4 * i));
    d = u32(off + ss - 4);
  }
  const fat = new Uint32Array(nFat * per);
  fatSecs.forEach((s, k) => {
    const off = sectorAt(s, 'the sector table');
    if (off + ss > buf.length) throw bad('it ends too early');
    for (let i = 0; i < per; i++) fat[k * per + i] = u32(off + 4 * i);
  });

  const chain = (start, table, limit, what) => {
    const out = [];
    const seen = new Uint8Array(table.length);
    let s = start;
    while (s !== ENDOFCHAIN) {
      if (s >= table.length || s >= limit) throw bad(`${what} points outside the file`);
      if (seen[s]) throw bad(`${what} loops`);
      seen[s] = 1;
      out.push(s);
      s = table[s];
    }
    return out;
  };
  const readChain = (start, size, what) => {
    if (size > buf.length) throw bad(`${what} claims to be larger than the file`);
    if (size === 0 && (start === ENDOFCHAIN || start === FREESECT)) return new Uint8Array(0);
    const secs = chain(start, fat, sectorCount, `a sector chain of ${what}`);
    if (size == null) size = secs.length * ss;
    if (secs.length * ss < size) throw bad(`${what} is shorter than it claims`);
    const out = new Uint8Array(size);
    let at = 0;
    for (const s of secs) {
      if (at >= size) break;
      const off = (s + 1) * ss;
      const n = Math.min(ss, size - at);
      if (off + n > buf.length) throw bad('it ends too early');
      out.set(buf.subarray(off, off + n), at);
      at += n;
    }
    return out;
  };

  // Directory.
  const dirBytes = readChain(firstDir, null, 'the directory');
  const entries = [];
  const ddv = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
  const utf16 = new TextDecoder('utf-16le');
  for (let o = 0; o + 128 <= dirBytes.length; o += 128) {
    const nameLen = ddv.getUint16(o + 0x40, true);
    const type = dirBytes[o + 0x42];
    const name = nameLen >= 2 && nameLen <= 64 ? utf16.decode(dirBytes.subarray(o, o + nameLen - 2)) : '';
    const sizeHigh = ddv.getUint32(o + 0x7c, true);
    let size = ddv.getUint32(o + 0x78, true);
    if (shift === 12 && sizeHigh) size = Infinity; // larger than 4 GB: certainly damaged here
    entries.push({ index: entries.length, name, type, left: ddv.getUint32(o + 0x44, true), right: ddv.getUint32(o + 0x48, true), child: ddv.getUint32(o + 0x4c, true), start: ddv.getUint32(o + 0x74, true), size });
  }
  if (!entries.length || entries[0].type !== 5) throw bad('it has no root entry');
  const root = entries[0];

  // Mini stream and mini FAT.
  const miniStream = root.size > 0 ? readChain(root.start, root.size, 'the mini stream') : new Uint8Array(0);
  let miniFat = new Uint32Array(0);
  if (nMiniFat > 0 && firstMiniFat !== ENDOFCHAIN && firstMiniFat !== FREESECT) {
    if (nMiniFat > sectorCount) throw bad('its mini sector table size is impossible');
    const mf = readChain(firstMiniFat, null, 'the mini sector table');
    miniFat = new Uint32Array(mf.length / 4);
    const mdv = new DataView(mf.buffer, mf.byteOffset, mf.byteLength);
    for (let i = 0; i < miniFat.length; i++) miniFat[i] = mdv.getUint32(4 * i, true);
  }
  const miniCount = Math.ceil(miniStream.length / 64);
  const readMini = (start, size) => {
    const secs = chain(start, miniFat, miniCount, 'a mini sector chain');
    if (secs.length * 64 < size) throw bad('a small stream is shorter than it claims');
    const out = new Uint8Array(size);
    let at = 0;
    for (const s of secs) {
      if (at >= size) break;
      const off = s * 64;
      const n = Math.min(64, size - at);
      if (off + n > miniStream.length) throw bad('a small stream lies outside the mini stream');
      out.set(miniStream.subarray(off, off + n), at);
      at += n;
    }
    return out;
  };

  const read = (e) => {
    if (!e || e.size === 0) return new Uint8Array(0);
    if (!Number.isFinite(e.size) || e.size > buf.length) throw bad(`the stream ${e.name} claims to be larger than the file`);
    return e.size < cutoff ? readMini(e.start, e.size) : readChain(e.start, e.size, `the stream ${e.name}`);
  };

  // The children of a storage: walk its red-black tree, refusing loops.
  const children = (i) => {
    const out = [];
    const seen = new Set();
    const stack = [entries[i] ? entries[i].child : FREESECT];
    while (stack.length) {
      const c = stack.pop();
      if (c === FREESECT || c === ENDOFCHAIN) continue;
      if (c >= entries.length) throw bad('the directory points outside itself');
      if (seen.has(c) || c === i) throw bad('the directory tree loops');
      seen.add(c);
      const e = entries[c];
      out.push(e);
      stack.push(e.left, e.right);
    }
    return out;
  };

  return { entries, children, read };
}

// ---------- .msg: the Outlook properties ----------

const CODEPAGES = {
  65001: 'utf-8', 1200: 'utf-16le', 1201: 'utf-16be', 20127: 'us-ascii', 28591: 'iso-8859-1', 28592: 'iso-8859-2',
  28595: 'iso-8859-5', 28597: 'iso-8859-7', 28598: 'iso-8859-8', 38598: 'iso-8859-8-i', 28599: 'iso-8859-9', 28605: 'iso-8859-15',
  874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 20866: 'koi8-r', 21866: 'koi8-u',
  50220: 'iso-2022-jp', 51932: 'euc-jp', 54936: 'gb18030', 10000: 'macintosh',
};
const codepageLabel = (cp) => (cp >= 1250 && cp <= 1258 ? 'windows-' + cp : CODEPAGES[cp] || '');

// The Windows ("ANSI") code page that goes with a locale id, by primary language.
const ANSI_BY_LANGUAGE = {
  0x01: 1256, 0x02: 1251, 0x05: 1250, 0x08: 1253, 0x0d: 1255, 0x0e: 1250, 0x11: 932, 0x12: 949, 0x15: 1250, 0x18: 1250,
  0x19: 1251, 0x1a: 1250, 0x1b: 1250, 0x1e: 874, 0x1f: 1254, 0x20: 1256, 0x22: 1251, 0x23: 1251, 0x24: 1250, 0x25: 1257,
  0x26: 1257, 0x27: 1257, 0x29: 1256, 0x2a: 1258, 0x2f: 1251, 0x3f: 1251, 0x40: 1251, 0x43: 1251, 0x44: 1251, 0x50: 1251,
};
function ansiForLocale(lcid) {
  if (lcid == null) return null;
  const lang = lcid & 0x3ff;
  if (lang === 0x04) return [0x0404, 0x0c04, 0x1404].includes(lcid & 0xffff) ? 950 : 936;
  return ANSI_BY_LANGUAGE[lang] || null;
}
// A mail (internet) code page turned into the Windows code page Outlook uses for 8-bit strings.
const ANSI_FOR_INTERNET = { 50220: 932, 50221: 932, 50222: 932, 51932: 932, 28598: 1255, 38598: 1255, 28591: 1252, 20127: 1252, 28592: 1250, 28595: 1251, 20866: 1251, 21866: 1251, 28597: 1253, 28599: 1254, 51949: 949, 52936: 936 };

function readMsg(buf, label) {
  const cf = openCompoundFile(buf, label);
  const streams = new Map();
  for (const e of cf.children(0)) if (e.type === 2) streams.set(e.name.toUpperCase(), e);
  const names = [...streams.keys()];
  if (!names.some((n) => n.startsWith('__SUBSTG1.0_')) && !streams.has('__PROPERTIES_VERSION1.0')) {
    throw new MailError(`${label} is an Office file but not an Outlook mail.`);
  }
  const get = (name) => { const e = streams.get(name.toUpperCase()); return e ? cf.read(e) : null; };

  // Fixed-size properties: a 32-byte header, then 16-byte entries (tag, flags, 8-byte value).
  const fixed = new Map();
  const props = get('__properties_version1.0');
  if (props) {
    const pdv = new DataView(props.buffer, props.byteOffset, props.byteLength);
    for (let o = 32; o + 16 <= props.length; o += 16) {
      const tag = pdv.getUint32(o, true);
      fixed.set(tag >>> 16, { type: tag & 0xffff, lo: pdv.getUint32(o + 8, true), hi: pdv.getUint32(o + 12, true) });
    }
  }
  const long = (id) => { const p = fixed.get(id); return p && p.type === 0x0003 ? p.lo : null; };
  const time = (id) => {
    const p = fixed.get(id);
    if (!p || p.type !== 0x0040 || (!p.lo && !p.hi)) return '';
    return localDate((p.hi * 4294967296 + p.lo) / 10000 - 11644473600000);
  };
  // 8-bit strings: the message code page; without one, the code page of the message's locale,
  // then the mail's internet code page as Windows would map it.
  const icp = long(0x3fde);
  const stringCp = long(0x3ffd) ?? ansiForLocale(long(0x3ff1)) ?? (icp == null ? null : ANSI_FOR_INTERNET[icp] || icp);
  const internetCp = long(0x3fde) ?? long(0x3ffd);
  const hex = (id) => id.toString(16).toUpperCase().padStart(4, '0');
  const strip = (s) => s.replace(/\u0000+$/, '').replace(/\u0000/g, '');
  const str = (id) => {
    const u = get(`__substg1.0_${hex(id)}001F`);
    if (u && u.length) return strip(new TextDecoder('utf-16le').decode(u));
    const a = get(`__substg1.0_${hex(id)}001E`);
    if (a && a.length) { const end = a.indexOf(0); return strip(decodeText(end >= 0 ? a.subarray(0, end) : a, codepageLabel(stringCp))); }
    return '';
  };

  const subject = str(0x0037) || str(0x0e1d);
  const name = str(0x0c1a) || str(0x0042);
  const addresses = [str(0x5d01), str(0x0c1f), str(0x0065), str(0x5d02)].map((a) => a.trim()).filter(Boolean);
  const address = addresses.find((a) => a.includes('@')) || '';
  let from = name && address && name.toLowerCase() !== address.toLowerCase() ? `${name} <${address}>` : name || address;

  let body = str(0x1000);
  if (!body.trim()) {
    const htmlBin = get('__substg1.0_10130102');
    let html = '';
    if (htmlBin && htmlBin.length) {
      let cs = codepageLabel(internetCp);
      const m = /<meta[^>]{0,200}charset\s*=\s*["']?([A-Za-z0-9._:-]+)/i.exec(binaryString(htmlBin.subarray(0, 4096)));
      if (m) cs = m[1];
      html = decodeText(htmlBin, cs);
    } else {
      html = str(0x1013);
    }
    if (html.trim()) body = htmlToText(html);
  }
  if (!body.trim() && get('__substg1.0_10090102')) body = RTF_ONLY_TEXT;

  return { subject, from, date: time(0x0039) || time(0x0e06), body };
}

// ---------- the stored file name ----------

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

// A plain file name from a dropped file's name: no folders, no characters Windows refuses,
// no reserved device names, not hidden, not too long.
export function safeFileName(name) {
  let s = String(name || '').normalize('NFC').split(/[\\/]/).pop();
  s = s.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/^[\s.]+/, '').replace(/[\s.]+$/, '');
  const m = /\.[^.\s]{1,10}$/.exec(s);
  let ext = m ? m[0].toLowerCase() : '';
  let stem = (m ? s.slice(0, m.index) : s).replace(/[\s.]+$/, '');
  if (!stem) stem = 'mail';
  if (RESERVED.test(stem.split('.')[0].trim())) stem = '_' + stem;
  const chars = [...stem];
  if (chars.length > 100) stem = chars.slice(0, 100).join('').replace(/[\s.]+$/, '');
  return stem + ext;
}

// The name itself, or name-2, name-3 ... when it is taken (compared without case, as Windows does).
export function uniqueFileName(name, taken) {
  const has = (n) => taken.has(n.toLowerCase());
  if (!has(name)) return name;
  const m = /\.[^.]*$/.exec(name);
  const ext = m ? m[0] : '', stem = m ? name.slice(0, m.index) : name;
  for (let n = 2; n < 100000; n++) { const c = `${stem}-${n}${ext}`; if (!has(c)) return c; }
  throw new Error('Too many files with the same name.');
}
