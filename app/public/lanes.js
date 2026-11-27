// Draws lanes on a time axis as inline SVG: the one drawing behind the person page, the team timeline
// and the mission timeline (with each mission's own cycle row). It takes plain data and returns markup;
// it holds no state and reads no page.
//
//   drawLanes({ from, to, today, lanes: [{ label, items, attrs?, dim?, chips? }], width, labelWidth, split })
//   drawMissionRows({ from, to, today, rows: [{ id?, label, sub, items, attrs?, title? }], width, labelWidth, split, rowHeight })
//
// With `split` the lane labels are returned apart, as { labels, plot }, so a page can keep them in view
// while the plot scrolls; otherwise the result is one svg string.
//
// A lane item is { kind, from, to, sub, text, after, title, color, overdue, attrs, of, flat }:
//   kind    'work' (filled bar), 'away' (hatched), 'plan' (dashed bar), 'event' (dashed box with a star)
//           or 'cover' (hatching laid over the bar it names in `of`)
//   from/to dates (YYYY-MM-DD, both days included); an empty `to` runs to the end of the axis
//   sub     which row of the lane it sits on; without it overlapping items are stacked automatically
//           (`flat` items, such as absences, are not stacked: they fill the lane)
//   text    written on the bar when it fits (with `spill`, after the bar when it does not); `after` is written after the bar
//   title   the hover text; attrs are extra attributes, such as { 'data-open': 'M-003' }
// A lane label may carry `attrs` (for example { 'data-person': 'Dana' }) and `chips`: small dashed tags
// after the name, [{ text, title, attrs }].
//
// A mission row item is { kind, from, to, text, title, color, n, unknown, overdue }:
//   kind    'work' (a bar as thick as `n` people; `unknown` draws it grey), 'idle' (dotted line),
//           'blocked' (dashed line in the blocked colour) or 'plan' (dashed bar)
import { daysBetween, assignLanes, weekday } from '/lib/history.mjs';
import { addDays, shortDate } from '/lib/format.mjs';

const ROW = 16;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PALETTE = 8;

export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// One colour per mission id, stable between views (the colours are CSS variables, so dark mode follows).
export function missionColor(id) {
  const n = parseInt(String(id).replace(/\D/g, ''), 10) || 0;
  return 'var(--m' + (n % PALETTE) + ')';
}

// The drawing width that gives each day `px` pixels.
export const widthFor = (from, to, px, labelWidth = 0) => Math.round(labelWidth + 10 + (daysBetween(from, to) + 1) * px);

// What the board needs to let a bar be dragged: its change and which ends it may stretch (an end outside the axis may not).
const dragAttr = (it, f) => {
  const d = it.drag;
  if (!d) return '';
  const edges = (d.edges.includes('s') && d.from >= f.from ? 's' : '') + (d.edges.includes('e') && d.end <= f.to ? 'e' : '');
  return ' data-drag="' + esc(JSON.stringify({ ...d, edges })) + '"';
};
const attrText = (attrs) => Object.keys(attrs || {}).map((k) => ' ' + k + '="' + esc(attrs[k]) + '"').join('');
const textWidth = (s, per = 6) => per * String(s).length;

// Shared geometry. With wide days (7 px or more) the axis also marks every Sunday.
function frame({ from, to, today, width, labelWidth }) {
  const total = daysBetween(from, to) + 1;
  const plot = width - labelWidth - 10;
  const px = plot / total;
  const x = (d) => labelWidth + (daysBetween(from, d) / total) * plot;
  const weeks = px >= 7;
  const clip = (it) => {
    const a = it.from < from ? from : it.from;
    const b = !it.to || it.to > to ? to : it.to;
    return a > to || b < from || b < a ? null : { a, b };
  };
  return { from, to, today, width, labelWidth, total, plot, px, x, weeks, top: weeks ? 42 : 30, clip };
}

const DEFS = '<defs>' +
  '<pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" style="fill:var(--wash)"/><line x1="0" y1="0" x2="0" y2="6" style="stroke:var(--absent);stroke-width:2.4"/></pattern>' +
  '<pattern id="hatchover" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" style="stroke:var(--absent);stroke-width:2.4"/></pattern>' +
  '</defs>';

