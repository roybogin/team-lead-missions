// Fix dates by dragging bars on the timelines and the person page's lanes (rules: DESIGN.md "Board").
// A bar carries its change in `data-drag` (see lanes.js); this file turns a drag into one change through
// `send`, and does nothing else: the board re-draws from the server's answer, so a refused drop snaps back.
import { addDays } from '/lib/format.mjs';

const MIN_MOVE = 4;   // pixels; a press that moves less is a click
const EDGE = 6;       // pixels; the outer part of a bar that stretches it

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const dayDiff = (a, b) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000);

// How far a drag of `mode` ('move', 'start' or 'end') by `d` days may go: the bar keeps at least one day.
export function clampDays(meta, mode, d) {
  // An open bar (no end date) has nothing for its start to cross, and a bar without a shown end cannot be measured.
  if (!meta.end || (!meta.to && mode === 'start')) return d;
  const len = Math.max(0, dayDiff(meta.from, meta.end));
  if (mode === 'start') return Math.min(d, len);
  if (mode === 'end') return Math.max(d, -len);
  return d;
}

// Who worked the period after it is dropped on `target`'s row, or null when the names stay as they are.
export function namesAfterDrop(meta, target) {
  if (!target || !meta.src || !Array.isArray(meta.people) || same(target, meta.src) || same(target, 'reserve')) return null;
  const rest = meta.people.filter((n) => !same(n, meta.src));
  return rest.some((n) => same(n, target)) ? rest : [...rest, target];
}

// The change a drop sends, or null when nothing would change.
export function dragChange(meta, mode, d, target) {
  d = clampDays(meta, mode, d);
  const people = meta.c === 'period' ? namesAfterDrop(meta, target) : null;
  if (d === 0 && !people) return null;
  const set = { index: meta.i };
  if (mode !== 'end') set.from = addDays(meta.from, d);
  if (mode === 'end') set.to = addDays(meta.end, d);
  else if (mode === 'move' && meta.to) set.to = addDays(meta.to, d);
  if (d === 0) { delete set.from; delete set.to; }
  if (people) set.people = people;
  if (meta.c === 'period') return { type: 'period', id: meta.id, set };
  if (meta.c === 'blocked') return { type: 'blocked', id: meta.id, set };
  if (meta.c === 'away') return { type: 'person-entry', name: meta.name, kind: 'away', set };
  if (meta.c === 'next') return { type: 'person-entry', name: meta.name, kind: 'next', set: { index: meta.i, from: set.from } };
  return null;
}

// Stretch or shorten every shape of the bar (rectangles and the line of a gap) from its first look.
function restore(c, shift, mode) {
  for (const s of c.shapes) {
    const e = s.el;
    if (e.tagName === 'rect') {
      if (mode === 'start') { e.setAttribute('x', s.x + shift); e.setAttribute('width', Math.max(3, s.w - shift)); }
      else if (mode === 'end') e.setAttribute('width', Math.max(3, s.w + shift));
      else { e.setAttribute('x', s.x); e.setAttribute('width', s.w); }
    } else {
      e.setAttribute('x1', mode === 'start' ? s.x + shift : s.x);
      e.setAttribute('x2', mode === 'end' ? s.w + shift : s.w);
    }
  }
}

