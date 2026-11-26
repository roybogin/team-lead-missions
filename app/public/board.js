'use strict';
// The mission board. State lives on the server: GET /api/state to read, POST /api/apply and
// POST /api/undo to change, /api/events to hear about changes made elsewhere.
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

  let S = { missions: [], order: [], log: [] };
  let M = {};
  let stateJson = '';
  let loaded = false;
  let view = 'status';
  let theme = 'auto';
  let pageId = null;
  let drag = null;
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
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sLabel = (k) => (STATUSES.find((s) => s.key === k) || { label: k }).label;
  const lLabel = (k) => (LENGTHS.find((l) => l.key === k) || { label: k }).label;
  const openIds = () => S.order;
  const store = {
    get(k) { try { return localStorage.getItem(PREFIX + k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(PREFIX + k, v); } catch (e) { /* storage is optional */ } }
  };

  /* ---- small helpers ---- */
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
  function rich(text) {
    let out = '', list = false;
    String(text || '').split(/\r?\n/).forEach((raw) => {
      const bullet = raw.match(/^\s*[-*]\s+(.*)$/), head = raw.match(/^#{1,3}\s+(.*)$/);
      if (bullet) { if (!list) { out += '<ul>'; list = true; } out += '<li>' + inline(bullet[1], NOTE) + '</li>'; return; }
      if (list) { out += '</ul>'; list = false; }
      if (head) out += '<h3>' + inline(head[1], NOTE) + '</h3>';
      else if (raw.trim()) out += '<p>' + inline(raw, NOTE) + '</p>';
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
  async function post(url, body) {
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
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
    S = { missions: next.missions || [], order: next.order || [], log: next.log || [] };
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
      const res = await fetch('/api/state', { cache: 'no-store' });
      const data = await res.json();
      if (!data || !data.missions) throw new Error('bad state');
      const changed = setState(data);
      const firstLoad = !loaded;
      loaded = true;
      if (pageId && !M[pageId]) { pageId = null; try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ } }
      if (changed || firstLoad) render();
    });
  }
  const blocked = () => !!drag || fileDragOn || (!!pageId && (editingNotes || touched));
  const sameNotes = (s) => String(s == null ? '' : s).replace(/\r\n|\r/g, '\n').replace(/\s+$/, '');
  // While the notes editor is open a refresh does not redraw the page; it only checks whether the notes changed on disk.
  function peekNotes() {
    const id = pageId;
    return enqueue(async () => {
      const res = await fetch('/api/state', { cache: 'no-store' });
      const data = await res.json();
      if (!editingNotes || notesConflict || pageId !== id) return;
      const m = (data.missions || []).find((x) => x.id === id);
      if (!m) return;
      notesStale = sameNotes(m.notes) !== sameNotes(notesBase);
      const n = $('notes-notice');
      if (n) n.hidden = !notesStale;
    }).catch(() => {});
  }
  function requestRefresh() {
    if (pageId && editingNotes && !drag && !fileDragOn) { pendingRefresh = true; if (!notesConflict) peekNotes(); return; }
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
    $('boardview').hidden = !!pageId;
    $('pageview').hidden = !pageId;
    if (pageId) renderPage(); else renderBoard();
    document.title = pageId ? pageId + ' ' + M[pageId].title + ' - Mission board' : 'Mission board';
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

  function cardHtml(id, showStatus) {
    const m = M[id];
    const idx = openIds().indexOf(id);
    const rank = m.status === 'done' || idx < 0 ? '' : idx + 1;
    const bits = [];
    if (showStatus) bits.push('<span class="chip">' + esc(sLabel(m.status)) + '</span>');
    if (view === 'rank') bits.push(esc(lLabel(m.length).toLowerCase()));
    if (m.people.length) bits.push(esc(m.people.join(' + ')));
    if (m.status === 'blocked' && m.waiting) bits.push('waiting on ' + esc(m.waiting));
    if (m.due && m.status !== 'done') bits.push(dueHtml(m.due));
    if ((m.status === 'working' || m.status === 'partial') && workText(m)) bits.push(esc(workText(m)));
    return '<div role="button" tabindex="0" class="card' + (flash.has(id) ? ' flash' : '') + '" draggable="true" data-id="' + esc(id) + '" style="--st:var(--st-' + esc(m.status) + ')">' +
      '<span class="rank">' + rank + '</span><span class="title">' + esc(m.title) + '</span>' +
      (bits.length ? '<span class="meta">' + bits.join(', ') + '</span>' : '') + '</div>';
  }

  function renderBoard() {
    const open = openIds();
    const nextIds = open.filter((id) => M[id].status === 'start');
    if (nextIds.length) {
      const m = M[nextIds[0]];
      const then = nextIds.slice(1, 3).map((id) => '<button type="button" data-open="' + esc(id) + '">' + esc(M[id].title) + '</button>').join(' and ');
      $('next').innerHTML = '<small>Next mission you can start</small><h1><button type="button" data-open="' + esc(nextIds[0]) + '">' + esc(m.title) + '</button></h1>' +
        '<p>' + lLabel(m.length) + (m.people.length ? ', for ' + esc(m.people.join(' + ')) : '') + (m.due ? ', ' + dueHtml(m.due) : '') + (then ? '. After that: ' + then : '') + '</p>';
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
    } else {
      html += '<div class="grid by-rank"><div class="colhead">Most important first <span class="hint">drag to reorder across every status and length</span></div><div class="cell">' + open.map((id) => cardHtml(id, true)).join('') + '</div></div>';
    }
    $('board').innerHTML = html;
    const done = S.missions.filter((m) => m.status === 'done').map((m) => m.id);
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
    $('pageview').innerHTML =
      '<div class="page-top"><button type="button" class="btn" data-back>Back to board</button><span class="id">' + esc(id) + '</span></div>' +
      '<input class="page-title" data-f="title" aria-label="Title" value="' + esc(m.title) + '">' +
      '<div class="page"><div>' +
        '<div class="sheet"><div class="bar"><h2>Notes and context</h2><span>' + (notesConflict ? '' : (editingNotes ? '<button type="button" class="linkbtn" data-cancel-notes>Cancel</button> &nbsp; ' : '') + '<button type="button" class="linkbtn" data-edit-notes>' + (editingNotes ? 'Save notes' : 'Edit') + '</button>') + '</span></div>' +
          (editingNotes ? notesEditor() : '<div class="notes">' + rich(m.notes) + '</div>') + '</div>' +
        '<div class="sheet"><div class="bar"><h2>Mails and links</h2><span><button type="button" class="linkbtn" data-add="mail">Add mail</button> &nbsp; <button type="button" class="linkbtn" data-add="link">Add link</button></span></div>' +
          (mails + links || '<div class="none">Nothing attached yet.</div>') + addForm + '</div>' +
      '</div><div class="side">' +
        '<label>Status<select class="field" data-f="status">' + opt(STATUSES, m.status) + '</select></label>' +
        '<label>Length<select class="field" data-f="length">' + opt(LENGTHS, m.length) + '</select></label>' +
        (m.status === 'done' ? '' : '<label>Importance<span class="rankrow"><input class="field" type="number" min="1" max="' + open.length + '" data-rankpos value="' + (open.indexOf(id) + 1) + '"> of ' + open.length + '</span></label>') +
        '<label>Who does it<span class="people">' + (m.people.map((p) => '<span class="person">' + esc(p) + '<button type="button" class="x" data-rm-person="' + esc(p) + '" aria-label="Remove ' + esc(p) + '">×</button></span>').join('') || '<span class="none">nobody yet</span>') + '</span><input class="field" data-add-person placeholder="Add a person, press Enter"></label>' +
        '<label>Waiting on<input class="field" data-f="waiting" value="' + esc(m.waiting) + '" placeholder="person or team"></label>' +
        '<label>Deadline<input class="field" type="date" data-f="due" value="' + esc(m.due) + '"></label>' +
        '<label>Partners<input class="field" data-f="partners" value="' + esc(m.partners) + '"></label>' +
        '<h2>When it was worked on</h2>' +
        (m.periods.map((p, i) => '<div class="period"><input class="field" type="date" data-p="' + i + '" data-k="from" value="' + esc(p.from) + '" aria-label="From"><span>to</span><input class="field" type="date" data-p="' + i + '" data-k="to" value="' + esc(p.to) + '" aria-label="To, empty while ongoing"><button type="button" class="x" data-rm-period="' + i + '" aria-label="Remove period">×</button></div>').join('') || '<div class="none">Not started yet.</div>') +
        '<button type="button" class="linkbtn" data-add-period>Add a period</button>' +
        '<h2>Changes to this mission</h2><ul class="mini" id="minilog">' + (mine.join('') || '<li>None yet.</li>') + '</ul>' +
      '</div></div>';
  }

  /* ---- navigation: the open mission page is in the URL hash ---- */
  const idFromHash = () => { const m = /^#(M-\d{3,})$/.exec(location.hash); return m ? m[1] : null; };
  function setPage(id) {
    if (id === pageId) return;
    pageId = id;
    editingNotes = false; notesStale = false; notesConflict = null; adding = null; addDraft = {}; touched = false;
    render();
    window.scrollTo(0, 0);
    flushPending();
  }
  function navigate(id) {
    try { history.pushState({ board: true }, '', id ? '#' + id : location.pathname + location.search); } catch (e) { /* ignore */ }
    setPage(id);
  }
  function goBack() {
    if (history.state && history.state.board) history.back(); else navigate(null);
  }
  function onLocation() {
    const id = idFromHash();
    const target = id && (!loaded || M[id]) ? id : null;
    if (pageId && editingNotes) {
      if (target === pageId) return;
      if (notesConflict || sameNotes(notesDraft) !== sameNotes(notesBase)) {
        // unsaved notes: stay on the page, save through the guarded path, leave only when it worked
        try { history.pushState({ board: true }, '', '#' + pageId); } catch (e) { /* ignore */ }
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
    if (!$('drophint').classList.contains('saving')) hint(t.id ? 'Drop to attach the mail to ' + t.id + ': ' + M[t.id].title : 'Drop to start a new mission from the mail');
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
    if (files.length) saveMails(files, t.id);
  });

  async function upload(url, f) {
    let res;
    try {
      res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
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
    const id = pageId, ta = $('notes-edit');
    const v = ta ? ta.value : notesDraft, base = notesBase;
    notesConflict = null; notesStale = false;
    if (sameNotes(v) === sameNotes(base)) { editingNotes = false; render(); flushPending(); return Promise.resolve(true); }
    editingNotes = false;
    return apply({ changes: [{ type: 'notes', id, text: v, expect: base }] }, { quiet: true }).then((r) => {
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
    if (sw) { view = sw.dataset.view; store.set('view', view); render(); return; }
    const opener = t.closest('[data-open], .card');
    if (opener) { navigate(opener.dataset.open || opener.dataset.id); return; }
    if (!pageId) return;
    const id = pageId, m = M[id];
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
      else { editingNotes = true; notesStale = false; notesDraft = m.notes; notesBase = m.notes; render(); $('notes-edit').focus(); }
      return;
    }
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
      const m = M[id], today = localDate();
      const open = m.status === 'working' && !m.periods.some((p) => !p.to);
      send([{ type: 'period', id, add: { from: today, to: open ? '' : today } }]);
    }
  });

  /* ---- edits on the mission page ---- */
  $('pageview').addEventListener('change', (e) => {
    const t = e.target, id = pageId;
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
    if (e.key === 'Escape' && pageId && !editingNotes && !adding && !(t.matches && t.matches('input, textarea, select'))) { goBack(); return; }
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (t.classList && t.classList.contains('card')) { e.preventDefault(); navigate(t.dataset.id); return; }
    if (e.key === 'Enter' && t.dataset && t.dataset.addPerson !== undefined && t.value.trim()) {
      const names = t.value.split(/,|\band\b|\+/).map((s) => s.trim()).filter(Boolean);
      t.value = ''; touched = false;
      send(names.map((n) => ({ type: 'person', id: pageId, add: n })));
      return;
    }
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

  /* ---- live refresh ---- */
  function connect() {
    const es = new EventSource('/api/events');
    es.addEventListener('open', () => { showConn(false); requestRefresh(); });
    es.addEventListener('changed', requestRefresh);
    es.addEventListener('error', () => {
      showConn(true);
      if (es.readyState === 2) { es.close(); setTimeout(connect, 2000); }
    });
  }

  /* ---- start ---- */
  const savedView = store.get('view'), savedTheme = store.get('theme');
  if (['status', 'length', 'rank'].indexOf(savedView) >= 0) view = savedView;
  if (THEMES.indexOf(savedTheme) >= 0) theme = savedTheme;
  applyTheme();
  pageId = idFromHash();
  loadState().catch(() => showConn(true));
  connect();
})();