// Month lines and labels (and week lines when the days are wide), the shaded future, then the today line separately.
function axisSvg(f, bodyHeight) {
  let out = DEFS;
  const monthY = f.weeks ? f.top - 22 : f.top - 4;
  for (let d = f.from; d <= f.to; d = addDays(d, 1)) {
    const first = d.slice(8, 10) === '01';
    if (first) {
      const m = +d.slice(5, 7);
      out += '<line class="grid" x1="' + f.x(d) + '" x2="' + f.x(d) + '" y1="' + (f.top - (f.weeks ? 32 : 14)) + '" y2="' + (f.top + bodyHeight) + '"/>' +
        '<text class="soft" x="' + (f.x(d) + 3) + '" y="' + monthY + '">' + MONTHS[m - 1] + (m === 1 ? ' ' + d.slice(2, 4) : '') + '</text>';
    }
    if (f.weeks && weekday(d) === 'Sun') {
      if (!first) out += '<line class="wk" x1="' + f.x(d) + '" x2="' + f.x(d) + '" y1="' + (f.top - 14) + '" y2="' + (f.top + bodyHeight) + '"/>';
      out += '<text class="soft small" x="' + (f.x(d) + 3) + '" y="' + (f.top - 5) + '">' + esc(shortDate(d)) + '</text>';
    }
  }
  if (f.today >= f.from && f.today <= f.to) {
    out += '<rect class="future" x="' + f.x(f.today) + '" y="' + f.top + '" width="' + Math.max(0, f.labelWidth + f.plot - f.x(f.today)) + '" height="' + bodyHeight + '"/>';
  }
  return out;
}
const todayLine = (f, bodyHeight) => (f.today >= f.from && f.today <= f.to
  ? '<line class="today" x1="' + f.x(f.today) + '" x2="' + f.x(f.today) + '" y1="' + (f.top - (f.weeks ? 32 : 14)) + '" y2="' + (f.top + bodyHeight) + '"/>' : '');

// The label of one lane, with its chips after the name.
function laneLabel(lane, y, height, labelWidth, textY) {
  const name = String(lane.label);
  let out = '<g class="lab' + (lane.dim ? ' dim' : '') + '"' + attrText(lane.attrs) + '><text class="lanelabel" x="4" y="' + textY + '">' + esc(name) + '</text>' + (lane.title ? '<title>' + esc(lane.title) + '</title>' : '') + '</g>';
  let cx = 4 + textWidth(name, 6.8) + 8;
  const chips = lane.chips || [];
  for (let i = 0; i < chips.length; i++) {
    const c = chips[i], w = textWidth(c.text, 5.4) + 10;
    if (cx + w > labelWidth - 4) {
      if (cx + 18 <= labelWidth) out += '<text class="soft small" x="' + cx + '" y="' + textY + '"><title>' + esc(chips.slice(i).map((k) => k.title || k.text).join('\n')) + '</title>+' + (chips.length - i) + '</text>';
      break;
    }
    out += '<g class="chip"' + attrText(c.attrs) + '><rect x="' + cx + '" y="' + (textY - 11) + '" width="' + w + '" height="15" rx="7.5" class="chipbox"/><text class="small" x="' + (cx + 5) + '" y="' + (textY) + '">' + esc(c.text) + '</text>' + (c.title ? '<title>' + esc(c.title) + '</title>' : '') + '</g>';
    cx += w + 4;
  }
  return out;
}