// busy(): true while the page must not be touched; send(changes) returns a promise; begin()/end() bracket a held bar.
export function attachDrag({ send, begin, end, verify, stale }) {
  let cur = null;
  let swallow = false;

  const modeAt = (meta, rect, x) => {
    const edge = Math.min(EDGE, rect.width / 3);
    if (meta.edges.includes('s') && x - rect.left < edge) return 'start';
    if (meta.edges.includes('e') && rect.right - x < edge) return 'end';
    return 'move';
  };
  const barOf = (t) => (t && t.closest ? t.closest('svg.lanes g.b[data-drag]') : null);
  const metaOf = (g) => { try { return JSON.parse(g.getAttribute('data-drag')); } catch (e) { return null; } };

  // The cursor shows what a press would do.
  document.addEventListener('pointermove', (e) => {
    if (cur) return;
    const g = barOf(e.target);
    if (!g) return;
    const meta = metaOf(g), r = g.querySelector('rect');
    if (!meta || !r) return;
    g.style.cursor = modeAt(meta, r.getBoundingClientRect(), e.clientX) === 'move' ? 'grab' : 'ew-resize';
  });

  const bandAt = (svg, y) => [...svg.querySelectorAll('.band')].find((b) => { const r = b.getBoundingClientRect(); return y >= r.top && y < r.bottom; }) || null;

  function show(c, d, target) {
    const { g, mode, meta, px } = c;
    const dd = clampDays(meta, mode, d);
    const shift = dd * px;
    let up = 0;
    if (c.svg.querySelector('.band')) {
      c.svg.querySelectorAll('.band.target').forEach((b) => b.classList.remove('target'));
      if (target) {
        const home = c.home, to = c.svg.querySelector('.band[data-band="' + CSS.escape(target) + '"]');
        if (to && home) { to.classList.add('target'); up = to.getBoundingClientRect().top - home.getBoundingClientRect().top; }
      }
    }
    if (mode === 'move') g.setAttribute('transform', 'translate(' + shift + ' ' + up + ')');
    else restore(c, shift, mode);
    c.d = dd;
  }

  function stop() {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    window.removeEventListener('pointercancel', onCancel, true);
    window.removeEventListener('keydown', onKey, true);
    if (cur) { cur.svg.querySelectorAll('.band.target').forEach((b) => b.classList.remove('target')); cur.g.classList.remove('dragging'); }
  }
  function onMove(e) {
    const c = cur;
    if (!c) return;
    const dx = e.clientX - c.x0, dy = e.clientY - c.y0;
    if (!c.moved) {
      if (Math.abs(dx) < MIN_MOVE && Math.abs(dy) < MIN_MOVE) return;
      c.moved = true;
      c.g.classList.add('dragging');
    }
    const band = c.meta.src ? bandAt(c.svg, e.clientY) : null;
    c.target = band && namesAfterDrop(c.meta, band.dataset.band) ? band.dataset.band : '';
    show(c, Math.round(dx / c.px), c.target);
    e.preventDefault();
  }
  function onUp() {
    const c = cur;
    stop();
    cur = null;
    if (!c) return;
    if (!c.moved) { end(); return; }
    swallow = true;      // the click that follows a drag must not open the mission
    setTimeout(() => { swallow = false; }, 0);
    const change = dragChange(c.meta, c.mode, c.d || 0, c.target);
    if (!change) { end(); return; }
    // The bar was drawn from the data as it was; if the entry has changed since (say an agent removed a period
    // in front of it), its number now points at another entry, so nothing is sent.
    Promise.resolve(verify(c.meta)).catch(() => true).then((fresh) => {
      if (fresh) return send([change]);
      c.g.removeAttribute('transform');
      return stale();
    }).catch(() => {}).then(end);
  }
  function onCancel() {
    const c = cur;
    stop();
    cur = null;
    if (c && c.moved) { c.g.removeAttribute('transform'); restore(c, 0, 'cancel'); if (c.svg.querySelector('.band')) c.svg.querySelectorAll('.band.target').forEach((b) => b.classList.remove('target')); }
    if (c) end();
  }
  function onKey(e) { if (e.key === 'Escape' && cur) onCancel(); }

  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || cur) return;
    const g = barOf(e.target);
    if (!g) return;
    const meta = metaOf(g), rect = g.querySelector('rect'), svg = g.ownerSVGElement;
    if (!meta || !rect || !svg) return;
    const px = parseFloat(svg.getAttribute('data-px'));
    if (!(px > 0)) return;
    const mode = modeAt(meta, rect.getBoundingClientRect(), e.clientX);
    cur = {
      g, rect, svg, meta, mode, px, x0: e.clientX, y0: e.clientY, moved: false, d: 0, target: '',
      shapes: [...g.querySelectorAll('rect, line')].map((el) => (el.tagName === 'rect' ? { el, x: parseFloat(el.getAttribute('x')), w: parseFloat(el.getAttribute('width')) } : { el, x: parseFloat(el.getAttribute('x1')), w: parseFloat(el.getAttribute('x2')) })),
      home: meta.src ? svg.querySelector('.band[data-band="' + CSS.escape(meta.src) + '"]') : null,
    };
    begin();   // from the press on, the page is not redrawn under the bar: it is held until the release
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('keydown', onKey, true);
    e.preventDefault();
  });

  // Capture phase, so the board's own click handler never sees the click that ends a drag.
  window.addEventListener('click', (e) => { if (swallow) { swallow = false; e.stopPropagation(); e.preventDefault(); } }, true);
}
