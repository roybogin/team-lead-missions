// A minimal OLE2 compound-file writer, for building .msg fixtures in memory.
// buildCompoundFile(entries, { sectorShift }) where an entry is { name, bytes } (a stream)
// or { name, children: [...] } (a storage). Streams under 4096 bytes go to the mini stream.
// It writes a DIFAT chain when the FAT needs more than 109 sectors.
// buildMsg(fields) wraps it with the MAPI property streams an Outlook mail has.

const ENDOFCHAIN = 0xfffffffe, FREESECT = 0xffffffff, FATSECT = 0xfffffffd, DIFSECT = 0xfffffffc, NOSTREAM = 0xffffffff;
const CUTOFF = 4096;

export function buildCompoundFile(top, { sectorShift = 9 } = {}) {
  const ss = 1 << sectorShift;
  const per = ss / 4;

  // Flatten the tree: entry 0 is the root; each storage's children are a right-leaning sibling list.
  const dir = [{ name: 'Root Entry', type: 5, left: NOSTREAM, right: NOSTREAM, child: NOSTREAM, start: ENDOFCHAIN, size: 0 }];
  const add = (list, parentIdx) => {
    let prev = null;
    for (const e of list) {
      const idx = dir.length;
      const d = { name: e.name, type: e.children ? 1 : 2, left: NOSTREAM, right: NOSTREAM, child: NOSTREAM, start: ENDOFCHAIN, size: 0, bytes: e.bytes };
      dir.push(d);
      if (prev == null) dir[parentIdx].child = idx; else dir[prev].right = idx;
      prev = idx;
      if (e.children) add(e.children, idx);
    }
  };
  add(top, 0);

  // Mini stream.
  const small = dir.filter((d) => d.type === 2 && d.bytes.length > 0 && d.bytes.length < CUTOFF);
  const big = dir.filter((d) => d.type === 2 && d.bytes.length >= CUTOFF);
  const miniFat = [];
  const miniParts = [];
  for (const d of small) {
    const n = Math.ceil(d.bytes.length / 64);
    d.start = miniFat.length;
    d.size = d.bytes.length;
    for (let i = 0; i < n; i++) miniFat.push(i === n - 1 ? ENDOFCHAIN : miniFat.length + 1);
    const padded = new Uint8Array(n * 64);
    padded.set(d.bytes);
    miniParts.push(padded);
  }
  const miniStream = concat(miniParts);

  const nDir = Math.ceil((dir.length * 128) / ss);
  const nMiniFat = Math.ceil((miniFat.length * 4) / ss);
  const nMiniStream = Math.ceil(miniStream.length / ss);
  const nBig = big.reduce((s, d) => s + Math.ceil(d.bytes.length / ss), 0);
  const data = nDir + nMiniFat + nMiniStream + nBig;
  let nFat = 1, nDifat = 0;
  for (;;) {
    const needFat = Math.ceil((data + nFat + nDifat) / per);
    const needDifat = needFat > 109 ? Math.ceil((needFat - 109) / (per - 1)) : 0;
    if (needFat === nFat && needDifat === nDifat) break;
    nFat = needFat; nDifat = needDifat;
  }

  const total = nFat + nDifat + data;
  const fat = new Uint32Array(nFat * per).fill(FREESECT);
  let next = 0;
  const take = (n, mark) => {
    const first = next;
    for (let i = 0; i < n; i++) fat[next + i] = mark !== undefined ? mark : i === n - 1 ? ENDOFCHAIN : next + i + 1;
    next += n;
    return n ? first : ENDOFCHAIN;
  };
  const fatStart = take(nFat, FATSECT);
  const difatStart = take(nDifat, DIFSECT);
  const dirStart = take(nDir);
  const miniFatStart = take(nMiniFat);
  const miniStreamStart = take(nMiniStream);
  for (const d of big) { d.start = take(Math.ceil(d.bytes.length / ss)); d.size = d.bytes.length; }
  dir[0].start = miniStream.length ? miniStreamStart : ENDOFCHAIN;
  dir[0].size = miniStream.length;

  const out = new Uint8Array(ss + total * ss);
  const dv = new DataView(out.buffer);
  const at = (s) => (s + 1) * ss;

  // Header.
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  dv.setUint16(0x18, 0x3e, true);
  dv.setUint16(0x1a, sectorShift === 12 ? 4 : 3, true);
  dv.setUint16(0x1c, 0xfffe, true);
  dv.setUint16(0x1e, sectorShift, true);
  dv.setUint16(0x20, 6, true);
  dv.setUint32(0x28, sectorShift === 12 ? nDir : 0, true);
  dv.setUint32(0x2c, nFat, true);
  dv.setUint32(0x30, dirStart, true);
  dv.setUint32(0x38, CUTOFF, true);
  dv.setUint32(0x3c, nMiniFat ? miniFatStart : ENDOFCHAIN, true);
  dv.setUint32(0x40, nMiniFat, true);
  dv.setUint32(0x44, nDifat ? difatStart : ENDOFCHAIN, true);
  dv.setUint32(0x48, nDifat, true);
  for (let i = 0; i < 109; i++) dv.setUint32(0x4c + 4 * i, i < nFat ? fatStart + i : FREESECT, true);

  // DIFAT sectors.
  for (let k = 0; k < nDifat; k++) {
    const off = at(difatStart + k);
    for (let i = 0; i < per - 1; i++) {
      const f = 109 + k * (per - 1) + i;
      dv.setUint32(off + 4 * i, f < nFat ? fatStart + f : FREESECT, true);
    }
    dv.setUint32(off + ss - 4, k === nDifat - 1 ? ENDOFCHAIN : difatStart + k + 1, true);
  }
  // FAT, directory, mini FAT and mini stream sectors each follow one another, so their chains run 1, 2, 3 ...
  for (let k = 0; k < nFat; k++) for (let i = 0; i < per; i++) dv.setUint32(at(fatStart + k) + 4 * i, fat[k * per + i], true);
  // Directory.
  for (let i = 0; i < nDir * (ss / 128); i++) {
    const off = at(dirStart) + i * 128;
    const d = dir[i];
    if (!d) { dv.setUint32(off + 0x44, NOSTREAM, true); dv.setUint32(off + 0x48, NOSTREAM, true); dv.setUint32(off + 0x4c, NOSTREAM, true); continue; }
    const name = d.name.slice(0, 31);
    for (let c = 0; c < name.length; c++) dv.setUint16(off + 2 * c, name.charCodeAt(c), true);
    dv.setUint16(off + 0x40, (name.length + 1) * 2, true);
    out[off + 0x42] = d.type;
    out[off + 0x43] = 1;
    dv.setUint32(off + 0x44, d.left, true);
    dv.setUint32(off + 0x48, d.right, true);
    dv.setUint32(off + 0x4c, d.child, true);
    dv.setUint32(off + 0x74, d.type === 1 ? 0 : d.start, true);
    dv.setUint32(off + 0x78, d.size, true);
  }
  // Mini FAT, mini stream, big streams.
  for (let i = 0; i < miniFat.length; i++) dv.setUint32(at(miniFatStart) + 4 * i, miniFat[i], true);
  for (let i = miniFat.length; i < nMiniFat * per; i++) dv.setUint32(at(miniFatStart) + 4 * i, FREESECT, true);
  if (miniStream.length) out.set(miniStream, at(miniStreamStart));
  for (const d of big) out.set(d.bytes, at(d.start));
  return out;
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export const utf16 = (s) => { const b = Buffer.from(s + '\0', 'utf16le'); return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); };
const bytes = (x) => (typeof x === 'string' ? new Uint8Array(Buffer.from(x, 'utf8')) : x);
const hex = (n) => n.toString(16).toUpperCase().padStart(4, '0');
const filetime = (date) => BigInt(date.getTime() + 11644473600000) * 10000n;