export function drawLanes({ from, to, today, lanes, width = 900, labelWidth = 92, split = false }) {
  const lw = split ? 0 : labelWidth;
  const f = frame({ from, to, today, width, labelWidth: lw });
  const x = f.x;

  // Rows of each lane: the items that show, with their sub-row.
  const laid = lanes.map((lane) => {
    const items = (lane.items || []).map((it) => ({ it, r: f.clip(it) })).filter((p) => p.r);
    const auto = items.filter((p) => p.it.sub === undefined && !p.it.flat && !p.it.of).map((p) => ({ p, from: p.r.a, to: p.r.b }));
    const rows = auto.length ? assignLanes(auto) : 0;
    auto.forEach((a) => { a.p.sub = a.lane; });
    items.forEach((p) => { if (p.it.sub !== undefined) p.sub = p.it.sub; else if (p.it.flat) p.sub = 0; });
    // a cover sits on the row of the bar it names, and goes when that bar is out of range
    const shown = items.filter((p) => {
      if (!p.it.of) return true;
      const host = items.find((q) => q.it === p.it.of);
      if (!host) return false;
      p.sub = host.sub;
      return true;
    });
    const count = Math.max(1, rows, ...shown.map((p) => p.sub + 1));
    return { lane, items: shown, count, height: count * ROW + 10 };
  });
  const top = f.top;
  const bodyHeight = laid.reduce((n, l) => n + l.height, 0);
  const total = top + bodyHeight + 6;

  let out = axisSvg(f, bodyHeight);
  let labels = '';
  let y = top;
  const order = { away: 0, event: 1, plan: 2, work: 3, cover: 4 };
  for (const { lane, items, height } of laid) {
    out += '<line class="grid" x1="0" x2="' + width + '" y1="' + (y + height) + '" y2="' + (y + height) + '"/>';
    if (split) labels += '<line class="grid" x1="0" x2="' + labelWidth + '" y1="' + (y + height) + '" y2="' + (y + height) + '"/>' + laneLabel(lane, y, height, labelWidth, y + height / 2 + 4);
    else out += laneLabel(lane, y, height, labelWidth, y + height / 2 + 4);
    if (lane.attrs && lane.attrs['data-person']) out += '<rect class="band" data-band="' + esc(lane.attrs['data-person']) + '" x="0" y="' + y + '" width="' + width + '" height="' + height + '"/>';
    out += '<g' + (lane.dim ? ' class="dim"' : '') + '>';
    // absences first so work bars and plans are drawn over them
    for (const { it, r, sub } of items.slice().sort((p, q) => order[p.it.kind] - order[q.it.kind])) {
      const x0 = x(r.a), w = Math.max(3, x(addDays(r.b, 1)) - x0);
      const tip = it.title ? '<title>' + esc(it.title) + '</title>' : '';
      const attrs = attrText(it.attrs) + dragAttr(it, f);
      const by = y + 5 + sub * ROW;
      const fitsText = it.text && w > 6 * String(it.text).length + 10;
      const inside = (text, extra) => (fitsText ? '<text class="' + (extra || '') + '" x="' + (x0 + 4) + '" y="' + (by + 10) + '">' + esc(text) + '</text>' : '');
      // after the bar, or before it when the text would run off the edge
      // `spill` writes the bar's text after it when it does not fit inside
      const afterText = it.after || (it.spill && !fitsText ? it.text : '');
      const flip = afterText && x0 + w + 8 + 5.5 * afterText.length > width;
      const after = afterText ? '<text class="soft small halo" x="' + (flip ? x0 - 4 : x0 + w + 4) + '"' + (flip ? ' text-anchor="end"' : '') + ' y="' + (it.kind === 'away' ? y + height / 2 + 3 : by + 10) + '">' + esc(afterText) + '</text>' : '';
      if (it.kind === 'away') {
        out += '<g class="b away"' + attrs + '><rect x="' + x0 + '" y="' + (y + 3) + '" width="' + w + '" height="' + (height - 6) + '" rx="2" fill="url(#hatch)"/>' + (it.text && w > 6 * it.text.length + 10 ? '<text class="small" x="' + (x0 + 4) + '" y="' + (y + height / 2 + 3) + '">' + esc(it.text) + '</text>' : '') + tip + after + '</g>';
      } else if (it.kind === 'cover') {
        out += '<rect class="cover" x="' + x0 + '" y="' + by + '" width="' + w + '" height="13" rx="3" fill="url(#hatchover)"/>';
      } else if (it.kind === 'event') {
        out += '<g class="b event"' + attrs + '><rect x="' + x0 + '" y="' + by + '" width="' + Math.max(w, 14) + '" height="13" rx="2" class="dash"/><text class="small" x="' + (x0 + 3) + '" y="' + (by + 10) + '">★</text>' + tip + after + '</g>';
      } else if (it.kind === 'plan') {
        out += '<g class="b plan' + (it.overdue ? ' overdue' : '') + '"' + attrs + '><rect x="' + x0 + '" y="' + by + '" width="' + w + '" height="13" rx="3" class="dash" style="stroke:' + (it.overdue ? 'var(--st-blocked)' : it.color || 'var(--ink)') + '"/>' + inside(it.text, 'small') + tip + after + '</g>';
      } else {
        out += '<g class="b work"' + attrs + '><rect x="' + x0 + '" y="' + by + '" width="' + w + '" height="13" rx="3" style="fill:' + (it.color || 'var(--m0)') + '"/>' + inside(it.text, 'small onbar') + tip + after + '</g>';
      }
    }
    out += '</g>';
    y += height;
  }
  out += todayLine(f, bodyHeight);
  return finish(out, labels, width, labelWidth, total, split, f);
}

function finish(out, labels, width, labelWidth, height, split, f) {
  const plot = '<svg class="lanes" role="img" data-from="' + f.from + '" data-px="' + f.px + '" data-lw="' + f.labelWidth + '" viewBox="0 0 ' + width + ' ' + height + '" width="' + width + '" height="' + height + '">' + out + '</svg>';
  if (!split) return plot;
  return { labels: '<svg class="lanes labels" width="' + labelWidth + '" height="' + height + '">' + labels + '</svg>', plot };
}

