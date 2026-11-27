// The mission board. State lives on the server: GET /api/state to read, POST /api/apply and
// POST /api/undo to change, /api/events to hear about changes made elsewhere.
// A module: it loads the same history.mjs the command line uses, so the two cannot disagree about people.
import * as H from '/lib/history.mjs';
import { reserveName, shortDate, addDays } from '/lib/format.mjs';
import { drawLanes, drawMissionRows, widthFor, missionColor, esc } from './lanes.js';
import * as TL from './timelines.js';
import { attachDrag } from './drag.js';

(function () {
  const STATUSES = [
    { key: 'start', label: 'Can start' },
    { key: 'working', label: 'Being worked on' },
    { key: 'partial', label: 'Partly done' },
    { key: 'blocked', label: 'Blocked on someone' },
    { key: 'done', label: 'Done' }
  ];
  const LENGTHS = [
    { key: 'short', label: 'Short', hint: 'up to 2 weeks' },
    { key: 'medium', label: 'Medium', hint: 'up to a month' },
    { key: 'long', label: 'Long', hint: 'over a month' }
  ];
  const PREFIX = 'mission-board-';

  let S = { missions: [], order: [], people: [], today: '', log: [] };
  let M = {};
  let stateJson = '';
  let loaded = false;
  let view = 'status';
  let zoom = 'quarter';      // timeline zoom: 'quarter' (3 months in view) or 'year'
  let tlLeft = null;        // the timeline's scroll position; null opens it at today
  let theme = 'auto';
  let pageId = null;
  let personName = null;    // the person page that is open, as the person file spells the name
  let drag = null;
  let barHeld = false;      // a timeline bar is being dragged: refreshes from outside wait
  let editingNotes = false;
  let notesDraft = '';
  let notesBase = '';       // the notes text the editor started from; sent as `expect`
  let notesStale = false;   // the notes changed on disk while the editor is open
  let notesConflict = null; // { mine, current } after a refused save
  let leaving = false;
  let adding = null;
  let addDraft = {};
  let flash = new Set();
  let pendingRefresh = false;
  let touched = false;
  let fileDragOn = false;

  const $ = (id) => document.getElementById(id);
  const sLabel = (k) => (STATUSES.find((s) => s.key === k) || { label: k }).label;
  const lLabel = (k) => (LENGTHS.find((l) => l.key === k) || { label: k }).label;
  const openIds = () => S.order;
  const store = {
    get(k) { try { return localStorage.getItem(PREFIX + k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(PREFIX + k, v); } catch (e) { /* storage is optional */ } }
  };

  /* ---- small helpers ---- */
  const today = () => S.today || localDate();
  function localDate() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function fmt(d) {
    if (!d) return '';
    const date = new Date(d + 'T00:00:00');
    if (isNaN(date)) return d;
    return date.toLocaleDateString('en-GB', date.getFullYear() === new Date().getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function when(t) {
    const d = new Date(t);
    if (isNaN(d)) return '';
    const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? hm : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' ' + hm;
  }
  function dueHtml(d) {
    const days = Math.round((new Date(d + 'T00:00:00') - new Date(new Date().toDateString())) / 864e5);
    return '<span' + (days <= 7 ? ' class="soon"' : '') + '>due ' + esc(fmt(d)) + '</span>';
  }
  function workText(m) {
    const p = m.periods || [];
    if (!p.length) return '';
    const last = p[p.length - 1];
    if (!last.to) return (p.length > 1 ? 'on and off, now since ' : 'since ') + fmt(last.from);
    return (p.length > 1 ? 'on and off, paused ' : 'paused ') + fmt(last.to);
  }

  /* ---- text from missions: escaped before it becomes HTML ---- */
  const TOKEN = /(https?:\/\/[^\s<>"]+|\\\\[^\s<>"]+|\b[A-Za-z]:\\[^\s<>"]+)/g;
  // Mirrors the server's refusals so "Open" is only offered where it can work; the server decides in the end.
  const NO_OPEN = ['exe', 'com', 'bat', 'cmd', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'msi', 'msp', 'scr', 'lnk', 'hta', 'cpl', 'jar', 'reg', 'pif', 'url', 'dll', 'sys', 'application', 'gadget', 'appref-ms'];
  function extOf(p) {
    const parts = String(p).split(/[\\/]+/).filter(Boolean);
    const last = (parts[parts.length - 1] || '').replace(/[. ]+$/, '');
    const dot = last.lastIndexOf('.');
    return dot < 0 ? '' : last.slice(dot + 1).toLowerCase();
  }
  function canOpen(p) {
    if (/[\u0000-\u001f\u007f]/.test(p)) return false;
    const drive = /^[A-Za-z]:\\/.test(p);
    if (!(drive || /^\\\\[^\\\/.?][^\\\/]*\\[^\\\/]/.test(p) || p.charAt(0) === '/')) return false;
    if (p.slice(drive ? 2 : 0).indexOf(':') >= 0) return false;
    return NO_OPEN.indexOf(extOf(p)) < 0;
  }
  // `where` is {kind:'link', index} or {kind:'note'} for a path the server can look up; none for any other text.
  function pathHtml(p, where) {
    const open = where && canOpen(p)
      ? '<button type="button" class="copy" data-launch="' + where.kind + '" data-arg="' + esc(where.kind === 'link' ? String(where.index) : p) + '">Open</button>' : '';
    return '<span class="path"><code>' + esc(p) + '</code><button type="button" class="copy" data-copy="' + esc(p) + '">Copy path</button>' + open + '</span>';
  }
  function targetHtml(t, where) {
    if (/^https?:\/\//i.test(t)) return '<a href="' + esc(t) + '" target="_blank" rel="noopener">' + esc(t) + '</a>';
    return pathHtml(t, where);
  }
  function inline(text, where) {
    let out = '', last = 0, m;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(text))) {
      let tok = m[0], tail = '';
      const t = /[.,;:!?)\]]+$/.exec(tok);
      if (t) { tail = t[0]; tok = tok.slice(0, -tail.length); }
      out += esc(text.slice(last, m.index)) + (tok ? targetHtml(tok, where) : '') + esc(tail);
      last = m.index + m[0].length;
    }
    return out + esc(text.slice(last));
  }
  const NOTE = { kind: 'note' };
  function rich(text, where) {
    let out = '', list = false;
    String(text || '').split(/\r?\n/).forEach((raw) => {
      const bullet = raw.match(/^\s*[-*]\s+(.*)$/), head = raw.match(/^#{1,3}\s+(.*)$/);
      if (bullet) { if (!list) { out += '<ul>'; list = true; } out += '<li>' + inline(bullet[1], where) + '</li>'; return; }
      if (list) { out += '</ul>'; list = false; }
      if (head) out += '<h3>' + inline(head[1], where) + '</h3>';
      else if (raw.trim()) out += '<p>' + inline(raw, where) + '</p>';
    });
    if (list) out += '</ul>';
    return out || '<p class="empty">No notes yet. Press Edit to write context, decisions, and anything you need to remember.</p>';
  }

  /* ---- talking to the server (one request at a time, in order) ---- */
  let chain = Promise.resolve();
  function enqueue(fn) {
    const p = chain.then(fn, fn);
    chain = p.catch(() => {});
    return p;
  }
  // Every request goes through here: a 401 means the board was locked (for example the server restarted), so go to the login page.
  function toLogin() { location.replace('/login'); }
  async function api(url, options) {
    const res = await fetch(url, options);
    if (res.status === 401) { toLogin(); throw new Error('locked'); }
    return res;
  }
  async function post(url, body) {
    try {
      const res = await api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
      try { return await res.json(); } catch (e) { return { ok: false, error: 'The server sent an answer the board cannot read.' }; }
    } catch (e) {
      return { ok: false, error: 'The board cannot reach the server.' };
    }
  }
  function showError(text) { $('errtext').textContent = text; $('errbar').hidden = false; }
  function clearError() { $('errbar').hidden = true; }
  function showConn(down) { $('conn').hidden = !down; }

  const logKey = (e) => e.time + '|' + e.by + '|' + (e.lines || []).join('\n');
  // Take a state from the server. Returns true when it differs from what is shown.
  function setState(next) {
    const json = JSON.stringify(next);
    if (json === stateJson) return false;
    if (loaded) {
      const seen = new Set(S.log.map(logKey));
      next.missions.forEach((m) => { const o = M[m.id]; if (!o || JSON.stringify(o) !== JSON.stringify(m)) flash.add(m.id); });
      next.log.forEach((e) => {
        if (seen.has(logKey(e))) return;
        (e.lines || []).forEach((l) => { const mm = /^(M-\d+)\b/.exec(l); if (mm) flash.add(mm[1]); });
      });
    }
    stateJson = json;
    S = { missions: next.missions || [], order: next.order || [], people: next.people || [], today: next.today || '', log: next.log || [] };
    M = {};
    S.missions.forEach((m) => { M[m.id] = m; });
    return true;
  }

  // Send a change group (or {text}). Re-renders from the state the server returns.
  function apply(body, opts) {
    const quiet = !!(opts && opts.quiet);
    return enqueue(async () => {
      const r = await post('/api/apply', body);
      return finish(r, quiet);
    });
  }
  const send = (changes) => apply({ changes });
  function finish(r, quiet) {
    if (!r.ok) {
      if (!quiet) { showError(r.error || 'The change was refused.'); render(); }
      return r;
    }
    clearError();
    pendingRefresh = false;
    setState(r.state);
    render();
    return r;
  }
  function loadState() {
    return enqueue(async () => {
      const res = await api('/api/state', { cache: 'no-store' });
      const data = await res.json();
      if (!data || !data.missions) throw new Error('bad state');
      if (barHeld) { pendingRefresh = true; return; }   // a bar was pressed while this was on its way: show it after the release
      const changed = setState(data);
      const firstLoad = !loaded;
      loaded = true;
      if ((pageId && !M[pageId]) || (personName && !H.findPerson(S, personName))) { pageId = null; personName = null; try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ } }
      if (changed || firstLoad) render();
    });
  }
  const onPage = () => !!(pageId || personName);
  const blocked = () => !!drag || barHeld || fileDragOn || (onPage() && (editingNotes || touched));
  const sameNotes = (s) => String(s == null ? '' : s).replace(/\r\n|\r/g, '\n').replace(/\s+$/, '');
  // While the notes editor is open a refresh does not redraw the page; it only checks whether the notes changed on disk.
  function peekNotes() {
    const id = pageId, who = personName;
    return enqueue(async () => {
      const res = await api('/api/state', { cache: 'no-store' });
      const data = await res.json();
      if (!editingNotes || notesConflict || pageId !== id || personName !== who) return;
      const m = id ? (data.missions || []).find((x) => x.id === id) : H.findPerson(data, who);
      if (!m) return;
      notesStale = sameNotes(m.notes) !== sameNotes(notesBase);
      const n = $('notes-notice');
      if (n) n.hidden = !notesStale;
    }).catch(() => {});
  }
  function requestRefresh() {
    if (onPage() && editingNotes && !drag && !fileDragOn) { pendingRefresh = true; if (!notesConflict) peekNotes(); return; }
    if (blocked()) { pendingRefresh = true; return; }
    pendingRefresh = false;
    loadState().then(() => showConn(false)).catch(() => showConn(true));
  }
  function flushPending() { if (pendingRefresh && !blocked()) requestRefresh(); }

  /* ---- rendering ---- */
  function focusKey(el) {
    if (!el || el === document.body || !el.tagName) return null;
    if (el.id) return '#' + el.id;
    let sel = el.tagName.toLowerCase(), any = false;
    for (const a of el.attributes) {
      if (a.name.indexOf('data-') === 0 && a.name !== 'data-copy') { sel += '[' + a.name + '="' + String(a.value).replace(/["\\]/g, '\\$&') + '"]'; any = true; }
    }
    return any ? sel : null;
  }
  function render() {
    const active = document.activeElement;
    const key = focusKey(active);
    const kept = active && /^(INPUT|TEXTAREA)$/.test(active.tagName) ? { v: active.value, s: active.selectionStart, e: active.selectionEnd } : null;
    if (pageId && !M[pageId]) pageId = null;
    if (personName) { const who = H.findPerson(S, personName); personName = who ? who.name : null; }
    $('boardview').hidden = onPage();
    $('pageview').hidden = !onPage();
    if (pageId) renderPage(); else if (personName) renderPerson(); else renderBoard();
    document.title = pageId ? pageId + ' ' + M[pageId].title + ' - Mission board' : personName ? personName + ' - Mission board' : 'Mission board';
    flash = new Set();
    if (key && !key.startsWith('#cmdtext') && !key.startsWith('#new-')) {
      let el = null;
      try { el = document.querySelector(key); } catch (e) { /* odd selector */ }
      if (el && el !== document.activeElement) {
        el.focus({ preventScroll: true });
        if (kept && el.value !== undefined && el.value !== kept.v) {
          el.value = kept.v;
          try { el.setSelectionRange(kept.s, kept.e); } catch (e) { /* not a text field */ }
        }
      }
    }
  }

  /* ---- people: names that open the person page, and the notes under a mission ---- */
  const plainName = (n) => { const r = reserveName(n); return r ? (r.name ? r.name + ' (reserve)' : 'reserve') : n; };
  function nameHtml(n) {
    const r = reserveName(n);
    if (r) return '<a class="nm" href="#person=reserve" data-person="reserve" draggable="false">' + esc(plainName(n)) + '</a>';
    const p = H.findPerson(S, n);
    return p ? '<a class="nm" href="#person=' + encodeURIComponent(p.name) + '" data-person="' + esc(p.name) + '" draggable="false">' + esc(p.name) + '</a>' : esc(n);
  }
  const namesHtml = (names, sep) => names.map(nameHtml).join(sep);
  // A sentence from history.mjs with the person's name made a link.
  function sentenceHtml(text, name) {
    const i = name ? text.indexOf(name) : -1;
    return i < 0 ? esc(text) : esc(text.slice(0, i)) + nameHtml(name) + esc(text.slice(i + name.length));
  }
  // What history.mjs says about a mission today, as [{warn, html}].
  function noteItems(id) {
    const n = H.missionNotes(S, id, today());
    return [
      ...n.away.map((x) => ({ warn: false, html: sentenceHtml(x.sentence, x.name) })),
      ...n.everyoneAway.map((x) => ({ warn: true, html: esc(x.text) })),
      ...n.leavers.map((x) => ({ warn: false, html: sentenceHtml(x.text, x.name) })),
      ...n.plans.map((x) => ({ warn: false, html: sentenceHtml(x.text, x.person) }))
    ];
  }
  const currentMembers = () => S.people.filter((p) => p.name.toLowerCase() !== 'reserve' && !(p.left && p.left < today()));

  const withParts = (m) => [m.waiting ? 'waiting on ' + esc(m.waiting) : '', m.partners ? 'with ' + esc(m.partners) : ''].filter(Boolean);
  function cardHtml(id, showStatus) {
    const m = M[id];
    const idx = openIds().indexOf(id);
    const rank = m.status === 'done' || idx < 0 ? '' : idx + 1;
    const bits = [];
    if (showStatus) bits.push('<span class="chip">' + esc(sLabel(m.status)) + '</span>');
    if (view === 'rank') bits.push(esc(lLabel(m.length).toLowerCase()));
    if (m.people.length) bits.push(namesHtml(m.people, ' + '));
    if (m.due && m.status !== 'done') bits.push(dueHtml(m.due));
    if ((m.status === 'working' || m.status === 'partial') && workText(m)) bits.push(esc(workText(m)));
    return '<div role="button" tabindex="0" class="card' + (flash.has(id) ? ' flash' : '') + '" draggable="true" data-id="' + esc(id) + '" style="--st:var(--st-' + esc(m.status) + ')">' +
      '<span class="rank">' + rank + '</span><span class="title">' + esc(m.title) + '</span>' +
      (bits.length ? '<span class="meta">' + bits.join(', ') + '</span>' : '') +
      (withParts(m).length ? '<span class="meta who-with">' + withParts(m).join(' · ') + '</span>' : '') +
      noteItems(id).map((x) => '<span class="meta ' + (x.warn ? 'warn' : 'note') + '">' + x.html + '</span>').join('') + '</div>';
  }

  /* ---- the two timelines ---- */
  const TL_DAY = { quarter: 12, year: 2.5 };
  const legendItem = (cls, style, text) => '<span><i' + (cls ? ' class="' + cls + '"' : '') + (style ? ' style="' + style + '"' : '') + '></i>' + text + '</span>';
  function timelineHtml() {
    const t = today(), r = TL.range(t);
    const width = widthFor(r.from, r.to, TL_DAY[zoom] || TL_DAY.quarter);
    const team = view === 'team';
    const labelWidth = team ? 200 : 250;
    const drawn = team
      ? drawLanes({ from: r.from, to: r.to, today: t, lanes: TL.teamLanes(S, t), width, labelWidth, split: true })
      : drawMissionRows({ from: r.from, to: r.to, today: t, rows: TL.missionRows(S, t, labelWidth), width, labelWidth, split: true });
    const legend = team
      ? legendItem('', 'background:var(--m0)', 'worked on a mission') + legendItem('hatch', '', 'away') + legendItem('dashed', '', 'planned mission') + legendItem('', 'border:1px dashed var(--ink);background:none', '★ event') + legendItem('', 'background:var(--st-blocked);width:2px', 'today')
      : legendItem('', 'background:var(--m0);height:14px', 'bar thickness is the people who worked') + legendItem('unk', '', 'who? (not recorded)') + legendItem('idle', '', 'idle') + legendItem('blocked', '', 'blocked') + legendItem('dashed', '', 'planned start') + legendItem('', 'background:var(--st-blocked);width:2px', 'today');
    const away = team ? [] : H.everyoneAway(S, t, 14);
    const warn = away.length
      ? '<ul class="heads" id="tl-warn">' + away.map((x) => '<li class="warn"><button type="button" class="linkbtn" data-open="' + esc(x.id) + '">' + esc(x.id) + '</button> · ' + esc(x.text) + ' (' + namesHtml(x.people, ', ') + ')</li>').join('') + '</ul>'
      : '';
    return '<div class="tlhead"><h2>' + (team ? 'Team timeline' : 'Mission timeline') + '</h2><span class="soft">the last 12 months and the next 8 weeks</span>' +
      '<div class="seg" role="group" aria-label="Zoom"><button type="button" data-zoom="quarter" aria-pressed="' + (zoom === 'quarter') + '">3 months</button><button type="button" data-zoom="year" aria-pressed="' + (zoom === 'year') + '">1 year</button></div></div>' +
      warn + '<div class="legend">' + legend + '</div>' +
      '<div class="tl"><div class="tl-labels" id="tl-labels">' + drawn.labels + '</div><div class="scroll" id="tl-scroll">' + drawn.plot + '</div></div>';
  }
  // Opens a timeline with today in view, or where the person had scrolled it to.
  function showTimelineAtToday() {
    const sc = $('tl-scroll');
    if (!sc) return;
    if (tlLeft !== null) { sc.scrollLeft = tlLeft; return; }
    const r = TL.range(today());
    const total = H.daysBetween(r.from, r.to) + 1;
    const at = (H.daysBetween(r.from, today()) / total) * (sc.scrollWidth - 10);
    sc.scrollLeft = Math.max(0, at - sc.clientWidth * 0.65);
    tlLeft = sc.scrollLeft;
  }
  document.addEventListener('scroll', (e) => { if (e.target && e.target.id === 'tl-scroll') tlLeft = e.target.scrollLeft; }, true);

  function renderBoard() {
    const open = openIds();
    const nextIds = open.filter((id) => M[id].status === 'start');
    if (nextIds.length) {
      const m = M[nextIds[0]];
      const then = nextIds.slice(1, 3).map((id) => '<button type="button" data-open="' + esc(id) + '">' + esc(M[id].title) + '</button>').join(' and ');
      $('next').innerHTML = '<small>Next mission you can start</small><h1><button type="button" data-open="' + esc(nextIds[0]) + '">' + esc(m.title) + '</button></h1>' +
        '<p>' + lLabel(m.length) + (m.people.length ? ', for ' + esc(m.people.map(plainName).join(' + ')) : '') + (m.due ? ', ' + dueHtml(m.due) : '') + (then ? '. After that: ' + then : '') + '</p>';
    } else {
      $('next').innerHTML = '<small>Next mission you can start</small><h1>Nothing is free to start</h1><p>Every open mission is being worked on, parked or blocked.</p>';
    }
    document.querySelectorAll('.switch button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    let html = '';
    if (view === 'status') {
      const cols = STATUSES.filter((s) => s.key !== 'done');
      html += '<div class="grid by-status"><div class="colhead"></div>';
      cols.forEach((s) => { html += '<div class="colhead" style="--st:var(--st-' + s.key + ')"><span class="dot"></span>' + s.label + ' <span class="n">' + open.filter((id) => M[id].status === s.key).length + '</span></div>'; });
      LENGTHS.forEach((l) => {
        html += '<div class="lane"><b>' + l.label + '</b><span>' + l.hint + '</span></div>';
        cols.forEach((s) => {
          const ids = open.filter((id) => M[id].status === s.key && M[id].length === l.key);
          html += '<div class="cell" data-status="' + s.key + '" data-length="' + l.key + '">' + ids.map((id) => cardHtml(id, false)).join('') + '</div>';
        });
      });
      html += '</div>';
    } else if (view === 'length') {
      html += '<div class="grid by-length">';
      LENGTHS.forEach((l) => { html += '<div class="colhead">' + l.label + ' <span class="n">' + open.filter((id) => M[id].length === l.key).length + '</span> <span class="hint">' + l.hint + '</span></div>'; });
      LENGTHS.forEach((l) => { html += '<div class="cell" data-length="' + l.key + '">' + open.filter((id) => M[id].length === l.key).map((id) => cardHtml(id, true)).join('') + '</div>'; });
      html += '</div>';
    } else if (view === 'team' || view === 'timeline') {
      html += timelineHtml();
    } else {
      html += '<div class="grid by-rank"><div class="colhead">Most important first <span class="hint">drag to reorder across every status and length</span></div><div class="cell">' + open.map((id) => cardHtml(id, true)).join('') + '</div></div>';
    }
    $('board').innerHTML = html;
    $('donebar').hidden = view === 'team' || view === 'timeline';
    showTimelineAtToday();
    const done = S.missions.filter((m) => m.status === 'done').map((m) => m.id);
    if (!$('teampanel').hidden) renderTeam();
    $('donebar').innerHTML = '<span>Drop a mission here when it is done' + (done.length ? ' (' + done.length + ' so far)' : '') + '</span>' + done.map((id) => cardHtml(id, false)).join('');
    $('log').innerHTML = S.log.length
      ? S.log.map((e) => '<li><span class="when">' + esc(when(e.time)) + '</span><span class="who">' + esc(e.by || '') + '</span>' + (e.undo ? '<span class="who">undo</span>' : '') +
        (e.lines || []).map((l) => '<span class="ln">' + esc(l) + '</span>').join('') + '</li>').join('')
      : '<li class="empty">Drag a card or edit a mission, and each change is listed here.</li>';
  }

  function notesEditor() {
    if (notesConflict) {
      return '<div class="notes-conflict" id="notes-conflict"><p class="notice">These notes were changed elsewhere while you were editing. Choose what to keep.</p>' +
        '<label class="conflict-label">Your text<textarea class="notes-edit" id="notes-mine" aria-label="Your notes">' + esc(notesConflict.mine) + '</textarea></label>' +
        '<label class="conflict-label">Current saved text (read-only)<textarea class="notes-edit" id="notes-theirs" aria-label="Current saved notes" readonly>' + esc(notesConflict.current) + '</textarea></label>' +
        '<div class="conflict-actions"><button type="button" class="btn" data-keep-mine>Keep mine</button> <button type="button" class="btn" data-keep-other>Keep the other</button> <button type="button" class="btn" data-put-below>Put the other below mine</button></div></div>';
    }
    return '<div class="notice" id="notes-notice"' + (notesStale ? '' : ' hidden') + '>These notes were changed elsewhere; you will be asked what to keep when you save.</div>' +
      '<textarea class="notes-edit" id="notes-edit" aria-label="Notes">' + esc(notesDraft) + '</textarea>';
  }
  function peopleList() {
    return '<datalist id="people-list">' + currentMembers().map((p) => '<option value="' + esc(p.name) + '"></option>').join('') + '<option value="reserve/">outside the team</option></datalist>';
  }
  // The names of one work period; unknown names get an editor.
  function periodWho(p, i) {
    if (p.people && p.people.length) return '<div class="pwho">' + namesHtml(p.people, ', ') + '</div>';
    if (p.people) return '<div class="pwho">nobody</div>';
    return '<div class="pwho"><span class="who">who?</span><input class="field" data-pwho="' + i + '" list="people-list" placeholder="Names, press Enter" aria-label="Who worked in this period"></div>';
  }
  function notesSheet(heading, notes, where) {
    return '<div class="sheet"><div class="bar"><h2>' + heading + '</h2><span>' + (notesConflict ? '' : (editingNotes ? '<button type="button" class="linkbtn" data-cancel-notes>Cancel</button> &nbsp; ' : '') + '<button type="button" class="linkbtn" data-edit-notes>' + (editingNotes ? 'Save notes' : 'Edit') + '</button>') + '</span></div>' +
      (editingNotes ? notesEditor() : '<div class="notes">' + rich(notes, where) + '</div>') + '</div>';
  }
  function renderPage() {
    const id = pageId, m = M[id], open = openIds();
    const opt = (list, cur) => list.map((x) => '<option value="' + x.key + '"' + (x.key === cur ? ' selected' : '') + '>' + x.label + '</option>').join('');
    const mails = (m.mails || []).map((ml) => {
      const title = ml.file ? '<a href="/files/' + encodeURIComponent(id) + '/mails/' + encodeURIComponent(ml.file) + '">' + esc(ml.subject || ml.file) + '</a>' + (NO_OPEN.indexOf(extOf(ml.file)) < 0 ? ' <button type="button" class="copy" data-launch="mail" data-arg="' + esc(ml.file) + '">Open in mail program</button>' : '') : esc(ml.subject || ml.name);
      const sub = ['Mail', ml.from ? 'from ' + esc(ml.from) : '', ml.date ? esc(fmt(ml.date)) : ''].filter(Boolean).join(', ');
      return '<div class="item" data-mail="' + esc(ml.name) + '"><div><div class="what">' + title + '</div><div class="sub">' + sub + '</div></div>' +
        '<button type="button" class="x" data-rm-mail="' + esc(ml.name) + '" aria-label="Remove mail">×</button>' +
        (ml.body ? '<details><summary>Show mail text</summary><pre>' + inline(ml.body) + '</pre></details>' : '') + '</div>';
    }).join('');
    const links = (m.links || []).map((l, i) => {
      const web = /^https?:\/\//i.test(l.target);
      const what = web ? '<a href="' + esc(l.target) + '" target="_blank" rel="noopener">' + esc(l.name || l.target) + '</a>' : esc(l.name || l.target);
      const sub = web ? 'Link' : 'Link, ' + pathHtml(l.target, { kind: 'link', index: i });
      return '<div class="item" data-link="' + i + '"><div><div class="what">' + what + '</div><div class="sub">' + sub + '</div></div>' +
        '<button type="button" class="x" data-rm-link="' + i + '" aria-label="Remove link">×</button></div>';
    }).join('');
    const dv = (k) => esc(addDraft[k] || '');
    const addForm = adding === 'mail'
      ? '<div class="addform"><div class="row"><input class="field" id="it-subject" placeholder="Subject" value="' + dv('it-subject') + '"><input class="field" id="it-from" placeholder="From" value="' + dv('it-from') + '"><input class="field" id="it-date" type="date" aria-label="Date" value="' + dv('it-date') + '"></div><textarea class="field" id="it-body" placeholder="Paste the mail text here">' + dv('it-body') + '</textarea><div><button type="button" class="btn" data-save-item>Save mail</button> <button type="button" class="linkbtn" data-cancel-item>Cancel</button></div></div>'
      : adding === 'link'
      ? '<div class="addform"><div class="row"><input class="field" id="it-name" placeholder="Name" value="' + dv('it-name') + '"><input class="field" id="it-target" placeholder="https://… or \\\\share\\folder\\file" value="' + dv('it-target') + '"></div><div><button type="button" class="btn" data-save-item>Save link</button> <button type="button" class="linkbtn" data-cancel-item>Cancel</button></div></div>'
      : '';
    const mine = [];
    S.log.forEach((e) => (e.lines || []).forEach((l) => { if (l.indexOf(id + ' ') === 0) mine.push('<li><span class="when">' + esc(when(e.time)) + '</span><span class="who">' + esc(e.by || '') + '</span>' + esc(l) + '</li>'); }));
    const heads = noteItems(id);
    const cyc = TL.cycleRow(S, id, today());
    const cycle = '<div class="sheet"><h2>Cycle</h2>' + (cyc.empty ? '<div class="none" id="cycle-none">Not started yet.</div>'
      : '<div class="legend">' + legendItem('', 'background:var(--m0);height:14px', 'bar thickness is the people who worked') + legendItem('unk', '', 'who? (not recorded)') + legendItem('idle', '', 'idle') + legendItem('blocked', '', 'blocked') + legendItem('dashed', '', 'planned start') + legendItem('', 'background:var(--st-blocked);width:2px', 'today') + '</div>' +
        '<div class="scroll" id="cycle">' + drawMissionRows({ from: cyc.from, to: cyc.to, today: today(), rows: cyc.rows, width: 880, labelWidth: 6, rowHeight: 44 }) + '</div>') + '</div>';
    $('pageview').innerHTML =
      '<div class="page-top"><button type="button" class="btn" data-back>Back to board</button><span class="id">' + esc(id) + '</span></div>' +
      '<input class="page-title" data-f="title" aria-label="Title" value="' + esc(m.title) + '">' +
      '<div class="statusline" id="statusline">' + [esc(sLabel(m.status))].concat(withParts(m)).join(' · ') + '</div>' +
      '<div class="page"><div>' +
        (heads.length ? '<div class="sheet"><ul class="heads" id="heads">' + heads.map((x) => '<li' + (x.warn ? ' class="warn"' : '') + '>' + x.html + '</li>').join('') + '</ul></div>' : '') +
        cycle +
        notesSheet('Notes and context', m.notes, NOTE) +
        '<div class="sheet"><div class="bar"><h2>Mails and links</h2><span><button type="button" class="linkbtn" data-add="mail">Add mail</button> &nbsp; <button type="button" class="linkbtn" data-add="link">Add link</button></span></div>' +
          (mails + links || '<div class="none">Nothing attached yet.</div>') + addForm + '</div>' +
      '</div><div class="side">' +
        '<label>Status<select class="field" data-f="status">' + opt(STATUSES, m.status) + '</select></label>' +
        '<label>Length<select class="field" data-f="length">' + opt(LENGTHS, m.length) + '</select></label>' +
        (m.status === 'done' ? '' : '<label>Importance<span class="rankrow"><input class="field" type="number" min="1" max="' + open.length + '" data-rankpos value="' + (open.indexOf(id) + 1) + '"> of ' + open.length + '</span></label>') +
        '<label>Who does it<span class="people">' + (m.people.map((p) => '<span class="person">' + nameHtml(p) + '<button type="button" class="x" data-rm-person="' + esc(p) + '" aria-label="Remove ' + esc(p) + '">×</button></span>').join('') || '<span class="none">nobody yet</span>') + '</span><input class="field" data-add-person list="people-list" placeholder="Add a person, press Enter">' + peopleList() + '</label>' +
        '<label>Waiting on<input class="field" data-f="waiting" value="' + esc(m.waiting) + '" placeholder="person or team"></label>' +
        '<label>Deadline<input class="field" type="date" data-f="due" value="' + esc(m.due) + '"></label>' +
        '<label>Partners<input class="field" data-f="partners" value="' + esc(m.partners) + '"></label>' +
        '<h2>When it was worked on</h2>' +
        (m.periods.map((p, i) => '<div class="period"><input class="field" type="date" data-p="' + i + '" data-k="from" value="' + esc(p.from) + '" aria-label="From"><span>to</span><input class="field" type="date" data-p="' + i + '" data-k="to" value="' + esc(p.to) + '" aria-label="To, empty while ongoing"><button type="button" class="x" data-rm-period="' + i + '" aria-label="Remove period">×</button></div>' + periodWho(p, i)).join('') || '<div class="none">Not started yet.</div>') +
        '<button type="button" class="linkbtn" data-add-period>Add a period</button>' +
        '<h2>Changes to this mission</h2><ul class="mini" id="minilog">' + (mine.join('') || '<li>None yet.</li>') + '</ul>' +
      '</div></div>';
  }

  /* ---- navigation: the open mission or person page is in the URL hash ---- */
  // A place is a mission id ("M-003") or "person=<name>".
  const isPerson = (place) => !!place && place.indexOf('person=') === 0;
  const samePlace = (a, b) => (a || '').toLowerCase() === (b || '').toLowerCase();
  function placeFromHash() {
    let m = /^#(M-\d{3,})$/.exec(location.hash);
    if (m) return m[1];
    m = /^#person=(.+)$/.exec(location.hash);
    if (!m) return null;
    try { return 'person=' + decodeURIComponent(m[1]); } catch (e) { return null; }
  }
  const hashOf = (place) => '#' + (isPerson(place) ? 'person=' + encodeURIComponent(place.slice(7)) : place);
  const currentPlace = () => pageId || (personName ? 'person=' + personName : null);
  const placeExists = (place) => (isPerson(place) ? !!H.findPerson(S, place.slice(7)) : !!M[place]);
  function setPage(place) {
    if (place === currentPlace()) return;
    pageId = place && !isPerson(place) ? place : null;
    personName = isPerson(place) ? place.slice(7) : null;
    editingNotes = false; notesStale = false; notesConflict = null; adding = null; addDraft = {}; touched = false;
    render();
    window.scrollTo(0, 0);
    flushPending();
  }
  function navigate(place) {
    try { history.pushState({ board: true }, '', place ? hashOf(place) : location.pathname + location.search); } catch (e) { /* ignore */ }
    setPage(place);
  }
  // Like navigate, but unsaved notes are saved first through the guarded path.
  function goTo(place) {
    if (onPage() && editingNotes) {
      if (notesConflict) { $('notes-mine').focus(); return; }
      saveNotes().then((saved) => { if (saved) navigate(place); });
      return;
    }
    navigate(place);
  }
  function goBack() {
    if (history.state && history.state.board) history.back(); else navigate(null);
  }
  function onLocation() {
    const place = placeFromHash();
    const target = place && (!loaded || placeExists(place)) ? place : null;
    const here = currentPlace();
    if (here && editingNotes) {
      if (samePlace(target, here)) return;
      if (notesConflict || sameNotes(notesDraft) !== sameNotes(notesBase)) {
        // unsaved notes: stay on the page, save through the guarded path, leave only when it worked
        try { history.pushState({ board: true }, '', hashOf(here)); } catch (e) { /* ignore */ }
        if (leaving || notesConflict) return;
        leaving = true;
        saveNotes().then((saved) => { leaving = false; if (saved) navigate(target); });
        return;
      }
    }
    setPage(target);
  }
  window.addEventListener('popstate', onLocation);
  window.addEventListener('hashchange', onLocation);

  /* ---- building change groups ---- */
  function dropInto(id, status, length, beforeId, lastId) {
    const m = M[id], changes = [];
    if (status && m.status !== status) changes.push({ type: 'set', id, field: 'status', value: status });
    if (length && m.length !== length) changes.push({ type: 'set', id, field: 'length', value: length });
    if (status !== 'done') {
      const order = openIds();
      if (beforeId) changes.push({ type: 'move', id, where: 'above', other: beforeId });
      else if (lastId && (order.indexOf(id) < 0 || order.indexOf(id) < order.indexOf(lastId))) changes.push({ type: 'move', id, where: 'below', other: lastId });
    }
    if (changes.length) send(changes); else render();
  }

  /* ---- drag and drop ---- */
  function clearDropUi() {
    document.querySelectorAll('.dropline').forEach((n) => n.remove());
    document.querySelectorAll('.over').forEach((n) => n.classList.remove('over'));
  }
  document.addEventListener('dragstart', (e) => {
    const card = e.target.closest && e.target.closest('.card');
    if (!card) return;
    drag = { id: card.dataset.id, beforeId: null, lastId: null };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', drag.id);
    setTimeout(() => card.classList.add('dragging'), 0);
  });
  document.addEventListener('dragenter', (e) => {
    if (drag && e.target.closest && e.target.closest('.cell, .donebar')) e.preventDefault();
  });
  document.addEventListener('dragover', (e) => {
    if (!drag) return;
    const zone = e.target.closest && e.target.closest('.cell, .donebar');
    if (!zone) return;
    e.preventDefault();
    clearDropUi();
    zone.classList.add('over');
    drag.beforeId = drag.lastId = null;
    if (zone.classList.contains('cell')) {
      const cards = [...zone.querySelectorAll('.card')].filter((c) => c.dataset.id !== drag.id);
      const target = cards.find((c) => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
      const line = document.createElement('div');
      line.className = 'dropline';
      if (target) { zone.insertBefore(line, target); drag.beforeId = target.dataset.id; }
      else { zone.appendChild(line); if (cards.length) drag.lastId = cards[cards.length - 1].dataset.id; }
    }
  });
  document.addEventListener('drop', (e) => {
    if (!drag) return;
    const zone = e.target.closest && e.target.closest('.cell, .donebar');
    if (!zone) return;
    e.preventDefault();
    const d = drag; drag = null;
    clearDropUi();
    if (!M[d.id]) return;
    if (zone.classList.contains('donebar')) {
      if (M[d.id].status !== 'done') dropInto(d.id, 'done', null, null, null);
    } else {
      dropInto(d.id, zone.dataset.status || (M[d.id].status === 'done' ? 'start' : null), zone.dataset.length || null, d.beforeId, d.lastId);
    }
    flushPending();
  });
  document.addEventListener('dragend', () => {
    drag = null;
    clearDropUi();
    document.querySelectorAll('.dragging').forEach((n) => n.classList.remove('dragging'));
    flushPending();
  });

  /* ---- dropping mail files (out of Outlook, or .msg / .eml files out of Explorer) ---- */
  // A card drag carries text; a file drag carries "Files". Only file drags are handled here.
  const MAIL_LIMIT = 25 * 1024 * 1024;
  let fileDragTimer = null;
  const isFileDrag = (e) => !drag && !!e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') >= 0;
  function hint(text, saving) {
    const h = $('drophint');
    h.textContent = text || '';
    h.hidden = !text;
    h.classList.toggle('saving', !!saving);
  }
  // Where a dropped mail goes: the open mission page, a card, or (anywhere else on the board) a new mission.
  function fileTarget(el) {
    if (personName) return { id: null, el: $('pageview') };
    if (pageId && M[pageId]) return { id: pageId, el: $('pageview') };
    const card = el && el.closest && el.closest('.card');
    if (card && M[card.dataset.id]) return { id: card.dataset.id, el: card };
    return { id: null, el: $('maildrop') };
  }
  function clearFileUi() {
    document.querySelectorAll('.fileover').forEach((n) => n.classList.remove('fileover'));
    document.body.classList.remove('filedrag');
  }
  function endFileDrag() {
    clearTimeout(fileDragTimer);
    fileDragOn = false;
    clearFileUi();
    if (!$('drophint').classList.contains('saving')) hint('');
    flushPending();
  }
  function showFileTarget(e) {
    fileDragOn = true;
    const t = fileTarget(e.target);
    if (!t.el.classList.contains('fileover')) { clearFileUi(); t.el.classList.add('fileover'); }
    document.body.classList.add('filedrag');
    if (personName) hint('Mails attach to a mission: open one first, or drop on the board');
    else if (!$('drophint').classList.contains('saving')) hint(t.id ? 'Drop to attach the mail to ' + t.id + ': ' + M[t.id].title : 'Drop to start a new mission from the mail');
    // dragleave is unreliable when the pointer leaves the window; dragover repeats while it stays.
    clearTimeout(fileDragTimer);
    fileDragTimer = setTimeout(endFileDrag, 400);
  }
  document.addEventListener('dragenter', (e) => { if (isFileDrag(e)) { e.preventDefault(); showFileTarget(e); } });
  document.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault(); // also keeps the browser from opening the file in place of the board
    e.dataTransfer.dropEffect = 'copy';
    showFileTarget(e);
  });
  document.addEventListener('dragleave', (e) => { if (fileDragOn && !e.relatedTarget) endFileDrag(); });
  document.addEventListener('drop', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    const t = fileTarget(e.target);
    const files = Array.from(e.dataTransfer.files || []);
    endFileDrag();
    if (files.length && !personName) saveMails(files, t.id);
  });

  async function upload(url, f) {
    let res;
    try {
      res = await api(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
    } catch (e) {
      return { ok: false, error: '"' + f.name + '" could not be sent. Drop files, not folders, and check that the board server is running.' };
    }
    try { return await res.json(); } catch (e) { return { ok: false, error: 'The server sent an answer the board cannot read.' }; }
  }
  // Each file is one change group. On the board, the first file starts the mission and the rest join it.
  function saveMails(files, id) {
    const problems = [];
    const good = files.filter((f) => {
      if (!/\.(msg|eml)$/i.test(f.name)) { problems.push('"' + f.name + '" is not a mail: only Outlook mails (.msg) and saved mails (.eml) can be attached.'); return false; }
      if (f.size > MAIL_LIMIT) { problems.push('"' + f.name + '" is too large (the limit is 25 MB).'); return false; }
      return true;
    });
    if (!good.length) { showError(problems.join(' ')); return Promise.resolve(); }
    const startNew = !id;
    return enqueue(async () => {
      let target = id;
      const saved = [];
      for (let i = 0; i < good.length; i++) {
        const f = good[i];
        hint('Saving ' + (good.length > 1 ? (i + 1) + ' of ' + good.length + ': ' : '') + f.name + '…', true);
        const url = target ? '/api/missions/' + encodeURIComponent(target) + '/mails?name=' + encodeURIComponent(f.name) : '/api/mails/new?name=' + encodeURIComponent(f.name);
        const r = await upload(url, f);
        if (!r.ok) { problems.push(r.error || '"' + f.name + '" was refused.'); continue; }
        if (!target) target = r.id;
        saved.push(r);
        setState(r.state);
      }
      hint('');
      pendingRefresh = false;
      if (problems.length) showError(problems.join(' ')); else clearError();
      if (saved.length && startNew && target) { navigate(target); return; }
      render();
      if (saved.length && !pageId) say((saved.length > 1 ? saved.length + ' mails' : 'Mail') + ' attached to ' + target + ': ' + saved.map((r) => (r.lines[r.lines.length - 1] || '').replace(/^M-\d+ mail added: /, '')).join('; '), true);
    });
  }

  /* ---- notes ---- */
  // Saves through the guarded path. Resolves true when the editor closed (saved or nothing to save),
  // false when the save was refused and the editor (or the conflict choice) is still on the page.
  function saveNotes() {
    const id = pageId, who = personName, ta = $('notes-edit');
    const v = ta ? ta.value : notesDraft, base = notesBase;
    notesConflict = null; notesStale = false;
    if (sameNotes(v) === sameNotes(base)) { editingNotes = false; render(); flushPending(); return Promise.resolve(true); }
    editingNotes = false;
    const change = id ? { type: 'notes', id, text: v, expect: base } : { type: 'person-notes', name: who, text: v, expect: base };
    return apply({ changes: [change] }, { quiet: true }).then((r) => {
      if (r.ok) { flushPending(); return true; }
      editingNotes = true; notesDraft = v;
      if (r.code === 'notes-changed') { notesConflict = { mine: v, current: r.notes || '' }; clearError(); }
      else showError(r.error || 'The change was refused.');
      render();
      return false;
    });
  }
  // Their text, a blank line, then the lines of the current text that are not already in theirs.
  function mergeBelow(mine, current) {
    const have = new Set(mine.split('\n').map((l) => l.trim()).filter(Boolean));
    const extra = [];
    let gap = false;
    current.split('\n').forEach((l) => {
      if (!l.trim()) { gap = extra.length > 0; return; }
      if (have.has(l.trim())) return;
      if (gap) extra.push('');
      gap = false;
      extra.push(l);
    });
    const head = mine.replace(/\s+$/, '');
    if (!extra.length) return mine;
    return (head ? head + '\n\n' : '') + extra.join('\n') + '\n';
  }

  /* ---- opening with the system's program ---- */
  function launchTarget(btn) {
    if (!pageId || btn.disabled) return;
    const kind = btn.dataset.launch, arg = btn.dataset.arg;
    const body = { id: pageId };
    body[kind] = kind === 'link' ? Number(arg) : arg;
    btn.disabled = true;
    post('/api/open', body).then((r) => {
      btn.disabled = false;
      if (r.ok) { clearError(); const old = btn.textContent; btn.textContent = 'Opening…'; setTimeout(() => { btn.textContent = old; }, 1500); } else showError(r.error || 'The file could not be opened.');
    });
  }

  /* ---- the person page and the team list ---- */
  const MONTHS_BACK = 365, DAYS_AHEAD = 56;
  const dateOf = (d) => (d ? shortDate(d) : '');
  const rangeOf = (from, to) => (to ? H.rangeText(from, to) : shortDate(from) + ' on');
  const countOf = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  const splitNames = (text) => text.split(/,|\band\b|\+/).map((s) => s.trim()).filter(Boolean);

  // The three lanes of one person for drawLanes: missions, absences, plans (the reserve has only missions).
  function personLanes(h, t) {
    const lanes = [];
    const stretches = [];
    h.recent.forEach((g, i) => {
      const lastEnd = g.stretches.reduce((x, s) => (s.end > x ? s.end : x), '');
      g.stretches.forEach((s) => {
        const who = s.who ? ' · ' + s.who : '';
        stretches.push({
          kind: 'work', from: s.from, to: s.end, sub: i, color: missionColor(g.id),
          after: s.end === lastEnd ? g.id + who : '',
          title: g.id + ' ' + g.title + ': ' + rangeOf(s.from, s.to) + (s.open ? ' (still going)' : '') + (s.who ? ' · ' + s.who : '') + ' · with ' + (s.coworkers.length ? s.coworkers.map(plainName).join(', ') : 'nobody'),
          attrs: { 'data-open': g.id },
          drag: { c: 'period', id: g.id, i: s.idx, from: s.from, to: s.to, end: s.end, edges: s.open ? 's' : 'se', people: s.people }
        });
      });
    });
    lanes.push({ label: 'Missions', items: stretches });
    if (h.reserve) return lanes;
    const away = h.away.map((a) => ({ kind: 'away', from: a.from, to: a.to, text: a.reason, title: h.name + ': ' + (a.reason || 'away') + ' ' + rangeOf(a.from, a.to), drag: { c: 'away', name: h.name, i: a.idx, from: a.from, to: a.to, end: a.to || t, edges: a.to ? 'se' : 's' } }));
    if (h.left) away.push({ kind: 'away', from: addDays(h.left, 1), to: '', text: 'left', title: h.name + ' left on ' + shortDate(h.left) });
    lanes.push({ label: 'Absences', items: away });
    const plans = h.events.map((ev) => ({ kind: 'event', sub: 0, from: ev.from, to: ev.to || ev.from, after: ev.text, title: ev.text + ' ' + rangeOf(ev.from, ev.to) }));
    h.plans.forEach((pl) => { if (pl.bar) plans.push({ kind: 'plan', sub: h.events.length ? 1 : 0, from: pl.bar.from, to: pl.bar.to, overdue: pl.overdue, color: missionColor(pl.id), text: pl.id + ' planned', title: pl.text + ': ' + pl.id + ' ' + pl.title + (pl.overdue ? ' (the date has passed)' : ''), attrs: { 'data-open': pl.id }, drag: { c: 'next', name: h.name, id: pl.id, i: pl.idx, from: pl.from, to: '', end: pl.bar.to, edges: '' } }); });
    lanes.push({ label: 'Plans', items: plans });
    return lanes;
  }

  function stretchLine(s) {
    const when = s.open ? shortDate(s.from) + ' to now' : rangeOf(s.from, s.to);
    const who = s.who ? esc(s.who) + ', ' : '';
    const with_ = s.coworkers.length ? 'with ' + namesHtml(s.coworkers, ', ') : 'on their own';
    return when + ', ' + who + with_ + ', ' + countOf(s.workdays, 'workday') + (s.awayDays ? ' (' + countOf(s.awayDays, 'day') + ' away)' : '');
  }

  function entryRow(text, kind, arg, over) {
    return '<div class="entry' + (over ? ' over' : '') + '"><span>' + text + '</span><button type="button" class="x" data-rm-entry="' + kind + '" data-arg="' + esc(arg) + '" aria-label="Remove">×</button></div>';
  }
  const addForm = (kind, fields, label) => '<form class="addline" data-form="' + kind + '">' + fields + '<div><button type="submit" class="btn">' + label + '</button></div></form>';

  function renderPerson() {
    const t = today();
    const h = H.personHistory(S, personName, t);
    const p = H.findPerson(S, personName);
    const name = h.reserve ? 'Outside people' : h.name;
    const from = addDays(t, -MONTHS_BACK), to = addDays(t, DAYS_AHEAD);
    const missionNames = (ids) => ids.map((id) => '<button type="button" class="linkbtn" data-open="' + esc(id) + '">' + esc(id) + '</button>').join(', ');
    const status = (k) => '<span class="chip" style="--st:var(--st-' + esc(k) + ')">' + esc(sLabel(k)) + '</span>';

    const legend = '<div class="legend"><span><i style="background:var(--m0)"></i>work</span>' + (h.reserve ? '' : '<span><i class="hatch"></i>away</span><span><i class="dashed"></i>plan or event</span>') + '<span><i style="background:var(--st-blocked);width:2px"></i>today</span></div>';
    const chart = '<div class="sheet"><h2>The last 12 months</h2>' + legend + '<div class="scroll" id="lanes">' + drawLanes({ from, to, today: t, lanes: personLanes(h, t) }) + '</div></div>';

    const recent = h.recent.length
      ? '<ol class="hist">' + h.recent.map((g) => '<li data-hist="' + esc(g.id) + '"><div class="what"><button type="button" data-open="' + esc(g.id) + '">' + esc(g.id) + ' · ' + esc(g.title) + '</button> ' + status(g.status) + '</div><ul>' +
        g.stretches.map((s) => '<li>' + stretchLine(s) + '</li>').join('') + '<li>' + countOf(g.workdays, 'workday') + ' in all</li></ul></li>').join('') + '</ol>'
      : '<div class="none">No work in the last 12 months.</div>';
    const full = h.full.length
      ? '<ol class="fulllist" id="fulllist">' + h.full.map((f) => '<li><button type="button" data-open="' + esc(f.id) + '">' + esc(f.text) + '</button></li>').join('') + '</ol>'
      : '<div class="none">Nothing yet.</div>';

    let side = '<h2>Today</h2><p class="' + 'state ' + h.state.kind + '">' + esc(h.state.text) + (h.state.missions.length ? ' · on ' + missionNames(h.state.missions) : '') + '</p>';
    if (h.warnings.length) side += '<div class="warnbox">' + h.warnings.map(esc).join('<br>') + '</div>';
    if (h.reserve) {
      side += '<h2>Names seen</h2>' + (h.outsiders.length ? h.outsiders.map((o) => '<div class="entry"><span>' + esc(o.name || 'unnamed') + '</span><span>' + missionNames(o.missions) + '</span></div>').join('') : '<div class="none">Nobody yet.</div>');
    } else {
      const open = S.order.filter((id) => !p.next.some((n) => n.id === id));
      side += '<label>Last day on the team<input class="field" type="date" data-pf="left" value="' + esc(p.left) + '"></label>';
      side += '<h2>Next</h2>' + (p.next.map((n) => entryRow(esc(n.id + (M[n.id] ? ' ' + M[n.id].title : '')) + (n.from ? ' (from ' + dateOf(n.from) + ')' : ''), 'next', n.id, !!n.from && n.from < t && M[n.id] && M[n.id].status !== 'done')).join('') || '<div class="none">Nothing planned.</div>') +
        (open.length ? addForm('next', '<select class="field" name="id" aria-label="Mission">' + open.map((id) => '<option value="' + esc(id) + '">' + esc(id + ' ' + M[id].title) + '</option>').join('') + '</select><input class="field" type="date" name="from" aria-label="Planned start, optional">', 'Plan it') : '');
      side += '<h2>Goals</h2>' + (p.goals.map((g) => entryRow(esc(g.text) + (g.by ? ' (by ' + dateOf(g.by) + ')' : ''), 'goal', g.idx)).join('') || '<div class="none">No goals.</div>') +
        addForm('goal', '<input class="field" name="text" placeholder="Goal" aria-label="Goal"><input class="field" type="date" name="by" aria-label="By, optional">', 'Add goal');
      side += '<h2>Events</h2>' + (p.events.map((ev) => entryRow(esc(ev.text) + ' ' + rangeOf(ev.from, ev.to === ev.from ? '' : ev.to).replace(/ on$/, ''), 'event', ev.idx)).join('') || '<div class="none">No events.</div>') +
        addForm('event', '<input class="field" name="text" placeholder="Event, for example a course" aria-label="Event"><div class="row"><input class="field" type="date" name="from" aria-label="From"><input class="field" type="date" name="to" aria-label="To, optional"></div>', 'Add event');
      side += '<h2>Absences</h2>' + (p.away.map((a) => entryRow(esc((a.reason || 'away') + ', ') + (a.to ? esc(rangeOf(a.from, a.to)) : 'from ' + esc(dateOf(a.from)) + ', back unknown'), 'away', a.idx)).join('') || '<div class="none">None recorded.</div>') +
        addForm('away', '<div class="row"><input class="field" type="date" name="from" aria-label="From"><input class="field" type="date" name="to" aria-label="To, empty when the return is unknown"></div><input class="field" name="reason" list="kinds" placeholder="vacation, sick, reserve duty, course" aria-label="Kind of absence" autocomplete="off"><datalist id="kinds"><option value="vacation"></option><option value="sick"></option><option value="reserve duty"></option><option value="course"></option></datalist>', 'Add absence');
    }

    $('pageview').innerHTML =
      '<div class="page-top"><button type="button" class="btn" data-back>Back to board</button><span class="id">' + (h.reserve ? 'Outside the team' : 'Person') + '</span></div>' +
      '<div class="pagehead"><h1 id="person-name">' + esc(name) + '</h1><span class="state ' + h.state.kind + '">' + esc(h.state.text) + '</span></div>' +
      '<div class="page"><div>' + chart +
        '<div class="sheet"><h2>Recent history</h2>' + recent + '</div>' +
        '<div class="sheet"><h2>Full history</h2>' + full + '</div>' +
        notesSheet('Notes', p.notes, null) +
      '</div><div class="side">' + side + '</div></div>';
  }

  // Edits on the person page go through /api/apply like every other change.
  function personClick(t) {
    const name = personName;
    const rm = t.closest('[data-rm-entry]');
    if (rm) {
      const kind = rm.dataset.rmEntry;
      send([{ type: 'person-entry', name, kind, remove: kind === 'next' ? rm.dataset.arg : +rm.dataset.arg }]);
    }
  }
  $('pageview').addEventListener('submit', (e) => {
    const f = e.target.closest && e.target.closest('form[data-form]');
    if (!f || !personName) return;
    e.preventDefault();
    const kind = f.dataset.form, v = (n) => (f.elements[n] ? f.elements[n].value.trim() : '');
    touched = false;
    let add;
    if (kind === 'away') { if (!v('from')) { f.elements.from.focus(); return; } add = { from: v('from'), to: v('to'), reason: v('reason') }; }
    else if (kind === 'next') add = { id: v('id'), from: v('from') };
    else if (kind === 'goal') { if (!v('text')) { f.elements.text.focus(); return; } add = { text: v('text'), by: v('by') }; }
    else { if (!v('text') || !v('from')) { f.elements[v('text') ? 'from' : 'text'].focus(); return; } add = { text: v('text'), from: v('from'), to: v('to') }; }
    send([{ type: 'person-entry', name: personName, kind, add }]);
  });

  function renderTeam() {
    $('teamlist').innerHTML = H.team(S, today()).map((h) => '<div class="teamrow"><a class="nm" href="#person=' + encodeURIComponent(h.name) + '" data-person="' + esc(h.name) + '" draggable="false">' + esc(h.reserve ? 'reserve' : h.name) + '</a><span class="st ' + h.state.kind + '">' + esc(h.state.text) + '</span>' +
      (h.state.missions.length && !h.reserve ? '<span class="soft">on ' + h.state.missions.map((id) => '<button type="button" class="linkbtn" data-open="' + esc(id) + '">' + esc(id) + '</button>').join(', ') + '</span>' : '') + '</div>').join('') || '<div class="none">Nobody yet.</div>';
  }
  function toggleTeam() {
    const panel = $('teampanel');
    panel.hidden = !panel.hidden;
    if (!panel.hidden) { renderTeam(); $('team-new').focus(); }
  }
  function addPerson(input) {
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    apply({ changes: [{ type: 'person-new', name }] }).then((r) => { if (r.ok) input.value = ''; });
  }

  /* ---- clicks ---- */
  function copyText(text, btn) {
    const done = () => { const old = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = old; }, 1500); };
    const fallback = () => {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { /* nothing more to try */ }
      ta.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
  }
  const val = (id) => ($(id) ? $(id).value.trim() : '');

  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t.closest) return;
    const copy = t.closest('[data-copy]');
    if (copy) { copyText(copy.dataset.copy, copy); return; }
    const launch = t.closest('[data-launch]');
    if (launch) { launchTarget(launch); return; }
    if (t.closest('#errclose')) { clearError(); return; }
    const sw = t.closest('.switch button');
    if (sw) { view = sw.dataset.view; store.set('view', view); tlLeft = null; render(); return; }
    const zm = t.closest('[data-zoom]');
    if (zm) { zoom = zm.dataset.zoom; store.set('zoom', zoom); tlLeft = null; render(); return; }
    const who = t.closest('[data-person]');
    if (who) { e.preventDefault(); goTo('person=' + who.dataset.person); return; }
    const opener = t.closest('[data-open], .card');
    if (opener) { goTo(opener.dataset.open || opener.dataset.id); return; }
    if (t.closest('#teambtn')) { toggleTeam(); return; }
    if (t.closest('#team-close')) { $('teampanel').hidden = true; return; }
    if (t.closest('#team-add')) { addPerson($('team-new')); return; }
    if (!onPage()) return;
    const id = pageId, m = id ? M[id] : null;
    if (t.closest('[data-back]')) {
      if (!editingNotes) { goBack(); return; }
      if (notesConflict) { $('notes-mine').focus(); return; }
      saveNotes().then((saved) => { if (saved) goBack(); });
      return;
    }
    if (t.closest('[data-keep-mine]')) { notesDraft = $('notes-mine').value; notesBase = notesConflict.current; notesConflict = null; saveNotes(); return; }
    if (t.closest('[data-keep-other]')) { editingNotes = false; notesConflict = null; notesStale = false; notesDraft = ''; pendingRefresh = false; loadState().then(() => render()); return; }
    if (t.closest('[data-put-below]')) {
      notesDraft = mergeBelow($('notes-mine').value, notesConflict.current); notesBase = notesConflict.current; notesConflict = null; notesStale = false;
      render(); const ta = $('notes-edit'); if (ta) ta.focus();
      return;
    }
    if (t.closest('[data-cancel-notes]')) { editingNotes = false; render(); flushPending(); return; }
    if (t.closest('[data-edit-notes]')) {
      if (editingNotes) saveNotes();
      else { const cur = id ? m.notes : H.findPerson(S, personName).notes; editingNotes = true; notesStale = false; notesDraft = cur; notesBase = cur; render(); $('notes-edit').focus(); }
      return;
    }
    if (personName) { personClick(t); return; }
    const add = t.closest('[data-add]');
    if (add) { adding = add.dataset.add; addDraft = {}; render(); const f = document.querySelector('.addform .field'); if (f) f.focus(); return; }
    if (t.closest('[data-cancel-item]')) { adding = null; addDraft = {}; render(); flushPending(); return; }
    if (t.closest('[data-save-item]')) {
      let change;
      if (adding === 'mail') {
        const subject = val('it-subject');
        if (!subject) { $('it-subject').focus(); return; }
        change = { type: 'mail', id, add: { subject, from: val('it-from'), date: val('it-date'), body: $('it-body') ? $('it-body').value : '' } };
      } else {
        const target = val('it-target');
        if (!target) { $('it-target').focus(); return; }
        change = { type: 'link', id, add: { name: val('it-name'), target } };
      }
      send([change]).then((r) => { if (r.ok) { adding = null; addDraft = {}; touched = false; render(); flushPending(); } });
      return;
    }
    let b;
    if ((b = t.closest('[data-rm-mail]'))) { send([{ type: 'mail', id, remove: b.dataset.rmMail }]); return; }
    if ((b = t.closest('[data-rm-link]'))) { send([{ type: 'link', id, remove: +b.dataset.rmLink }]); return; }
    if ((b = t.closest('[data-rm-person]'))) { send([{ type: 'person', id, remove: b.dataset.rmPerson }]); return; }
    if ((b = t.closest('[data-rm-period]'))) { send([{ type: 'period', id, remove: +b.dataset.rmPeriod }]); return; }
    if (t.closest('[data-add-period]')) {
      // Open only while work is going on and none is open; otherwise a one-day period to edit.
      const m = M[id], day = today();
      const open = m.status === 'working' && !m.periods.some((p) => !p.to);
      send([{ type: 'period', id, add: { from: day, to: open ? '' : day } }]);
    }
  });

  /* ---- edits on the mission page ---- */
  $('pageview').addEventListener('change', (e) => {
    const t = e.target, id = pageId;
    if (personName && t.dataset.pf === 'left') {
      touched = false;
      const p = H.findPerson(S, personName);
      if (t.value !== (p.left || '')) send([{ type: 'person-set', name: personName, field: 'left', value: t.value }]).then(() => flushPending());
      return;
    }
    if (!id || !M[id]) return;
    touched = false;
    const m = M[id];
    if (t.dataset.f) {
      if (t.value === (m[t.dataset.f] || '')) { flushPending(); return; }
      send([{ type: 'set', id, field: t.dataset.f, value: t.value }]).then(() => flushPending());
      return;
    }
    if (t.dataset.p !== undefined) {
      send([{ type: 'period', id, set: { index: +t.dataset.p, [t.dataset.k]: t.value } }]);
      return;
    }
    if (t.dataset.rankpos !== undefined) {
      const open = openIds(), pos = Math.max(1, Math.min(open.length, parseInt(t.value, 10) || 1));
      if (pos === open.indexOf(id) + 1) { render(); return; }
      send([{ type: 'rank', id, to: pos }]);
    }
  });
  document.addEventListener('input', (e) => {
    const t = e.target;
    touched = true;
    if (t.id === 'notes-edit' || t.id === 'notes-mine') notesDraft = t.value;
    else if (t.id && t.id.indexOf('it-') === 0) addDraft[t.id] = t.value;
  });
  document.addEventListener('focusin', () => { touched = false; });
  document.addEventListener('focusout', () => { setTimeout(flushPending, 0); });

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (e.key === 'Escape' && onPage() && !editingNotes && !adding && !(t.matches && t.matches('input, textarea, select'))) { goBack(); return; }
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (t.classList && t.classList.contains('card')) { e.preventDefault(); navigate(t.dataset.id); return; }
    if (e.key === 'Enter' && t.dataset && t.dataset.addPerson !== undefined && t.value.trim()) {
      const names = splitNames(t.value);
      t.value = ''; touched = false;
      send(names.map((n) => ({ type: 'person', id: pageId, add: n })));
      return;
    }
    if (e.key === 'Enter' && t.dataset && t.dataset.pwho !== undefined && t.value.trim()) {
      const names = splitNames(t.value);
      t.value = ''; touched = false;
      send([{ type: 'period', id: pageId, set: { index: +t.dataset.pwho, people: names } }]);
      return;
    }
    if (e.key === 'Enter' && t.id === 'team-new') { e.preventDefault(); addPerson(t); return; }
    if (e.key === 'Enter' && t.id === 'cmdtext') { e.preventDefault(); applyText(); return; }
    if (e.key === 'Enter' && t.dataset && t.dataset.f && t.tagName === 'INPUT') { t.blur(); }
  });

  /* ---- change by text, undo ---- */
  function say(text, ok) { $('msg').textContent = text; $('msg').className = 'msg' + (ok ? ' ok' : ''); }
  async function applyText() {
    const input = $('cmdtext'), raw = input.value.trim();
    if (!raw) return say('Type a change first, for example: M-013 above M-009');
    const r = await apply({ text: raw }, { quiet: true });
    if (!r.ok) return say(r.error || 'The change was refused.');
    input.value = '';
    say(r.lines && r.lines.length ? 'Applied: ' + r.lines.join('; ') : 'Nothing to change, it is already like that.', true);
  }
  $('cmdgo').addEventListener('click', applyText);
  $('undo').addEventListener('click', () => {
    enqueue(async () => {
      const r = await post('/api/undo');
      finish(r, false);
      if (r.ok) say(r.lines && r.lines.length ? 'Undone: ' + r.lines.join('; ') : 'Nothing to undo.', true);
    });
  });

  /* ---- new mission ---- */
  function showNewForm(show) {
    $('newform').hidden = !show;
    if (show) { $('new-title').value = ''; $('new-title').focus(); }
  }
  $('newbtn').addEventListener('click', () => showNewForm($('newform').hidden));
  $('new-cancel').addEventListener('click', () => showNewForm(false));
  $('newform').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('new-title').value.trim();
    if (!title) { $('new-title').focus(); return; }
    const r = await apply({ changes: [{ type: 'new', title, length: $('new-length').value }] });
    if (!r.ok) return;
    const line = (r.lines || []).map((l) => /^(M-\d+) new:/.exec(l)).find(Boolean);
    showNewForm(false);
    if (line) navigate(line[1]);
  });

  /* ---- theme ---- */
  const THEMES = ['auto', 'light', 'dark'];
  function applyTheme() {
    if (theme === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = theme;
    $('theme').textContent = 'Theme: ' + theme;
  }
  $('theme').addEventListener('click', () => { theme = THEMES[(THEMES.indexOf(theme) + 1) % 3]; store.set('theme', theme); applyTheme(); });

  $('lock').addEventListener('click', () => {
    post('/api/logout', {}).then(() => toLogin());
  });

  /* ---- live refresh ---- */
  function connect() {
    const es = new EventSource('/api/events');
    es.addEventListener('open', () => { showConn(false); requestRefresh(); });
    es.addEventListener('changed', requestRefresh);
    es.addEventListener('error', () => {
      showConn(true);
      if (es.readyState === 2) {
        es.close();
        // A refused stream looks like any other failure; ask the server whether the board is locked.
        fetch('/api/state', { cache: 'no-store' }).then((r) => { if (r.status === 401) toLogin(); }).catch(() => {});
        setTimeout(connect, 2000);
      }
    });
  }

  // Does the entry a dragged bar was drawn from still read as it did? Looked up in the server's state, not the page's.
  const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  let freshState = null;
  function verifyBar(meta) {
    return enqueue(async () => {
      const res = await api('/api/state', { cache: 'no-store' });
      const data = await res.json();
      freshState = data;
      let e;
      if (meta.c === 'period' || meta.c === 'blocked') {
        const m = (data.missions || []).find((x) => x.id === meta.id);
        e = m && (meta.c === 'period' ? m.periods : m.blocked)[meta.i];
        return !!e && e.from === meta.from && e.to === meta.to && (meta.c === 'blocked' || sameList(e.people, meta.people));
      }
      const p = H.findPerson(data, meta.name);
      e = p && p[meta.c].find((x) => x.idx === meta.i);
      return !!e && e.from === meta.from && (meta.c === 'next' ? e.id === meta.id : e.to === meta.to);
    });
  }
  function barStale() {
    showError('The data changed, try again.');
    if (freshState) setState(freshState);
    render();
  }
  attachDrag({ send, verify: verifyBar, stale: barStale, begin: () => { barHeld = true; }, end: () => { barHeld = false; flushPending(); } });

  /* ---- start ---- */
  const savedView = store.get('view'), savedTheme = store.get('theme');
  if (['status', 'length', 'rank', 'team', 'timeline'].indexOf(savedView) >= 0) view = savedView;
  if (['quarter', 'year'].indexOf(store.get('zoom')) >= 0) zoom = store.get('zoom');
  if (THEMES.indexOf(savedTheme) >= 0) theme = savedTheme;
  applyTheme();
  { const place = placeFromHash(); if (isPerson(place)) personName = place.slice(7); else pageId = place; }
  loadState().catch(() => showConn(true));
  connect();
})();