// fields: subject, subject8 (bytes), codepage, senderName, senderSmtp, senderEmail, sentRepEmail, body, body8 (bytes),
// html (string or bytes for 10130102), htmlUnicode (string for 1013001F), rtf (bytes), submitTime, deliveryTime (Date),
// internetCp, sectorShift, recipients (true adds a recipient storage).
export function buildMsg(f = {}) {
  const streams = [];
  const uni = (id, s) => { if (s != null) streams.push({ name: `__substg1.0_${hex(id)}001F`, bytes: utf16(s) }); };
  const bin = (name, b) => { if (b != null) streams.push({ name, bytes: bytes(b) }); };
  streams.push({ name: '__substg1.0_001A001F', bytes: utf16('IPM.Note') });
  uni(0x0037, f.subject);
  if (f.subject8) bin('__substg1.0_0037001E', f.subject8);
  uni(0x0c1a, f.senderName);
  uni(0x5d01, f.senderSmtp);
  uni(0x0c1f, f.senderEmail);
  uni(0x0065, f.sentRepEmail);
  uni(0x1000, f.body);
  if (f.body8) bin('__substg1.0_1000001E', f.body8);
  if (f.html != null) bin('__substg1.0_10130102', f.html);
  uni(0x1013, f.htmlUnicode);
  if (f.rtf) bin('__substg1.0_10090102', f.rtf);

  const fixed = [];
  if (f.submitTime) fixed.push([0x00390040, filetime(f.submitTime)]);
  if (f.deliveryTime) fixed.push([0x0e060040, filetime(f.deliveryTime)]);
  if (f.codepage != null) fixed.push([0x3ffd0003, BigInt(f.codepage)]);
  if (f.internetCp != null) fixed.push([0x3fde0003, BigInt(f.internetCp)]);
  const props = new Uint8Array(32 + 16 * fixed.length);
  const pdv = new DataView(props.buffer);
  fixed.forEach(([tag, v], i) => {
    pdv.setUint32(32 + 16 * i, tag, true);
    pdv.setUint32(32 + 16 * i + 4, 6, true);
    pdv.setBigUint64(32 + 16 * i + 8, v, true);
  });
  streams.push({ name: '__properties_version1.0', bytes: props });
  if (f.recipients) {
    streams.push({ name: '__recip_version1.0_#00000000', children: [
      { name: '__substg1.0_3001001F', bytes: utf16('Noa Example') },
      { name: '__substg1.0_39FE001F', bytes: utf16('noa@example.org') },
      { name: '__properties_version1.0', bytes: new Uint8Array(8) },
    ] });
  }
  return buildCompoundFile(streams, { sectorShift: f.sectorShift || 9 });
}