// One row per mission: bars as thick as the people who worked, with gaps and plans between and after.
export function drawMissionRows({ from, to, today, rows, width = 900, labelWidth = 200, split = false, rowHeight = 38 }) {
  const lw = split ? 0 : labelWidth;
  const f = frame({ from, to, today, width, labelWidth: lw });
  const x = f.x;
  const top = f.top;
  const bodyHeight = rows.length * rowHeight;
  const total = top + bodyHeight + 6;
  let out = axisSvg(f, bodyHeight);
  let labels = '';
  let y = top;
  const order = { idle: 0, blocked: 1, plan: 2, work: 3 };
  for (const row of rows) {
    const mid = y + rowHeight / 2;
    out += '<line class="grid" x1="0" x2="' + width + '" y1="' + (y + rowHeight) + '" y2="' + (y + rowHeight) + '"/>';
    const lab = '<g class="lab"' + attrText(row.attrs) + '><text class="' + (row.id ? '' : 'lanelabel') + '" x="4" y="' + (y + (row.sub ? 16 : mid + 4)) + '">' + (row.id ? '<tspan class="lanelabel">' + esc(row.id) + '</tspan> ' : '') + esc(row.label) + '</text>' +
      (row.sub ? '<text class="soft small" x="4" y="' + (y + 30) + '">' + esc(row.sub) + '</text>' : '') + (row.title ? '<title>' + esc(row.title) + '</title>' : '') + '</g>';
    if (split) labels += '<line class="grid" x1="0" x2="' + labelWidth + '" y1="' + (y + rowHeight) + '" y2="' + (y + rowHeight) + '"/>' + lab; else out += lab;
    const items = (row.items || []).map((it) => ({ it, r: f.clip(it) })).filter((p) => p.r).sort((p, q) => order[p.it.kind] - order[q.it.kind]);
    for (const { it, r } of items) {
      const x0 = x(r.a), w = Math.max(3, x(addDays(r.b, 1)) - x0);
      const tip = it.title ? '<title>' + esc(it.title) + '</title>' : '';
      const attrs = attrText(row.attrs) + dragAttr(it, f);
      const fits = (text, pad = 8) => !!text && w > 5.6 * String(text).length + pad;
      if (it.kind === 'idle') {
        out += '<g class="b gap idle"' + attrs + '><line x1="' + x0 + '" x2="' + (x0 + w) + '" y1="' + mid + '" y2="' + mid + '" class="idleline"/>' +
          (fits(it.text, 6) ? '<text class="soft small" x="' + (x0 + w / 2) + '" y="' + (mid - 6) + '" text-anchor="middle">' + esc(it.text) + '</text>' : '') + tip + '</g>';
      } else if (it.kind === 'blocked') {
        out += '<g class="b gap blocked"' + attrs + '><rect class="hit" x="' + x0 + '" y="' + (mid - 7) + '" width="' + w + '" height="14"/><line x1="' + x0 + '" x2="' + (x0 + w) + '" y1="' + mid + '" y2="' + mid + '" class="blockline"/>' +
          (fits(it.text, 6) ? '<text class="blocktext small" x="' + (x0 + 4) + '" y="' + (mid - 6) + '">' + esc(it.text) + '</text>' : '') + tip + '</g>';
      } else if (it.kind === 'plan') {
        out += '<g class="b plan' + (it.overdue ? ' overdue' : '') + '"' + attrs + '><rect x="' + x0 + '" y="' + (mid - 7) + '" width="' + w + '" height="14" rx="3" class="dash" style="stroke:' + (it.overdue ? 'var(--st-blocked)' : it.color || 'var(--ink)') + '"/>' +
          (fits(it.text, 10) ? '<text class="small" x="' + (x0 + 4) + '" y="' + (mid + 3.5) + '">' + esc(it.text) + '</text>' : '') + tip + '</g>';
      } else {
        const n = it.unknown ? 1 : it.n;
        const h = it.unknown ? 14 : n > 0 ? Math.min(rowHeight - 6, 5 + 7 * n) : 5;
        const cls = it.unknown ? ' unknown' : n > 0 ? '' : ' nobody';
        const fill = it.unknown ? '' : n > 0 ? 'style="fill:' + (it.color || 'var(--m0)') + '"' : 'fill="url(#hatch)"';
        out += '<g class="b work' + cls + '"' + attrs + '><rect x="' + x0 + '" y="' + (mid - h / 2) + '" width="' + w + '" height="' + h + '" rx="2" ' + fill + '/>' +
          (n > 0 && fits(it.text, 6) ? '<text class="small ' + (it.unknown ? '' : 'onbar') + '" x="' + (x0 + 3) + '" y="' + (mid + 3.5) + '">' + esc(it.text) + '</text>' : '') + tip + '</g>';
      }
    }
    y += rowHeight;
  }
  out += todayLine(f, bodyHeight);
  return finish(out, labels, width, labelWidth, total, split, f);
}
