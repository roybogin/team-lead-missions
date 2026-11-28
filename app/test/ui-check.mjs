// Drives the real board in headless Chrome (Chrome DevTools Protocol over Node's built-in WebSocket)
// against a temporary copy of sample-data, and checks both the page and the files on disk.
//   node app/test/ui-check.mjs        (needs Node 22 and /usr/bin/google-chrome, or CHROME=<path>)
// Drags use real pointer input (Input.dispatchMouseEvent, with Input.setInterceptDrags and
// Input.dispatchDragEvent to carry the drag across, which headless Chrome needs).
// Mail files are dropped with Input.dispatchDragEvent carrying file paths (DragData.files), so
// Chrome builds the File objects itself, as it does for a drop from Explorer.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server.mjs';
import { checkData } from '../lib/store.mjs';
import { writePasswordFile } from '../lib/password.mjs';
import { buildMsg } from './cfb.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The sample's absences sit around this day; the server and the board both take "today" from it.
const TODAY = '2026-11-27';
process.env.MISSIONS_TODAY = TODAY;
// Where the person page screenshots go, when the caller names a folder.
// An invented password; the page logs in with it like a person would.
const PASSWORD = 'sample pass 123';
// Node's own requests (the page keeps its own cookie) log in once too.
let nodeCookie = '';
const KEEP_SHOTS = process.env.SHOTS_DIR || '';

// ---------- DevTools client ----------
class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = [];
    ws.addEventListener('message', (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id) { const p = this.pending.get(msg.id); if (p) { this.pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); } }
      else for (const h of this.handlers) h(msg);
    });
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('Cannot open the DevTools socket.'))); });
    return new Cdp(ws);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  on(fn) { this.handlers.push(fn); }
  once(method, ms = 3000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.handlers = this.handlers.filter((h) => h !== h1); reject(new Error('Timed out waiting for ' + method)); }, ms);
      const h1 = (msg) => { if (msg.method === method) { clearTimeout(t); this.handlers = this.handlers.filter((h) => h !== h1); resolve(msg.params); } };
      this.handlers.push(h1);
    });
  }
}

// ---------- state shared by the checks ----------
const results = [];
const problems = [];       // page exceptions and console errors
const opened = [];         // what the server's recording opener received
let refusals = 0, mailRefusals = 0, lockedAnswers = 0, cdp, dataDir, dropDir, shotDir, shotN = 0, base;

const disk = {
  read: (rel) => fs.readFile(path.join(dataDir, ...rel.split('/')), 'utf8'),
  exists: async (rel) => { try { await fs.stat(path.join(dataDir, ...rel.split('/'))); return true; } catch { return false; } },
  mission: (id) => disk.read(`missions/${id}/mission.md`),
  order: async () => (await disk.read('order.txt')).split(/\r?\n/).filter(Boolean),
  list: (rel) => fs.readdir(path.join(dataDir, ...rel.split('/'))),
};
const headerValue = (text, key) => { const m = new RegExp('^' + key + ':[ \\t]*(.*)$', 'm').exec(text.split(/\r?\n---\r?\n/)[0] || ''); return m ? m[1].trim() : null; };
function splitDoc(text) {
  const lines = text.split('\n'); let seen = 0, at = 0;
  for (let i = 0; i < lines.length; i++) { at += lines[i].length + 1; if (lines[i] === '---' && ++seen === 2) break; }
  return { header: text.slice(0, at), notes: text.slice(at) };
}
async function snapshot() {
  const out = {};
  async function walk(abs, rel) {
    for (const e of await fs.readdir(abs, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) await walk(path.join(abs, e.name), r); else out[r] = await fs.readFile(path.join(abs, e.name), 'utf8');
    }
  }
  await walk(dataDir, '');
  return JSON.stringify(out);
}

// ---------- page helpers ----------
async function ev(expr) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('Page script failed: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}
// A wait ends as soon as its condition holds, so a generous floor costs nothing and survives a busy machine.
const PATIENCE = 12000;
async function waitFor(expr, ms = 4000, what = expr) {
  const end = Date.now() + Math.max(ms, PATIENCE);
  for (;;) {
    let v; try { v = await ev(expr); } catch { v = false; }
    if (v) return v;
    if (Date.now() > end) throw new Error('Timed out waiting for: ' + what);
    await sleep(60);
  }
}
async function waitDisk(fn, ms = 4000, what = 'the files') {
  const end = Date.now() + Math.max(ms, PATIENCE);
  for (;;) {
    let v; try { v = await fn(); } catch { v = false; }
    if (v) return v;
    if (Date.now() > end) throw new Error('Timed out waiting for ' + what + ' on disk');
    await sleep(60);
  }
}
const rectOf = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({block:'nearest'}); const r = e.getBoundingClientRect(); return {x:r.left,y:r.top,w:r.width,h:r.height,b:r.bottom,r:r.right}; })()`);
async function need(sel) { const r = await rectOf(sel); if (!r) throw new Error('Not on the page: ' + sel); return r; }
const mouse = (type, x, y, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
async function click(sel) {
  const r = await need(sel);
  const x = r.x + r.w / 2, y = r.y + Math.min(r.h / 2, 14);
  await mouse('mouseMoved', x, y, { button: 'none', buttons: 0 });
  await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y);
}
async function typeInto(sel, text) {
  await click(sel);
  await cdp.send('Input.insertText', { text });
}
const key = async (k, code = k, vk = 0) => {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, text: k === 'Enter' ? '\r' : undefined });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
};
const enter = () => key('Enter', 'Enter', 13);
async function setValue(sel, value) { // for date and number inputs: set, then fire the events a person's edit fires
  await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', {bubbles:true})); e.dispatchEvent(new Event('change', {bubbles:true})); })()`);
}
async function shot(name) {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(shotDir, String(++shotN).padStart(2, '0') + '-' + name + '.png'), Buffer.from(r.data, 'base64'));
}

// Real drag: press, move, let Chrome hand the drag over (setInterceptDrags), then drive dragEnter/Over/Drop.
async function dragTo(fromSel, toPoint) {
  const r = await need(fromSel);
  const from = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  const to = await toPoint();
  await cdp.send('Input.setInterceptDrags', { enabled: true });
  const intercepted = cdp.once('Input.dragIntercepted', 3000);
  await mouse('mouseMoved', from.x, from.y, { button: 'none', buttons: 0 });
  await mouse('mousePressed', from.x, from.y);
  for (let i = 1; i <= 4; i++) await mouse('mouseMoved', from.x + i * 4, from.y + i * 4);
  const { data } = await intercepted;
  const d = (type, x, y) => cdp.send('Input.dispatchDragEvent', { type, x, y, data });
  await d('dragEnter', from.x + 16, from.y + 16);
  const steps = 5;
  for (let i = 1; i <= steps; i++) await d('dragOver', from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps);
  await d('dragOver', to.x, to.y);
  await d('drop', to.x, to.y);
  await mouse('mouseReleased', to.x, to.y);
  await cdp.send('Input.setInterceptDrags', { enabled: false });
  dragMode.real++;
}
const dragMode = { real: 0, files: 0 };

// A drop of files from outside the page (Explorer or Outlook): dragEnter, dragOver, then an
// optional look at the highlight, then drop.
async function dropFiles(names, toPoint, whileOver) {
  const to = await toPoint();
  const data = { items: [], files: names.map((n) => path.join(dropDir, n)), dragOperationsMask: 1 };
  const d = (type, x, y) => cdp.send('Input.dispatchDragEvent', { type, x, y, data });
  await d('dragEnter', to.x - 20, to.y - 20);
  await d('dragOver', to.x - 10, to.y - 10);
  await d('dragOver', to.x, to.y);
  if (whileOver) await whileOver();
  await d('drop', to.x, to.y);
  dragMode.files++;
}
const hintText = () => ev(`document.getElementById('drophint').hidden ? '' : document.getElementById('drophint').textContent`);
// A point just below the last card of a cell, or in the upper part of a given card.
const belowLast = (cellSel) => async () => {
  const c = await need(cellSel);
  const last = await ev(`(() => { const cs = document.querySelectorAll(${JSON.stringify(cellSel + ' .card')}); const r = cs[cs.length-1].getBoundingClientRect(); return {x:r.left+r.width/2, y:r.bottom+4}; })()`);
  return { x: last.x, y: Math.min(last.y, c.b - 2) };
};
const aboveCard = (cardSel) => async () => { const r = await need(cardSel); return { x: r.x + r.w / 2, y: r.y + 3 }; };
const centre = (sel) => async () => { const r = await need(sel); return { x: r.x + r.w / 2, y: r.y + r.h / 2 }; };

const cardIds = (scope) => ev(`[...document.querySelectorAll(${JSON.stringify(scope + ' .card')})].map((c) => c.dataset.id)`);

// The page starts on the login page; type the password like a person and wait for the board.
async function logIn(password = PASSWORD) {
  await waitFor(`location.pathname === '/login' && !!document.getElementById('loginform')`, 8000, 'the login page');
  await waitFor(`document.readyState === 'complete'`, 4000, 'the login page to finish loading');
  await typeInto('#password', password);
  await waitFor(`document.getElementById('password').value.length === ${password.length}`, 4000, 'the password to be typed');
  await key('Enter', 'Enter', 13);
  await waitFor(`document.querySelectorAll('.card').length > 0`, 8000, 'the board to load');
}

// ---------- checks ----------
const checks = [];
const check = (name, fn) => checks.push({ name, fn });
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

check('1 board loads: 14 open cards, 7 done, next mission headline', async () => {
  const open = await ev(`document.querySelectorAll('#board .card').length`);
  const done = await ev(`document.querySelectorAll('#donebar .card').length`);
  const head = await ev(`document.querySelector('#next h1').textContent.trim()`);
  const title = headerValue(await disk.mission('M-009'), 'title');
  must(open === 14, `${open} open cards, expected 14`);
  must(done === 7, `${done} cards in the done bar, expected 7`);
  must(head === title, `headline "${head}", expected "${title}"`);
  await shot('board-by-status');
});

check('1b card shows who we wait on and the partners', async () => {
  const meta = await ev(`(document.querySelector('.card[data-id="M-003"] .who-with') || {}).textContent`);
  must(meta === 'waiting on Dana in Legal · with Legal, Finance', `card line "${meta}"`);
  const bare = await ev(`document.querySelector('.card[data-id="M-009"] .who-with') === null`);
  must(bare, 'a mission with neither field shows an empty line');
});

check('2 by status: drag M-013 into Blocked / Short', async () => {
  await dragTo('.card[data-id="M-013"]', belowLast('.cell[data-status="blocked"][data-length="short"]'));
  await waitFor(`!!document.querySelector('.cell[data-status="blocked"][data-length="short"] .card[data-id="M-013"]')`, 4000, 'M-013 in the Blocked/Short square');
  const st = headerValue(await disk.mission('M-013'), 'status');
  must(st === 'blocked', `mission.md says status: ${st}`);
  await shot('after-status-drag');
});

check('3 by importance: drag M-007 above the first card', async () => {
  await click('.switch button[data-view="rank"]');
  await waitFor(`document.querySelector('.grid.by-rank')`);
  await dragTo('.card[data-id="M-007"]', aboveCard('#board .card'));
  await waitFor(`document.querySelector('#board .card').dataset.id === 'M-007'`, 4000, 'M-007 first on the page');
  const order = await disk.order();
  must(order[0] === 'M-007', `order.txt starts with ${order[0]}`);
  const page = await cardIds('#board');
  must(page.join() === order.join(), 'page order differs from order.txt');
  await shot('after-importance-drag');
});

check('4 by length: drag a short mission into the Long column', async () => {
  await click('.switch button[data-view="length"]');
  await waitFor(`document.querySelector('.grid.by-length')`);
  must(headerValue(await disk.mission('M-001'), 'length') === 'short', 'M-001 is not short to begin with');
  await dragTo('.card[data-id="M-001"]', belowLast('.cell[data-length="long"]'));
  await waitFor(`!!document.querySelector('.cell[data-length="long"] .card[data-id="M-001"]')`, 4000, 'M-001 in the Long column');
  const len = headerValue(await disk.mission('M-001'), 'length');
  must(len === 'long', `mission.md says length: ${len}`);
  await shot('after-length-drag');
});

check('5 done bar: drag a card onto it', async () => {
  await dragTo('.card[data-id="M-004"]', centre('#donebar'));
  await waitFor(`!!document.querySelector('#donebar .card[data-id="M-004"]')`, 4000, 'M-004 in the done bar');
  const st = headerValue(await disk.mission('M-004'), 'status');
  must(st === 'done', `mission.md says status: ${st}`);
  must(!(await disk.order()).includes('M-004'), 'M-004 is still in order.txt');
  must((await ev(`document.querySelectorAll('#donebar .card').length`)) === 8, 'done bar does not hold 8 cards');
  await shot('after-done-drag');
});

check('6 text change: "M-010 to top" works, nonsense changes nothing', async () => {
  await typeInto('#cmdtext', 'M-010 to top');
  await enter();
  await waitDisk(async () => (await disk.order())[0] === 'M-010', 4000, 'M-010 first in order.txt');
  // The file is written before the page gets the answer, so wait for the message.
  await waitFor(`document.getElementById('msg').textContent.length > 0`, 3000, 'a message after the change').catch(() => {});
  const okMsg = await ev(`({cls: document.getElementById('msg').className, text: document.getElementById('msg').textContent})`);
  must(/\bok\b/.test(okMsg.cls) && okMsg.text.includes('M-010'), `message after success: "${okMsg.text}" (${okMsg.cls})`);
  await shot('text-change');
  const before = await snapshot();
  await typeInto('#cmdtext', 'blah blah nonsense');
  await enter();
  await waitFor(`document.getElementById('msg').textContent.length > 0 && !document.getElementById('msg').classList.contains('ok')`, 3000, 'a red error message');
  const bad = await ev(`document.getElementById('msg').textContent`);
  await sleep(300);
  must((await snapshot()) === before, 'a file changed after the nonsense line');
  must(bad.length > 5, 'error message is empty');
  await ev(`document.getElementById('cmdtext').value = ''`);
  await shot('text-error');
});

check('7 mission page M-003: title, note headings, 3 mails, links', async () => {
  await click('.card[data-id="M-003"]');
  await waitFor(`!document.getElementById('pageview').hidden`);
  const info = await ev(`({
    title: document.querySelector('.page-title').value, hash: location.hash,
    h3: [...document.querySelectorAll('.notes h3')].map((h) => h.textContent),
    mails: document.querySelectorAll('.item[data-mail]').length,
    mailLink: (document.querySelector('.item[data-mail] a') || {}).getAttribute && document.querySelector('.item[data-mail] a').getAttribute('href'),
    links: document.querySelectorAll('.item[data-link]').length,
    web: [...document.querySelectorAll('.item[data-link] a')].map((a) => a.getAttribute('href') + '|' + a.target),
    path: [...document.querySelectorAll('.item[data-link] .path')].map((p) => p.querySelector('code').textContent + '|' + p.querySelector('button').textContent),
    notePaths: document.querySelectorAll('.notes .path').length,
  })`);
  must(info.title === headerValue(await disk.mission('M-003'), 'title'), `title "${info.title}"`);
  must(info.hash === '#M-003', `hash ${info.hash}`);
  must(info.h3.join('|') === 'Background|Where it stands|Decisions|Data', `headings ${info.h3.join('|')}`);
  must(info.mails === 3, `${info.mails} mails`);
  must(info.mailLink === '/files/M-003/mails/2026-11-09-questionnaire.eml', `mail link ${info.mailLink}`);
  must(info.links === 2, `${info.links} links`);
  must(info.web.length === 1 && info.web[0] === 'https://intranet.example/audit/2025|_blank', `web links ${info.web}`);
  must(info.path.length === 1 && info.path[0] === '\\\\share\\missions\\M-003|Copy path', `path links ${info.path}`);
  must(info.notePaths >= 1, 'no copy-path button inside the notes');
  const fetched = await ev(`fetch('/files/M-003/mails/2026-11-09-questionnaire.eml').then((r) => r.status)`);
  must(fetched === 200, `original mail file answers ${fetched}`);
  const line = await ev(`document.getElementById('statusline').textContent`);
  must(line === 'Blocked on someone · waiting on Dana in Legal · with Legal, Finance', `status line "${line}"`);
  await shot('mission-page');
});

check('8 editing the notes changes the notes and nothing else', async () => {
  const before = splitDoc(await disk.mission('M-003'));
  await click('[data-edit-notes]');
  await waitFor(`document.getElementById('notes-edit')`);
  await ev(`(() => { const t = document.getElementById('notes-edit'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); })()`);
  await cdp.send('Input.insertText', { text: '\nAdded by the check.\n' });
  await shot('notes-editor');
  await click('[data-edit-notes]');
  await waitDisk(async () => (await disk.mission('M-003')).includes('Added by the check.'), 4000, 'the new notes');
  const after = splitDoc(await disk.mission('M-003'));
  must(after.header === before.header, 'the header changed');
  must(after.notes === before.notes + '\nAdded by the check.\n', 'notes are not the old notes plus the addition');
  await waitFor(`document.querySelector('.notes').textContent.includes('Added by the check.')`);
});

check('9 person added and removed, deadline changed, importance 1', async () => {
  await typeInto('[data-add-person]', 'Noa');
  await enter();
  await waitDisk(async () => headerValue(await disk.mission('M-003'), 'people') === 'me, Noa', 4000, 'people: me, Noa');
  await waitFor(`document.querySelectorAll('.person').length === 2`);
  await click('[data-rm-person="Noa"]');
  await waitDisk(async () => headerValue(await disk.mission('M-003'), 'people') === 'me', 4000, 'people: me');
  await setValue('[data-f="due"]', '2026-12-31');
  await waitDisk(async () => headerValue(await disk.mission('M-003'), 'due') === '2026-12-31', 4000, 'due: 2026-12-31');
  await setValue('[data-rankpos]', '1');
  await waitDisk(async () => (await disk.order())[0] === 'M-003', 4000, 'M-003 first in order.txt');
  await waitFor(`document.querySelector('[data-rankpos]').value === '1'`);
  await shot('page-edits');
});

let mailsBefore;
check('10 add a link and a mail through the forms', async () => {
  await click('[data-add="link"]');
  await typeInto('#it-name', 'Check link');
  await typeInto('#it-target', 'https://example.org/check');
  await click('[data-save-item]');
  await waitDisk(async () => (await disk.mission('M-003')).includes('link: Check link | https://example.org/check'), 4000, 'the link header line');
  await waitFor(`document.querySelectorAll('.item[data-link]').length === 3`);
  await click('[data-add="link"]');
  await typeInto('#it-name', 'Windows folder');
  await typeInto('#it-target', 'C:\\work\\check');
  await click('[data-save-item]');
  await waitFor(`document.querySelectorAll('.item[data-link] .path').length === 2`);
  const winOpensNothing = await ev(`[...document.querySelectorAll('.item[data-link]')].filter((i) => i.textContent.includes('C:\\\\work\\\\check') && i.querySelector('a')).length === 0`);
  must(winOpensNothing, 'a Windows path got a clickable link');
  mailsBefore = await disk.list('missions/M-003/mails');
  await click('[data-add="mail"]');
  await typeInto('#it-subject', 'Check mail subject');
  await typeInto('#it-from', 'Checker');
  await setValue('#it-date', '2026-11-24');
  await typeInto('#it-body', 'Body of the check mail.');
  await shot('add-mail-form');
  await click('[data-save-item]');
  await waitDisk(async () => (await disk.list('missions/M-003/mails')).length === mailsBefore.length + 1, 4000, 'a new mail file');
  const added = (await disk.list('missions/M-003/mails')).find((f) => !mailsBefore.includes(f));
  const text = await disk.read('missions/M-003/mails/' + added);
  must(/^subject: Check mail subject$/m.test(text) && /^from: Checker$/m.test(text) && /^date: 2026-11-24$/m.test(text) && text.includes('Body of the check mail.'), 'mail file lacks its header or text: ' + JSON.stringify(text));
  await waitFor(`document.querySelectorAll('.item[data-mail]').length === 4`);
  await shot('mail-added');
});

check('11 undo reverts the last change on disk and on the page', async () => {
  await click('[data-back]');
  await waitFor(`!document.getElementById('boardview').hidden`);
  await click('#undo');
  await waitDisk(async () => (await disk.list('missions/M-003/mails')).length === mailsBefore.length, 4000, 'the mail file gone');
  await waitFor(`document.querySelector('#log li .who:nth-child(3), #log li .who:nth-child(2)') && /undo/.test(document.querySelector('#log li').textContent)`, 4000, 'an undo entry at the top of the log');
  await click('.card[data-id="M-003"]');
  await waitFor(`document.querySelectorAll('.item[data-mail]').length === 3`, 4000, '3 mails on the page');
  must((await disk.mission('M-003')).includes('link: Windows folder | C:\\work\\check'), 'undo went too far: the Windows link is gone');
  await shot('after-undo');
  await click('[data-back]');
});

check('12 new mission: folder M-022 exists and its page opens', async () => {
  await click('#newbtn');
  await typeInto('#new-title', 'Check the printer queue');
  await ev(`(() => { const s = document.getElementById('new-length'); s.value = 'medium'; })()`);
  await shot('new-mission-form');
  await click('#new-create');
  await waitDisk(() => disk.exists('missions/M-022/mission.md'), 4000, 'missions/M-022/mission.md');
  const text = await disk.mission('M-022');
  must(headerValue(text, 'title') === 'Check the printer queue' && headerValue(text, 'length') === 'medium', 'M-022 header wrong: ' + text.slice(0, 120));
  await waitFor(`location.hash === '#M-022' && !document.getElementById('pageview').hidden && document.querySelector('.page-title').value === 'Check the printer queue'`, 4000, 'the M-022 page');
  await shot('new-mission-page');
  await click('[data-back]');
  await waitFor(`!document.getElementById('boardview').hidden`);
});

check('13 outside change by the command line appears without a reload', async () => {
  await click('.switch button[data-view="rank"]');
  await ev(`window.__marker = 'same page'; window.__flashed = []; new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => { if (n.querySelectorAll) n.querySelectorAll('.card.flash').forEach((c) => window.__flashed.push(c.dataset.id)); }))).observe(document.getElementById('board'), {childList: true, subtree: true}); true`);
  must((await cardIds('#board'))[0] !== 'M-002', 'M-002 is already first');
  await new Promise((resolve, reject) => execFile(process.execPath, [path.join(ROOT, 'app', 'missions.mjs'), '--data', dataDir, 'apply', 'M-002 to top', '--by', 'glm'], (e, so, se) => (e ? reject(new Error(se || e.message)) : resolve())));
  const t0 = Date.now();
  await waitFor(`document.querySelector('#board .card').dataset.id === 'M-002'`, 3000, 'M-002 first on the page within 3 seconds');
  const took = Date.now() - t0;
  await waitFor(`document.querySelector('#log li .who') && document.querySelector('#log li .who').textContent === 'glm'`, 3000, 'glm at the top of the log');
  const same = await ev(`window.__marker`);
  const flashed = await ev(`window.__flashed`);
  must(same === 'same page', 'the page was reloaded');
  must(flashed.includes('M-002'), 'M-002 did not flash; flashed: ' + flashed.join());
  must((await disk.order())[0] === 'M-002', 'order.txt does not start with M-002');
  await shot('outside-change-' + took + 'ms');
});

check('14 typing is not interrupted by a refresh; it catches up after', async () => {
  await click('.card[data-id="M-003"]');
  await waitFor(`!document.getElementById('pageview').hidden`);
  await click('[data-f="partners"]');
  await cdp.send('Input.insertText', { text: ' + Ops' });
  await new Promise((resolve, reject) => execFile(process.execPath, [path.join(ROOT, 'app', 'missions.mjs'), '--data', dataDir, 'apply', 'M-003 waiting on: Nobody Special', '--by', 'glm'], (e, so, se) => (e ? reject(new Error(se || e.message)) : resolve())));
  await sleep(1500);
  const during = await ev(`({partners: document.querySelector('[data-f="partners"]').value, waiting: document.querySelector('[data-f="waiting"]').value, focused: document.activeElement === document.querySelector('[data-f="partners"]')})`);
  must(during.partners.endsWith(' + Ops') && during.focused, 'typed text or focus was lost: ' + JSON.stringify(during));
  must(during.waiting === 'Dana in Legal', 'the page re-rendered under the typist: waiting is ' + during.waiting);
  await key('Tab', 'Tab', 9);
  await waitFor(`document.querySelector('[data-f="waiting"]').value === 'Nobody Special'`, 3000, 'the refresh after typing ended');
  await waitDisk(async () => headerValue(await disk.mission('M-003'), 'partners') === 'Legal, Finance + Ops', 3000, 'partners saved');
  await shot('typing-guard');
  await click('[data-back]');
});

check('15 dark theme and layout survive a reload; #M-003 reload; Back button', async () => {
  await click('#theme'); await click('#theme');
  must((await ev(`document.documentElement.dataset.theme`)) === 'dark', 'theme is not dark after two clicks');
  await click('.switch button[data-view="length"]');
  await cdp.send('Page.reload'); await waitFor(`document.querySelectorAll('.card').length > 0`);
  const after = await ev(`({theme: document.documentElement.dataset.theme, view: document.querySelector('.switch button[aria-pressed="true"]').dataset.view, bg: getComputedStyle(document.body).backgroundColor})`);
  must(after.theme === 'dark' && after.view === 'length', 'after reload: ' + JSON.stringify(after));
  await shot('dark-by-length');
  await click('.card[data-id="M-003"]');
  await waitFor(`location.hash === '#M-003'`);
  await cdp.send('Page.reload');
  await waitFor(`!document.getElementById('pageview').hidden && document.querySelector('.page-title') && document.querySelector('.page-title').value.includes('audit')`, 4000, 'the M-003 page after reload');
  await shot('reload-on-hash');
  await ev(`history.back()`);
  await waitFor(`!document.getElementById('boardview').hidden && location.hash === ''`, 3000, 'the board after Back');
  await ev(`history.forward()`);
  await waitFor(`!document.getElementById('pageview').hidden && location.hash === '#M-003'`, 3000, 'the page after Forward');
  await ev(`history.back()`);
  await waitFor(`!document.getElementById('boardview').hidden`);
  await click('#theme'); // back to auto
});

check('16 markup in notes and titles is shown as text', async () => {
  await ev(`window.__xss = undefined`);
  const evil = '<img src=x onerror="window.__xss=1">';
  await typeInto('#cmdtext', 'M-011 note: ' + evil);
  await enter();
  await waitDisk(async () => (await disk.mission('M-011')).includes(evil), 4000, 'the note');
  await ev(`document.getElementById('cmdtext').value = ''`);
  await typeInto('#cmdtext', 'M-005 title: <i>Fix</i> & "quote" <script>window.__xss=2</script>');
  await enter();
  await waitFor(`document.querySelector('.card[data-id="M-005"] .title').textContent.includes('<script>')`, 4000, 'the new title on the card');
  must((await ev(`document.querySelectorAll('.card .title i, .card .title script').length`)) === 0, 'the title produced elements');
  await click('.card[data-id="M-011"]');
  await waitFor(`!document.getElementById('pageview').hidden`);
  const info = await ev(`({text: document.querySelector('.notes').textContent, imgs: document.querySelectorAll('#pageview img').length})`);
  await sleep(300);
  must(info.text.includes(evil), 'the note is not shown as text: ' + info.text);
  must(info.imgs === 0, 'an <img> element exists');
  must((await ev(`typeof window.__xss`)) === 'undefined', 'window.__xss was set');
  await shot('xss-as-text');
  await click('[data-back]');
});

check('18 a mail file dropped on a card is attached to that mission', async () => {
  must(!(await disk.exists('missions/M-006/mails')), 'M-006 has mails already');
  await dropFiles(['Printer queue.eml'], centre('.card[data-id="M-006"]'), async () => {
    const over = await ev(`({card: document.querySelector('.card[data-id="M-006"]').classList.contains('fileover'), zone: document.getElementById('maildrop').classList.contains('fileover')})`);
    const h = await hintText();
    must(over.card && !over.zone, 'highlight while over the card: ' + JSON.stringify(over));
    must(/attach the mail to M-006/.test(h), 'hint while over the card: ' + h);
    await shot('file-over-card');
  });
  await waitDisk(async () => (await disk.list('missions/M-006/mails')).length === 2, 4000, 'the original and the mail file of M-006');
  const names = (await disk.list('missions/M-006/mails')).sort();
  must(names.join('|') === '2026-11-17-printer-queue-on-floor-3.md|Printer queue.eml', 'files: ' + names.join('|'));
  const md = await disk.read('missions/M-006/mails/2026-11-17-printer-queue-on-floor-3.md');
  must(/^from: Dana Example <dana@example\.org>$/m.test(md) && /^file: Printer queue\.eml$/m.test(md) && md.includes('stuck again'), 'mail file: ' + md);
  await waitFor(`/Mail attached to M-006/.test(document.getElementById('msg').textContent)`, 3000, 'the attached message');
  must(await ev(`!document.getElementById('boardview').hidden && !document.querySelector('.fileover') && document.getElementById('drophint').hidden`), 'the board is not back to normal after the drop');
  await shot('file-dropped-on-card');
});

check('19 a .msg dropped on a mission page is attached to it', async () => {
  await click('.card[data-id="M-012"]');
  await waitFor(`!document.getElementById('pageview').hidden && location.hash === '#M-012'`);
  const before = await ev(`document.querySelectorAll('.item[data-mail]').length`);
  await dropFiles(['Laptop order.msg'], centre('.page .sheet'), async () => {
    must(await ev(`document.getElementById('pageview').classList.contains('fileover')`), 'the page is not highlighted');
    must(/attach the mail to M-012/.test(await hintText()), 'hint on the page');
    await shot('file-over-page');
  });
  await waitFor(`document.querySelectorAll('.item[data-mail]').length === ${before + 1}`, 4000, 'one more mail on the page');
  must(await disk.exists('missions/M-012/mails/Laptop order.msg'), 'the .msg is not in M-012/mails');
  must(await disk.exists('missions/M-012/mails/2026-11-20-laptop-order-for-noa.md'), 'the mail file is not in M-012/mails');
  const link = await ev(`[...document.querySelectorAll('.item[data-mail] a')].map((a) => a.getAttribute('href')).find((h) => h.endsWith('.msg'))`);
  must(link === '/files/M-012/mails/Laptop%20order.msg', 'link to the original: ' + link);
  must(await ev(`document.querySelector('.item[data-mail] .sub').textContent.length > 0`), 'no sender line');
  await shot('file-dropped-on-page');
  await click('[data-back]');
  await waitFor(`!document.getElementById('boardview').hidden`);
});

check('20 two files dropped on the new-mission zone start one mission with both mails', async () => {
  must(!(await disk.exists('missions/M-023')), 'M-023 exists already');
  await ev(`window.__saving = []; new MutationObserver(() => { const h = document.getElementById('drophint'); if (h.classList.contains('saving')) window.__saving.push(h.textContent); }).observe(document.getElementById('drophint'), {childList: true, attributes: true, characterData: true, subtree: true}); true`);
  await dropFiles(['Laptop order.msg', 'Printer queue.eml'], centre('#maildrop'), async () => {
    must(await ev(`document.getElementById('maildrop').classList.contains('fileover') && document.body.classList.contains('filedrag')`), 'the zone is not highlighted');
    must(/start a new mission/.test(await hintText()), 'hint over the zone');
    await shot('files-over-zone');
  });
  await waitFor(`location.hash === '#M-023' && !document.getElementById('pageview').hidden && document.querySelectorAll('.item[data-mail]').length === 2`, 6000, 'the M-023 page with two mails');
  const saving = await ev(`window.__saving`);
  must(saving.includes('Saving 1 of 2: Laptop order.msg…') && saving.includes('Saving 2 of 2: Printer queue.eml…'), 'saving states: ' + JSON.stringify(saving));
  const text = await disk.mission('M-023');
  must(headerValue(text, 'title') === 'Laptop order for Noa' && headerValue(text, 'status') === 'start' && headerValue(text, 'length') === 'short', 'M-023 header: ' + text.slice(0, 160));
  const files = (await disk.list('missions/M-023/mails')).sort();
  must(files.length === 4 && files.includes('Laptop order.msg') && files.includes('Printer queue.eml'), 'M-023 mails: ' + files.join('|'));
  must((await disk.order()).slice(-1)[0] === 'M-023', 'M-023 is not last in order.txt');
  await shot('new-mission-from-mails');
  await click('[data-back]');
  await waitFor(`!document.getElementById('boardview').hidden`);
});

check('21 a damaged .msg and a .pdf are refused with sentences; card drags still work after', async () => {
  const before = await snapshot();
  await dropFiles(['Broken.msg', 'Budget.pdf'], centre('.card[data-id="M-006"]'));
  await waitFor(`!document.getElementById('errbar').hidden && /damaged/.test(document.getElementById('errtext').textContent)`, 4000, 'the error bar');
  const err = await ev(`document.getElementById('errtext').textContent`);
  must(/"Budget\.pdf" is not a mail/.test(err) && /"Broken\.msg" could not be read/.test(err), 'error text: ' + err);
  await sleep(300);
  must((await snapshot()) === before, 'a file changed after the refused drop');
  await shot('file-refused');
  await click('#errclose');
  const id = await ev(`[...document.querySelectorAll('#board .card')].map((c) => c.dataset.id).find((x) => x !== 'M-006')`);
  await dragTo(`.card[data-id="${id}"]`, centre('#donebar'));
  await waitDisk(async () => headerValue(await disk.mission(id), 'status') === 'done', 4000, id + ' done after a card drag');
  must(!(await disk.exists('missions/M-024')), 'the card drag created a mission');
});

check('22 "Open" on a link, a note path and a mail original asks the server to open exactly those', async () => {
  await ev(`location.hash = '#M-003'`);
  await waitFor(`!document.getElementById('pageview').hidden && document.querySelector('.page-title')`, 4000, 'the M-003 page');
  const mission = (await (await fetch(base + 'api/state', { headers: { Cookie: nodeCookie } })).json()).missions.find((m) => m.id === 'M-003');
  const linkIdx = mission.links.findIndex((l) => l.target === '\\\\share\\missions\\M-003');
  must(linkIdx >= 0, 'sample link missing');
  opened.length = 0;
  // a link
  await click(`.item[data-link="${linkIdx}"] [data-launch="link"]`);
  await waitDisk(async () => opened.length === 1, 4000, 'the opener call for the link');
  must(opened[0] === '\\\\share\\missions\\M-003', 'link opened ' + JSON.stringify(opened[0]));
  // a path inside the notes
  const notePath = await ev(`document.querySelector('.notes [data-launch="note"]').dataset.arg`);
  must(/answers-v3\.docx$/.test(notePath), 'first note path ' + notePath);
  await click('.notes [data-launch="note"]');
  await waitDisk(async () => opened.length === 2, 4000, 'the opener call for the note path');
  must(opened[1] === notePath, 'note opened ' + JSON.stringify(opened[1]));
  // a mail original: Open in mail program sits beside the download link
  const beside = await ev(`(() => { const b = document.querySelector('.item[data-mail] [data-launch="mail"]'); return b ? b.previousElementSibling.getAttribute('href') + '|' + b.textContent : null; })()`);
  must(beside === '/files/M-003/mails/2026-11-09-questionnaire.eml|Open in mail program', 'mail button ' + beside);
  await click('.item[data-mail] [data-launch="mail"]');
  await waitDisk(async () => opened.length === 3, 4000, 'the opener call for the mail');
  must(opened[2] === path.join(dataDir, 'missions', 'M-003', 'mails', '2026-11-09-questionnaire.eml'), 'mail opened ' + JSON.stringify(opened[2]));
  const copies = await ev(`document.querySelectorAll('.item[data-link] .path button[data-copy], .notes .path button[data-copy]').length`);
  must(copies >= 2, 'Copy path buttons are gone');
  must(await ev(`document.getElementById('errbar').hidden`), 'the error bar showed after a good open');
  await shot('open-buttons');
});

check('23 a link to a .bat shows Copy path but no Open button', async () => {
  await click('[data-add="link"]');
  await typeInto('#it-name', 'Batch');
  await typeInto('#it-target', 'C:\\tools\\run.BAT.');
  await click('[data-save-item]');
  await waitFor(`[...document.querySelectorAll('.item[data-link]')].some((i) => i.textContent.includes('run.BAT'))`, 4000, 'the .bat link');
  const info = await ev(`(() => { const i = [...document.querySelectorAll('.item[data-link]')].find((x) => x.textContent.includes('run.BAT')); return { copy: i.querySelectorAll('[data-copy]').length, open: i.querySelectorAll('[data-launch]').length }; })()`);
  must(info.copy === 1 && info.open === 0, 'bat link buttons ' + JSON.stringify(info));
  const other = await ev(`[...document.querySelectorAll('.item[data-link]')].filter((i) => i.querySelector('.path') && i.querySelector('[data-launch]')).length`);
  must(other >= 2, 'the other path links lost their Open button');
  must(opened.length === 3, 'the opener was called again: ' + opened.length);
});

// ---------- notes guard (checks 24-28 run on M-007) ----------
let conflictRefusals = 0;
const agentNote = (text) => new Promise((resolve, reject) => execFile(process.execPath, [path.join(ROOT, 'app', 'missions.mjs'), '--data', dataDir, 'apply', 'M-007 note: ' + text, '--by', 'glm'], (e, so, se) => (e ? reject(new Error(se || e.message)) : resolve())));
async function openNotesEditor(typed) {
  if (!(await ev(`document.getElementById('pageview').hidden`)) && !(await ev(`!!document.querySelector('.page-top .id') && document.querySelector('.page-top .id').textContent === 'M-007'`))) { await click('[data-back]'); await waitFor(`document.getElementById('pageview').hidden`); }
  if (await ev(`document.getElementById('pageview').hidden`)) { await click('.card[data-id="M-007"]'); await waitFor(`!document.getElementById('pageview').hidden`); }
  await click('[data-edit-notes]');
  await waitFor(`document.getElementById('notes-edit')`);
  await ev(`(() => { const t = document.getElementById('notes-edit'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); })()`);
  await cdp.send('Input.insertText', { text: typed });
}
// Editor open with typed text, an agent line appended, the notice shown, save pressed: the choice is on the page.
async function makeConflict(typed, agentLine) {
  await openNotesEditor(typed);
  await agentNote(agentLine);
  await waitFor(`(() => { const n = document.getElementById('notes-notice'); return n && !n.hidden; })()`, 4000, 'the notice above the editor');
  conflictRefusals++;
  await click('[data-edit-notes]');
  await waitFor(`document.getElementById('notes-conflict')`, 4000, 'the choice between the two texts');
}
const notesOf = async (id) => splitDoc(await disk.mission(id)).notes;

check('24 notes guard: notice while editing, refused save shows both texts and three buttons', async () => {
  const before = await notesOf('M-007');
  await openNotesEditor('\nPerson text A.\n');
  const hiddenAtFirst = await ev(`document.getElementById('notes-notice').hidden`);
  must(hiddenAtFirst, 'the notice shows before anything changed');
  await agentNote('Agent line A');
  await waitFor(`(() => { const n = document.getElementById('notes-notice'); return n && !n.hidden && n.textContent.includes('changed elsewhere'); })()`, 4000, 'the notice');
  must((await ev(`document.getElementById('notes-edit').value`)).includes('Person text A.'), 'typed text was lost when the notice appeared');
  must((await notesOf('M-007')) === before + TODAY + ': Agent line A\n', 'the agent line is not on disk');
  conflictRefusals++;
  await click('[data-edit-notes]');
  await waitFor(`document.getElementById('notes-conflict')`, 4000, 'the choice');
  const info = await ev(`({mine: document.getElementById('notes-mine').value, theirs: document.getElementById('notes-theirs').value, theirsRO: document.getElementById('notes-theirs').readOnly, buttons: [...document.querySelectorAll('#notes-conflict .btn')].map((b) => b.textContent), text: document.getElementById('notes-conflict').textContent})`);
  must(info.mine.includes('Person text A.'), 'their text is missing');
  must(info.theirs.includes('Agent line A') && !info.theirs.includes('Person text A.') && info.theirsRO, 'the current text is wrong or editable');
  must(info.buttons.join('|') === 'Keep mine|Keep the other|Put the other below mine', 'buttons: ' + info.buttons.join('|'));
  must(/changed elsewhere/.test(info.text), 'no sentence about the change');
  const after = await notesOf('M-007');
  must(after.includes('Agent line A') && !after.includes('Person text A.'), 'the file does not hold just the agent version');
  await shot('notes-conflict');
});

check('25 "Put the other below mine" then save: person text, then the agent line, once', async () => {
  await click('[data-put-below]');
  await waitFor(`document.getElementById('notes-edit')`);
  const v = await ev(`document.getElementById('notes-edit').value`);
  must(v.indexOf('Person text A.') >= 0 && v.indexOf('Person text A.') < v.indexOf('Agent line A'), 'order wrong in the editor: ' + v);
  await click('[data-edit-notes]');
  await waitDisk(async () => !(await ev(`!!document.getElementById('notes-edit')`)), 4000, 'the editor closed');
  const n = await notesOf('M-007');
  const before = n.split('Agent line A').length - 1;
  must(before === 1, 'the agent line appears ' + before + ' times');
  must(n.indexOf('Person text A.') < n.indexOf('Agent line A') && n.endsWith('Agent line A\n'), 'person text does not come first: ' + n);
  await click('[data-back]');
  await waitFor(`document.getElementById('pageview').hidden`);
});

check('26 "Keep mine": the file holds only the person text', async () => {
  await makeConflict('\nPerson text C.\n', 'Agent line C');
  await click('[data-keep-mine]');
  await waitDisk(async () => (await notesOf('M-007')).includes('Person text C.'), 4000, 'the person text');
  const n = await notesOf('M-007');
  must(!n.includes('Agent line C'), 'the agent line is still there');
  await waitFor(`!document.getElementById('notes-edit') && !document.getElementById('notes-conflict')`);
  await click('[data-back]');
  await waitFor(`document.getElementById('pageview').hidden`);
});

check('27 "Keep the other": the file is unchanged and the page shows the agent version', async () => {
  await makeConflict('\nPerson text D.\n', 'Agent line D');
  const before = await snapshot();
  await click('[data-keep-other]');
  await waitFor(`!document.getElementById('notes-conflict') && document.querySelector('.notes') && document.querySelector('.notes').textContent.includes('Agent line D')`, 4000, 'the agent version');
  must(!(await ev(`document.querySelector('.notes').textContent`)).includes('Person text D.'), 'their text is on the page');
  must((await snapshot()) === before, 'files changed');
  await click('[data-back]');
  await waitFor(`document.getElementById('pageview').hidden`);
});

check('28 Back to board: with a conflict it stays and shows the choice; without it saves and leaves', async () => {
  await makeConflict('\nPerson text E.\n', 'Agent line E');
  await click('[data-back]');
  await sleep(300);
  must(await ev(`!document.getElementById('pageview').hidden && !!document.getElementById('notes-conflict') && document.getElementById('notes-mine').value.includes('Person text E.')`), 'left the page or lost the choice');
  await click('[data-keep-other]');
  await waitFor(`!document.getElementById('notes-conflict')`);
  // unsaved text, agent writes in the meantime, Back: refused, stays with the choice
  await openNotesEditor('\nPerson text F.\n');
  await agentNote('Agent line F');
  await sleep(500);
  conflictRefusals++;
  await click('[data-back]');
  await waitFor(`document.getElementById('notes-conflict')`, 4000, 'the choice after Back');
  must(await ev(`!document.getElementById('pageview').hidden`), 'left the page');
  must(!(await notesOf('M-007')).includes('Person text F.'), 'the text was saved over the agent');
  await click('[data-keep-mine]');
  await waitDisk(async () => (await notesOf('M-007')).includes('Person text F.'), 4000, 'keep mine');
  await waitFor(`!document.getElementById('notes-edit') && !document.getElementById('notes-conflict')`);
  await click('[data-back]');
  await waitFor(`document.getElementById('pageview').hidden`);
  // no conflict: Back saves and leaves
  await openNotesEditor('\nPerson text G.\n');
  await click('[data-back]');
  await waitFor(`document.getElementById('pageview').hidden`, 4000, 'the board after Back');
  await waitDisk(async () => (await notesOf('M-007')).includes('Person text G.'), 4000, 'the text saved by Back');
});

check('29 add a period on a blocked mission: it is a closed one-day period and `check` stays OK', async () => {
  if (!(await ev(`document.getElementById('pageview').hidden`))) { await click('[data-back]'); await waitFor(`document.getElementById('pageview').hidden`); }
  await click('.card[data-id="M-012"]');
  await waitFor(`!document.getElementById('pageview').hidden && document.querySelector('[data-add-period]')`);
  must(headerValue(await disk.mission('M-012'), 'status') === 'blocked', 'M-012 is not blocked');
  await click('[data-add-period]');
  await waitFor(`document.querySelectorAll('.period').length === 1`, 4000, 'one period on the page');
  const today = TODAY;
  await waitDisk(async () => headerValue(await disk.mission('M-012'), 'periods') === `${today}..${today}`, 4000, `periods: ${today}..${today}`);
  const r = await checkData(dataDir);
  must(r.ok, 'check reports: ' + r.problems.join(' | '));
  await click('[data-back]');
  await waitFor(`document.getElementById('pageview').hidden`);
});

// ---------- people: absences on the board, the person page, the team list ----------
const cardText = (id) => ev(`document.querySelector('.card[data-id="${id}"]').textContent`);
async function toBoard() {
  if (!(await ev(`document.getElementById('pageview').hidden`))) { await click('[data-back]'); await waitFor(`document.getElementById('pageview').hidden`); }
}
async function personShot(name) {
  const prev = await ev(`document.documentElement.dataset.theme || ''`);
  for (const theme of ['light', 'dark']) {
    await ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
    await sleep(150);
    await shot(`${name}-${theme}`);
    if (KEEP_SHOTS) {
      const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(path.join(KEEP_SHOTS, `${name}-${theme}.png`), Buffer.from(r.data, 'base64'));
    }
  }
  await ev(prev ? `document.documentElement.dataset.theme = ${JSON.stringify(prev)}` : `delete document.documentElement.dataset.theme`);
}

check('30 cards show absence notes, the everyone-away warning and plans, and names are links', async () => {
  await toBoard();
  must(/Amir away, back Sun/.test(await cardText('M-002')), 'M-002: ' + await cardText('M-002'));
  must(/Yael away from Sun/.test(await cardText('M-011')), 'M-011: ' + await cardText('M-011'));
  const warn = await ev(`[...document.querySelectorAll('.card[data-id="M-014"] .meta.warn')].map((n) => n.textContent)`);
  must(warn.length === 1 && warn[0] === 'Everyone on it is away 1–3 Dec', 'M-014 warning: ' + warn.join('|'));
  must(/Planned for Noa/.test(await cardText('M-010')), 'M-010: ' + await cardText('M-010'));
  must(/Yossi \(reserve\)/.test(await cardText('M-005')), 'M-005: ' + await cardText('M-005'));
  const links = await ev(`[...document.querySelector('.card[data-id="M-002"] .meta').querySelectorAll('a[data-person]')].map((a) => a.dataset.person + '|' + a.getAttribute('href'))`);
  must(links.join() === 'Amir|#person=Amir,Noa|#person=Noa', 'name links: ' + links.join());
  await shot('cards-with-absences');
});

// The two timelines. They run here, before check 31, while M-014 still has a period with no names.
let viewBefore = 'status';
const tlLabels = (sel) => ev(`[...document.querySelectorAll('${sel}')].map((e) => e.dataset.person || e.dataset.open || e.textContent)`);
const todayInView = () => ev(`(() => { const sc = document.getElementById('tl-scroll'), t = document.querySelector('#tl-scroll svg .today'); if (!sc || !t) return false; const a = sc.getBoundingClientRect(), b = t.getBoundingClientRect(); return b.left >= a.left && b.right <= a.right; })()`);
async function showTimeline(kind) {
  await click(`.switch button[data-view="${kind}"]`);
  await waitFor(`document.querySelector('#tl-scroll svg.lanes g.b, #tl-scroll svg.lanes .today')`, 4000, 'the ' + kind + ' timeline');
}

check('38 team timeline: a row per person and one for the reserve, bars, absences, plans, today in view, zoom, click a bar and a name', async () => {
  await toBoard();
  viewBefore = (await ev(`localStorage.getItem('mission-board-view')`)) || 'status';
  await showTimeline('team');
  await waitFor(`document.getElementById('tl-scroll').scrollLeft > 0`, 4000, 'the timeline to open scrolled');
  const labels = await tlLabels('#tl-labels g.lab');
  must(labels.join() === 'me,Amir,Gil,Noa,Yael,reserve', 'rows: ' + labels.join());
  const dimmed = await tlLabels('#tl-labels g.lab.dim');
  must(dimmed.join() === 'Gil', 'dimmed rows (the leaver only): ' + dimmed.join());
  must((await ev(`document.querySelectorAll('#tl-scroll g.dim g.work').length`)) >= 4, 'the leaver row has too few work bars');
  must((await ev(`document.querySelectorAll('#tl-scroll g.dim g.away').length`)) >= 2, 'the leaver row has no absence and no left marker');
  const info = await ev(`({
    work: document.querySelectorAll('#tl-scroll g.work').length, away: document.querySelectorAll('#tl-scroll g.away').length,
    cover: document.querySelectorAll('#tl-scroll rect.cover').length, events: document.querySelectorAll('#tl-scroll g.event').length,
    plans: [...document.querySelectorAll('#tl-scroll g.plan')].map((g) => g.dataset.open),
    chips: [...document.querySelectorAll('#tl-labels g.chip')].map((g) => g.dataset.open),
    reserve: [...document.querySelectorAll('#tl-scroll g.work')].filter((g) => /·/.test(g.querySelector('text') ? g.querySelector('text').textContent : '')).length,
    tips: [...document.querySelectorAll('#tl-scroll g.work title')].filter((t) => /with /.test(t.textContent)).length,
    title: document.querySelector('.tlhead h2').textContent,
  })`);
  must(info.work >= 6, info.work + ' work bars');
  must(info.away >= 3 && info.cover >= 1, `${info.away} absences, ${info.cover} hatched over work bars`);
  must(info.events >= 2, info.events + ' events');
  must(info.plans.includes('M-010') && info.plans.includes('M-013') && info.plans.includes('M-007'), 'dated plans: ' + info.plans.join());
  must(info.chips.join() === 'M-010', 'undated plan chips: ' + info.chips.join());
  must(info.reserve >= 1, 'the reserve row has no bar labelled with mission and name');
  must(info.tips >= info.work, `${info.tips} of ${info.work} work bars have a hover text`);
  must(await todayInView(), 'today is not in view when the timeline opens');
  // zoom: one year shows more of the line in the same window
  const wide = await ev(`document.querySelector('#tl-scroll svg').getAttribute('width') * 1`);
  await click('[data-zoom="year"]');
  await waitFor(`document.querySelector('[data-zoom="year"]').getAttribute('aria-pressed') === 'true' && document.querySelector('#tl-scroll svg').getAttribute('width') * 1 < ${wide}`, 4000, 'the year zoom');
  must(await todayInView(), 'today is not in view in the year zoom');
  await personShot('team-timeline-year');
  await click('[data-zoom="quarter"]');
  await waitFor(`document.querySelector('#tl-scroll svg').getAttribute('width') * 1 === ${wide} && document.getElementById('tl-scroll').scrollLeft > 0`, 4000, 'the 3 month zoom');
  must(await todayInView(), 'today is not in view again after the zoom');
  await personShot('team-timeline');
  // clicking a bar opens its mission, clicking a name opens the person
  await click('#tl-scroll g.work[data-open="M-004"]');
  await waitFor(`!document.getElementById('pageview').hidden && document.title.startsWith('M-004')`, 4000, 'the M-004 page');
  await toBoard();
  await waitFor(`document.querySelector('#tl-labels g[data-person="Amir"]')`, 4000, 'the timeline after Back');
  await click('#tl-labels g[data-person="Amir"]');
  await waitFor(`document.getElementById('person-name') && document.getElementById('person-name').textContent === 'Amir'`, 4000, 'the Amir page');
  await toBoard();
});

check('39 mission timeline: a row per open mission then done ones, thickness, who?, idle gaps, blocked apart from idle, warnings above', async () => {
  await showTimeline('timeline');
  const order = (await disk.order());
  const labels = await tlLabels('#tl-labels g.lab');
  must(labels.slice(0, order.length).join() === order.join(), 'open rows are not in importance order: ' + labels.join());
  const done = labels.slice(order.length);
  must(done.join() === 'M-004,M-015,M-019,M-021,M-020,M-017,M-016,M-018', 'done rows, latest last day of work first (M-004 was done by check 5): ' + done.join());
  const info = await ev(`(() => {
    const q = (s) => [...document.querySelectorAll('#tl-scroll ' + s)];
    const rows = (s, id) => q(s + '[data-open="' + id + '"]');
    return {
      thick: rows('g.work', 'M-002').map((g) => g.querySelector('rect').getAttribute('height') * 1).sort((a, b) => a - b),
      unknown: rows('g.unknown', 'M-014').map((g) => g.querySelector('text') ? g.querySelector('text').textContent : ''),
      names: rows('g.work', 'M-002').map((g) => (g.querySelector('text') || {}).textContent || ''),
      blocked: ['M-003', 'M-008', 'M-012'].map((id) => id + ':' + rows('g.blocked', id).length + '/' + rows('g.idle', id).length),
      idle: rows('g.idle', 'M-007').map((g) => (g.querySelector('text') || {}).textContent || ''),
      blockedText: rows('g.blocked', 'M-003').map((g) => (g.querySelector('text') || {}).textContent || ''),
      blockedClass: rows('g.blocked', 'M-008').map((g) => g.getAttribute('class')),
      idleClass: rows('g.idle', 'M-007').map((g) => g.getAttribute('class')),
      plan: rows('g.plan', 'M-010').length,
      history: ['g.blocked:M-017', 'g.idle:M-017', 'g.unknown:M-018'].map((k) => k + '=' + rows(k.split(':')[0], k.split(':')[1]).length),
      warn: [...document.querySelectorAll('#tl-warn li')].map((l) => l.textContent),
      warnFirst: !!document.querySelector('#tl-warn') && document.querySelector('#tl-warn').compareDocumentPosition(document.querySelector('.tl')) & 4,
      title: document.querySelector('.tlhead h2').textContent,
    };
  })()`);
  must(info.title === 'Mission timeline', 'heading ' + info.title);
  must(info.thick.length === 2 && info.thick[1] > info.thick[0], 'M-002 bar thickness (1 person, then 2): ' + info.thick.join());
  must(info.names.some((n) => /Amir/.test(n) && /Noa/.test(n)), 'names on the M-002 bar: ' + info.names.join(' | '));
  must(info.unknown.length === 1 && info.unknown[0] === 'who?', 'M-014 unknown stretch: ' + info.unknown.join('|'));
  must(info.blocked.join() === 'M-003:1/0,M-008:1/0,M-012:1/0', 'blocked/idle elements per mission: ' + info.blocked.join());
  must(info.idle.length === 2 && info.idle.every((t) => /idle \d+d/.test(t)), 'M-007 idle gaps (between its two periods, and since the last): ' + info.idle.join('|'));
  must(!/idle/.test(info.blockedClass.join()) && !/blocked/.test(info.idleClass.join()), `classes: ${info.blockedClass} / ${info.idleClass}`);
  must(/blocked/.test(info.blockedText[0]), 'blocked text: ' + info.blockedText.join());
  must(info.plan === 1, 'M-010 planned starts: ' + info.plan);
  must(info.history.join() === 'g.blocked:M-017=2,g.idle:M-017=2,g.unknown:M-018=1', 'invented history (two blocked ranges and idle gaps on M-017, an unknown stretch on M-018): ' + info.history.join());
  must(info.warn.some((w) => /^M-014 · Everyone on it is away 1–3 Dec/.test(w)), 'warnings: ' + info.warn.join('|'));
  must(info.warnFirst, 'the warnings are not above the rows');
  must(await todayInView(), 'today is not in view when the timeline opens');
  await click('[data-zoom="year"]');
  await waitFor(`document.querySelector('[data-zoom="year"]').getAttribute('aria-pressed') === 'true'`, 4000, 'the year zoom');
  await personShot('mission-timeline-year');
  await click('[data-zoom="quarter"]');
  await waitFor(`document.querySelector('[data-zoom="quarter"]').getAttribute('aria-pressed') === 'true' && document.getElementById('tl-scroll').scrollLeft > 0`, 4000, 'the 3 month zoom');
  await personShot('mission-timeline');
  await click('#tl-labels g[data-open="M-007"]');
  await waitFor(`!document.getElementById('pageview').hidden && document.title.startsWith('M-007')`, 4000, 'the M-007 page');
  await toBoard();
});

check('40 mission page: its own cycle row over the mission life; the chosen layout and zoom survive a reload', async () => {
  try { await cycleAndReload(); }
  finally {
    // leave the board as the other checks expect it, even when this one failed
    await toBoard();
    if (await ev(`!!document.querySelector('[data-zoom="quarter"]')`)) await click('[data-zoom="quarter"]');
    await click(`.switch button[data-view="${viewBefore}"]`);
    await waitFor(`document.querySelectorAll('.card').length > 0 && !document.getElementById('tl-scroll')`, 4000, 'the cards again');
  }
});
async function cycleAndReload() {
  await click('#tl-labels g[data-open="M-003"]');
  await waitFor(`!document.getElementById('pageview').hidden && document.getElementById('cycle')`, 4000, 'the cycle row');
  const info = await ev(`({
    work: document.querySelectorAll('#cycle g.work').length, blocked: document.querySelectorAll('#cycle g.blocked').length, idle: document.querySelectorAll('#cycle g.idle').length,
    rows: document.querySelectorAll('#cycle svg.lanes').length, names: [...document.querySelectorAll('#cycle g.work text')].map((t) => t.textContent),
    first: document.querySelector('#cycle text.soft') ? document.querySelector('#cycle text.soft').textContent : '',
  })`);
  must(info.rows === 1 && info.work === 1 && info.blocked === 1 && info.idle === 0, 'M-003 cycle: ' + JSON.stringify(info));
  must(info.names.join() === 'me', 'names on the cycle bar: ' + info.names.join());
  await personShot('mission-cycle');
  await toBoard();
  await click('#tl-labels g[data-open="M-007"]');
  await waitFor(`!document.getElementById('pageview').hidden && document.getElementById('cycle')`, 4000, 'the M-007 cycle row');
  const idle = await ev(`[...document.querySelectorAll('#cycle g.idle')].map((g) => (g.querySelector('text') || {}).textContent || '')`);
  must(idle.length === 2 && idle.every((t) => /idle \d+d/.test(t)), 'M-007 cycle idle gaps: ' + idle.join('|'));
  await toBoard();
  await click('#tl-labels g[data-open="M-001"]');
  await waitFor(`!document.getElementById('pageview').hidden && document.title.startsWith('M-001')`, 4000, 'the M-001 page');
  must(await ev(`!!document.getElementById('cycle-none') && !document.getElementById('cycle')`), 'a mission with no history should say so instead of an empty drawing');
  await toBoard();
  // layout and zoom persist, like the other layouts
  await click('[data-zoom="year"]');
  await waitFor(`localStorage.getItem('mission-board-zoom') === 'year'`);
  await cdp.send('Page.reload');
  await waitFor(`document.querySelector('#tl-scroll svg.lanes') && document.querySelector('.tlhead h2')`, 8000, 'the timeline after a reload');
  const after = await ev(`({ view: localStorage.getItem('mission-board-view'), head: document.querySelector('.tlhead h2').textContent, year: document.querySelector('[data-zoom="year"]').getAttribute('aria-pressed'), pressed: document.querySelector('.switch button[aria-pressed="true"]').dataset.view })`);
  must(after.view === 'timeline' && after.head === 'Mission timeline' && after.year === 'true' && after.pressed === 'timeline', 'after reload: ' + JSON.stringify(after));
}

// ---------- fixing dates by dragging bars ----------
// The change log is not part of "restored": an undo adds its own entry to it.
const snapNoLog = async () => { const o = JSON.parse(await snapshot()); delete o['changes.jsonl']; return JSON.stringify(o); };
let dragRefusals = 0;
// The server watches the folder for renames, as the program and the command line write; a hand edit is written the same way here.
async function writeLikeTheProgram(file, text) { const tmp = file + '.tmp'; await fs.writeFile(tmp, text); await fs.rename(tmp, file); }
// Press a bar (picked by a test on its data-drag), move it `days` whole days, optionally onto a person's row, and release.
async function barDrag(scroller, test, grip, days, opts = {}) {
  const spot = await ev(`(() => {
    const sc = document.querySelector(${JSON.stringify(scroller)});
    const gs = [...sc.querySelectorAll('g.b[data-drag]')].filter((g) => { const m = JSON.parse(g.getAttribute('data-drag')); return (${test})(m); });
    if (gs.length !== 1) return { n: gs.length };
    // a long bar's middle may be far off: bring the end that is grabbed into view, with room to move
    gs[0].scrollIntoView({ block: 'center', inline: ${JSON.stringify(grip === 'start' ? 'start' : grip === 'end' ? 'end' : 'center')} });
    sc.scrollLeft += ${grip === 'start' ? -80 : grip === 'end' ? 80 : 0};
    const r = gs[0].querySelector('rect').getBoundingClientRect();
    return { n: 1, l: r.left, r: r.right, y: r.top + r.height / 2, px: parseFloat(gs[0].ownerSVGElement.getAttribute('data-px')) };
  })()`);
  must(spot.n === 1, `${spot.n} bars match ${test}`);
  const x0 = grip === 'start' ? spot.l + 2 : grip === 'end' ? spot.r - 2 : (spot.l + spot.r) / 2;
  let y1 = spot.y;
  if (opts.band) {
    const b = await need(`${scroller} .band[data-band="${opts.band}"]`);
    y1 = b.y + b.h / 2;
  }
  const x1 = x0 + days * spot.px;
  await mouse('mouseMoved', x0, spot.y, { button: 'none', buttons: 0 });
  await mouse('mousePressed', x0, spot.y);
  if (opts.afterPress) { try { await opts.afterPress(); } catch (e) { await mouse('mouseReleased', x0, spot.y); throw e; } }
  for (let i = 1; i <= 4; i++) await mouse('mouseMoved', x0 + (x1 - x0) * i / 4, spot.y + (y1 - spot.y) * i / 4, { button: 'left', buttons: 1 });
  if (opts.beforeRelease) await opts.beforeRelease();
  await mouse('mouseReleased', x1, y1);
}
const periodsOf = async (id) => headerValue(await disk.mission(id), 'periods');
const awayOf = async (folder) => (await disk.read(`people/${folder}/person.md`)).split('\n').filter((l) => /^away:/.test(l));
async function undoTo(before, what) {
  await click('#undo');
  await waitDisk(async () => (await snapNoLog()) === before, 4000, what + ' restored by undo');
}

check('41 team timeline: stretch a work bar, move an absence, move a bar to another person; each lands in the files and undo restores it', async () => {
  await toBoard();
  viewBefore = (await ev(`localStorage.getItem('mission-board-view')`)) || 'status';
  try {
    await showTimeline('team');
    await waitFor(`document.getElementById('tl-scroll').scrollLeft > 0`, 4000, 'the timeline to open scrolled');
    const clean = await snapNoLog();
    // stretch: the end of M-007's second period (Amir) two days later
    await barDrag('#tl-scroll', `(m) => m.c === 'period' && m.id === 'M-007' && m.i === 1`, 'end', 2);
    await waitDisk(async () => (await periodsOf('M-007')) === '2026-09-01..2026-09-19, 2026-10-20..2026-11-02 (Amir)', 4000, 'M-007 periods stretched');
    await waitFor(`[...document.querySelectorAll('#tl-scroll g.b[data-drag]')].some((g) => JSON.parse(g.getAttribute('data-drag')).to === '2026-11-02')`, 4000, 'the stretched bar on the page');
    await undoTo(clean, 'the stretch');
    // shorten from the start edge: first day of the same period two days later
    await barDrag('#tl-scroll', `(m) => m.c === 'period' && m.id === 'M-007' && m.i === 1`, 'start', 2);
    await waitDisk(async () => (await periodsOf('M-007')) === '2026-09-01..2026-09-19, 2026-10-22..2026-10-31 (Amir)', 4000, 'M-007 period shortened from the start');
    await undoTo(clean, 'the shortening');
    // move an absence: Noa's reserve duty two days later
    await barDrag('#tl-scroll', `(m) => m.c === 'away' && m.name === 'Noa'`, 'move', 2);
    await waitDisk(async () => (await awayOf('noa')).join() === 'away: 2026-12-03..2026-12-05 | reserve duty', 4000, "Noa's absence moved");
    await undoTo(clean, 'the absence move');
    // move a dated plan: Noa's M-010 a week later
    await barDrag('#tl-scroll', `(m) => m.c === 'next' && m.name === 'Noa'`, 'move', 7);
    await waitDisk(async () => (await disk.read('people/noa/person.md')).includes('next: M-010 | 2026-12-13'), 4000, "Noa's plan moved");
    await undoTo(clean, 'the plan move');
    // move a bar to another person's row, and two days later in the same drop
    await barDrag('#tl-scroll', `(m) => m.c === 'period' && m.id === 'M-007' && m.i === 1`, 'move', 2, { band: 'Yael' });
    await waitDisk(async () => (await periodsOf('M-007')) === '2026-09-01..2026-09-19, 2026-10-22..2026-11-02 (Yael)', 4000, 'M-007 period moved to Yael');
    await waitFor(`[...document.querySelectorAll('#tl-scroll g.b[data-drag]')].some((g) => { const m = JSON.parse(g.getAttribute('data-drag')); return m.id === 'M-007' && m.i === 1 && m.src === 'Yael'; })`, 4000, "the bar on Yael's row");
    await undoTo(clean, 'the move to another person');
    // a bar shared by two people: the one dragged leaves, the other stays
    await barDrag('#tl-scroll', `(m) => m.c === 'period' && m.id === 'M-002' && m.i === 1 && m.src === 'Amir'`, 'move', 0, { band: 'Yael' });
    await waitDisk(async () => (await periodsOf('M-002')) === '2026-10-12..2026-11-08 (Amir), 2026-11-09.. (Noa, Yael)', 4000, 'M-002 shared period: Amir out, Yael in');
    await undoTo(clean, 'the shared move');
    must((await checkData(dataDir)).ok, 'check reports problems after the drags');
  } finally {
    await click(`.switch button[data-view="${viewBefore}"]`);
    await waitFor(`document.querySelectorAll('.card').length > 0 && !document.getElementById('tl-scroll')`, 4000, 'the cards again');
  }
});

check('42 mission timeline and the person page: a blocked range and an absence move; a click still opens; a refused drop snaps back with the error', async () => {
  await toBoard();
  try {
    await showTimeline('timeline');
    await waitFor(`document.getElementById('tl-scroll').scrollLeft > 0`, 4000, 'the timeline to open scrolled');
    const clean = await snapNoLog();
    // blocked range of M-003 starts two days earlier
    await barDrag('#tl-scroll', `(m) => m.c === 'blocked' && m.id === 'M-003'`, 'start', -2);
    await waitDisk(async () => headerValue(await disk.mission('M-003'), 'blocked') === '2026-11-17..', 4000, 'M-003 blocked range starts earlier');
    await undoTo(clean, 'the blocked range');
    // a plain click on a bar still opens the mission
    await click('#tl-scroll g.work[data-open="M-004"]');
    await waitFor(`!document.getElementById('pageview').hidden && document.title.startsWith('M-004')`, 4000, 'the M-004 page after a click');
    must((await snapNoLog()) === clean, 'a click changed files');
    await toBoard();
    await waitFor(`document.querySelector('#tl-scroll svg.lanes')`, 4000, 'the timeline after Back');
    // a drop the server refuses: Yael left the team on 1 Oct, so she cannot be named on a period that runs past it
    await click('.switch button[data-view="team"]');
    await waitFor(`document.querySelector('#tl-scroll .band[data-band="Yael"]')`, 4000, 'the team timeline');
    must((await ev(`fetch('/api/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes: [{ type: 'person-set', name: 'Yael', field: 'left', value: '2026-10-01' }] }) }).then((r) => r.status)`)) === 200, 'could not set the left date');
    await waitFor(`document.querySelector('#tl-labels g.dim[data-person="Yael"]')`, 4000, 'Yael dimmed');
    const kept = await snapNoLog();
    dragRefusals++;
    await barDrag('#tl-scroll', `(m) => m.c === 'period' && m.id === 'M-007' && m.i === 1`, 'move', 0, { band: 'Yael' });
    await waitFor(`!document.getElementById('errbar').hidden && /left the team/.test(document.getElementById('errtext').textContent)`, 4000, 'the refusal on the page');
    must((await snapNoLog()) === kept, 'a refused drop changed the files');
    await waitFor(`!document.querySelector('#tl-scroll g[transform]')`, 4000, 'the bar to snap back');
    await ev(`document.getElementById('errclose').click()`);
    await toBoard();
    await undoTo(clean, 'the left date');
    await click('.switch button[data-view="timeline"]');
    await waitFor(`document.querySelector('#tl-scroll svg.lanes')`, 4000, 'the mission timeline');
    // the person page: Amir's holiday starts three days earlier
    await click('.switch button[data-view="team"]');
    await waitFor(`document.querySelector('#tl-labels g[data-person="Amir"]')`, 4000, 'the team timeline');
    await click('#tl-labels g[data-person="Amir"]');
    await waitFor(`document.getElementById('person-name') && document.getElementById('person-name').textContent === 'Amir' && document.querySelector('#lanes g.b[data-drag]')`, 4000, 'the Amir page');
    await barDrag('#lanes', `(m) => m.c === 'away' && m.i === 1`, 'start', -3);
    await waitDisk(async () => (await awayOf('amir')).join() === 'away: 2026-11-26..2026-11-27 | sick,away: 2026-12-17..2027-01-03 | vacation', 4000, "Amir's holiday starts earlier");
    await toBoard();
    await undoTo(clean, 'the person page drag');
  } finally {
    await toBoard();
    await click(`.switch button[data-view="${viewBefore}"]`);
    await waitFor(`document.querySelectorAll('.card').length > 0 && !document.getElementById('tl-scroll')`, 4000, 'the cards again');
  }
});

check('43 an absence with no return date drags by its start without crossing anything; a drop on data that changed meanwhile is not applied', async () => {
  await toBoard();
  try {
   
    await showTimeline('team');
    await waitFor(`document.getElementById('tl-scroll').scrollLeft > 0`, 4000, 'the timeline to open scrolled');
    const clean = await snapNoLog();
    const apply = (change) => ev(`fetch('/api/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes: [${JSON.stringify(change)}] }) }).then((r) => r.status)`);
    must((await apply({ type: 'person-entry', name: 'Yael', kind: 'away', add: { from: '2026-12-28', reason: 'sick' } })) === 200, 'could not add the open absence');
    await waitFor(`[...document.querySelectorAll('#tl-scroll g.b[data-drag]')].some((g) => { const m = JSON.parse(g.getAttribute('data-drag')); return m.c === 'away' && m.name === 'Yael' && m.i === 1; })`, 4000, 'the open absence on the page');
    await barDrag('#tl-scroll', `(m) => m.c === 'away' && m.name === 'Yael' && m.i === 1`, 'start', -2);
    await waitDisk(async () => (await awayOf('yael')).join() === 'away: 2026-11-29..2026-12-03 | vacation,away: 2026-12-26.. | sick', 4000, 'the open absence starting earlier');
    await barDrag('#tl-scroll', `(m) => m.c === 'away' && m.name === 'Yael' && m.i === 1`, 'start', 5);
    await waitDisk(async () => (await awayOf('yael')).join() === 'away: 2026-11-29..2026-12-03 | vacation,away: 2026-12-31.. | sick', 4000, 'the open absence starting later');
    await click('#undo'); await click('#undo');
    await click('#undo');
    await waitDisk(async () => (await snapNoLog()) === clean, 4000, 'the open absence undone');
    // the page has answered the last undo (its reply clears the error bar), so nothing late can hide the message below
    await waitFor(`![...document.querySelectorAll('#tl-scroll g.b[data-drag]')].some((g) => { const m = JSON.parse(g.getAttribute('data-drag')); return m.c === 'away' && m.name === 'Yael' && m.i === 1; })`, 4000, 'the page to show the undo');
    await ev(`document.getElementById('errclose').click()`);
    // stale: while a bar is held, a period is put in front of it, so its number would name another period
    const file = path.join(dataDir, 'missions', 'M-007', 'mission.md');
    const original = await fs.readFile(file, 'utf8');
    const line = 'periods: 2026-09-01..2026-09-19, 2026-10-20..2026-10-31 (Amir)';
    const edited = original.replace(line, 'periods: 2026-08-01..2026-08-05 (Amir), 2026-09-01..2026-09-19, 2026-10-20..2026-10-31 (Amir)');
    const hasThree = `fetch('/api/state').then((r) => r.json()).then((s) => s.missions.find((m) => m.id === 'M-007').periods.length === 3)`;
    const loggedBefore = (await disk.read('changes.jsonl')).length;
    try {
      await barDrag('#tl-scroll', `(m) => m.c === 'period' && m.id === 'M-007' && m.i === 1`, 'move', 3, {
        beforeRelease: async () => { await writeLikeTheProgram(file, edited); await waitFor(hasThree, 4000, 'the server to see the edited file'); },
      });
      await waitFor(`!document.getElementById('errbar').hidden && /data changed, try again/.test(document.getElementById('errtext').textContent)`, 4000, 'the stale message');
      must((await fs.readFile(file, 'utf8')) === edited, 'a drop on changed data rewrote the file');
      must((await disk.read('changes.jsonl')).length === loggedBefore, 'a drop on changed data was logged');
      await waitFor(`!document.querySelector('#tl-scroll g[transform]')`, 4000, 'the bar to snap back');
    } finally {
      await writeLikeTheProgram(file, original);
      await waitFor(`fetch('/api/state').then((r) => r.json()).then((s) => s.missions.find((m) => m.id === 'M-007').periods.length === 2)`, 4000, 'the server to see the restored file');
      await ev(`document.getElementById('errclose').click()`);
      // the page itself must show the restored periods before anything else drags on them
      await waitFor(`[...document.querySelectorAll('#tl-scroll g.b[data-drag]')].some((g) => { const m = JSON.parse(g.getAttribute('data-drag')); return m.c === 'period' && m.id === 'M-007' && m.i === 1 && m.to === '2026-10-31'; })`, 4000, 'the page to show the restored periods');
    }
  } finally {
    await click(`.switch button[data-view="${viewBefore}"]`);
    await waitFor(`document.querySelectorAll('.card').length > 0 && !document.getElementById('tl-scroll')`, 4000, 'the cards again');
  }
});

check('44 a work bar dragged on the mission timeline and on the person page changes the file and undo restores it', async () => {
  await toBoard();
  try {
    await showTimeline('timeline');
    await waitFor(`document.getElementById('tl-scroll').scrollLeft > 0`, 4000, 'the timeline to open scrolled');
    const clean = await snapNoLog();
    await barDrag('#tl-scroll', `(m) => m.c === 'period' && m.id === 'M-007' && m.i === 1`, 'end', 2);
    await waitDisk(async () => (await periodsOf('M-007')) === '2026-09-01..2026-09-19, 2026-10-20..2026-11-02 (Amir)', 4000, 'M-007 stretched on the mission timeline');
    await undoTo(clean, 'the mission timeline drag');
    await waitFor(`[...document.querySelectorAll('#tl-scroll g.b[data-drag]')].some((g) => { const m = JSON.parse(g.getAttribute('data-drag')); return m.id === 'M-007' && m.i === 1 && m.to === '2026-10-31'; })`, 4000, 'the page to show the undo');
    await click('.switch button[data-view="team"]');
    await waitFor(`document.querySelector('#tl-labels g[data-person="Amir"]')`, 4000, 'the team timeline');
    await click('#tl-labels g[data-person="Amir"]');
    await waitFor(`document.getElementById('person-name') && document.getElementById('person-name').textContent === 'Amir' && document.querySelector('#lanes g.b[data-drag]')`, 4000, 'the Amir page');
    await barDrag('#lanes', `(m) => m.c === 'period' && m.id === 'M-007' && m.i === 1`, 'end', 4);
    await waitDisk(async () => (await periodsOf('M-007')) === '2026-09-01..2026-09-19, 2026-10-20..2026-11-04 (Amir)', 4000, 'M-007 stretched on the person page');
    await toBoard();
    await undoTo(clean, 'the person page drag');
  } finally {
    await toBoard();
    await click(`.switch button[data-view="${viewBefore}"]`);
    await waitFor(`document.querySelectorAll('.card').length > 0 && !document.getElementById('tl-scroll')`, 4000, 'the cards again');
  }
});

check('47 a refresh from outside that arrives between pressing a bar and its first move does not redraw the timeline; it waits for the release', async () => {
  await toBoard();
  try {
    await showTimeline('team');
    await waitFor(`document.getElementById('tl-scroll').scrollLeft > 0`, 4000, 'the timeline to open scrolled');
    const clean = await snapNoLog();
    const title = (await ev(`fetch('/api/state').then((r) => r.json()).then((s) => s.missions.find((m) => m.id === 'M-004').title)`));
    const setTitle = (t) => ev(`fetch('/api/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes: [{ type: 'set', id: 'M-004', field: 'title', value: ${JSON.stringify(t)} }] }) }).then((r) => r.status)`);
    try {
      await barDrag('#tl-scroll', `(m) => m.c === 'period' && m.id === 'M-007' && m.i === 1`, 'end', 2, {
        afterPress: async () => {
          await ev(`window.__svg47 = document.querySelector('#tl-scroll svg.lanes'); window.__g47 = document.querySelector('#tl-scroll g.b[data-drag]');`);
          must((await setTitle('Moved by hand')) === 200, 'could not change the other mission');
          await waitDisk(async () => (await disk.mission('M-004')).includes('Moved by hand'), 4000, 'the outside change on disk');
          await new Promise((r) => setTimeout(r, 1800)); // longer than the server's 1 s poll: the event has reached the page by now
          must((await ev(`document.querySelector('#tl-scroll svg.lanes') === window.__svg47 && document.contains(window.__g47)`)), 'the timeline was redrawn while a bar was held');
        },
      });
      await waitDisk(async () => (await periodsOf('M-007')) === '2026-09-01..2026-09-19, 2026-10-20..2026-11-02 (Amir)', 4000, 'M-007 stretched after the refresh arrived mid-press');
    } finally {
      must((await setTitle(title)) === 200, 'could not put the title back');
    }
    await click('#undo'); await click('#undo');
    await undoTo(clean, 'the title, the stretch and the title again');
  } finally {
    await click(`.switch button[data-view="${viewBefore}"]`);
    await waitFor(`document.querySelectorAll('.card').length > 0 && !document.getElementById('tl-scroll')`, 4000, 'the cards again');
  }
});

check('31 mission page: period names, and a "who?" period filled in inline lands in mission.md', async () => {
  await click('.card[data-id="M-014"]');
  await waitFor(`!document.getElementById('pageview').hidden && document.querySelector('[data-pwho]')`);
  const heads = await ev(`[...document.querySelectorAll('#heads li')].map((l) => l.textContent + (l.classList.contains('warn') ? ' [warn]' : ''))`);
  must(heads.includes('Everyone on it is away 1–3 Dec [warn]'), 'heads: ' + heads.join('|'));
  must(headerValue(await disk.mission('M-014'), 'periods') === '2026-11-02..', 'M-014 periods: ' + headerValue(await disk.mission('M-014'), 'periods'));
  await typeInto('[data-pwho="0"]', 'Noa, Yael');
  await enter();
  await waitDisk(async () => /\(Noa, Yael\)/.test(headerValue(await disk.mission('M-014'), 'periods')), 4000, 'names in the periods line');
  await waitFor(`!document.querySelector('[data-pwho]') && [...document.querySelectorAll('.pwho a[data-person]')].map((a) => a.dataset.person).join() === 'Noa,Yael'`, 4000, 'the names shown as links');
  await shot('who-filled-in');
});

check('32 person page opens from a card name: lanes, recent and full history with a done mission', async () => {
  await toBoard();
  await click('.card[data-id="M-002"] a[data-person="Amir"]');
  await waitFor(`!document.getElementById('pageview').hidden && document.getElementById('person-name')`);
  const info = await ev(`({
    name: document.getElementById('person-name').textContent, hash: location.hash, title: document.title,
    labels: [...document.querySelectorAll('svg.lanes text.lanelabel')].map((t) => t.textContent),
    bars: document.querySelectorAll('svg.lanes g.work').length, away: document.querySelectorAll('svg.lanes g.away').length,
    recent: [...document.querySelectorAll('.hist > li')].map((l) => l.dataset.hist),
    full: [...document.querySelectorAll('#fulllist li')].map((l) => l.textContent),
    state: document.querySelector('.pagehead .state').textContent,
  })`);
  must(info.name === 'Amir' && info.hash === '#person=Amir', `name ${info.name} hash ${info.hash}`);
  must(info.labels.join() === 'Missions,Absences,Plans', 'lane labels: ' + info.labels.join());
  must(info.bars >= 4 && info.away >= 2, `${info.bars} work bars, ${info.away} absences drawn`);
  must(info.recent.includes('M-007') && info.recent.includes('M-015'), 'recent history: ' + info.recent.join());
  must(info.full.some((t) => t.startsWith('M-015 · Archive')), 'M-015 (done) is not in the full history: ' + info.full.join(' | '));
  must(info.state === 'away, back Sun', 'today state: ' + info.state);
  await personShot('person-page');
});

check('33 person page: an absence added there is written to person.md, then removed', async () => {
  await setValue('form[data-form="away"] [name="from"]', '2027-02-08');
  await setValue('form[data-form="away"] [name="to"]', '2027-02-09');
  const ph = await ev(`document.querySelector('form[data-form="away"] [name="reason"]').placeholder`);
  must(ph === 'vacation, sick, reserve duty, course', 'placeholder: ' + ph);
  await typeInto('form[data-form="away"] [name="reason"]', 'course');
  await click('form[data-form="away"] button[type="submit"]');
  await waitDisk(async () => (await disk.read('people/amir/person.md')).includes('away: 2027-02-08..2027-02-09 | course'), 4000, 'the away line in person.md');
  await waitFor(`[...document.querySelectorAll('.side .entry')].some((e) => e.textContent.includes('course'))`, 4000, 'the absence in the list');
  await click('[data-rm-entry="away"][data-arg="2"]');
  await waitDisk(async () => !(await disk.read('people/amir/person.md')).includes('2027-02-08'), 4000, 'the absence removed');
});

check('34 profile: the left date and the notes guard work on the person page', async () => {
  await setValue('[data-pf="left"]', '2027-06-01');
  await waitDisk(async () => /^left: 2027-06-01$/m.test(await disk.read('people/amir/person.md')), 4000, 'left: in person.md');
  await setValue('[data-pf="left"]', '');
  await waitDisk(async () => /^left:\s*$/m.test(await disk.read('people/amir/person.md')) || !/^left: 2027/m.test(await disk.read('people/amir/person.md')), 4000, 'left cleared');
  await click('[data-edit-notes]');
  await waitFor(`document.getElementById('notes-edit')`);
  await cdp.send('Input.insertText', { text: 'Likes early meetings.\n' });
  const agent = () => new Promise((resolve, reject) => execFile(process.execPath, [path.join(ROOT, 'app', 'missions.mjs'), '--data', dataDir, 'apply', 'Amir note: Agent says hello', '--by', 'glm'], (e, so, se) => (e ? reject(new Error(se || e.message)) : resolve())));
  await agent();
  await waitFor(`(() => { const n = document.getElementById('notes-notice'); return n && !n.hidden; })()`, 4000, 'the notice above the person notes');
  conflictRefusals++;
  await click('[data-edit-notes]');
  await waitFor(`document.getElementById('notes-conflict')`, 4000, 'the choice between the two texts');
  const text = await ev(`document.getElementById('notes-mine').value`);
  must(text.includes('Likes early meetings.'), 'typed text lost: ' + text);
  await click('[data-put-below]');
  await waitFor(`document.getElementById('notes-edit')`);
  await click('[data-edit-notes]');
  await waitDisk(async () => { const t = await disk.read('people/amir/person.md'); return t.includes('Likes early meetings.') && t.includes('Agent says hello'); }, 4000, 'both texts in person.md');
  await waitFor(`!document.getElementById('notes-edit') && document.querySelector('.notes').textContent.includes('Agent says hello')`);
});

check('35 the Team list shows everyone, opens a person page, and adds a person', async () => {
  await toBoard();
  await click('#teambtn');
  await waitFor(`!document.getElementById('teampanel').hidden && document.querySelectorAll('#teamlist .teamrow').length === 6`);
  const rows = await ev(`[...document.querySelectorAll('#teamlist .teamrow')].map((r) => r.querySelector('.nm').textContent + ': ' + r.querySelector('.st').textContent)`);
  must(rows[0].startsWith('me: here') && rows.some((r) => r === 'Amir: away, back Sun') && rows[rows.length - 1] === 'reserve: outside people', 'rows: ' + rows.join(' | '));
  await shot('team-list');
  await typeInto('#team-new', 'Dara');
  await click('#team-add');
  await waitDisk(async () => (await disk.list('people')).includes('dara'), 4000, 'the new person folder');
  await waitFor(`document.querySelectorAll('#teamlist .teamrow').length === 7`);
  await click('#teamlist a[data-person="Dara"]');
  await waitFor(`!document.getElementById('pageview').hidden && document.getElementById('person-name') && document.getElementById('person-name').textContent === 'Dara'`);
  await waitFor(`document.querySelector('.hist .none, .sheet .none')`);
  await click('[data-back]');
  await waitFor(`document.getElementById('pageview').hidden`);
  await ev(`document.getElementById('teampanel').hidden = true`);
});

check('36 #person=<name> opens the page, even with other letter case; the reserve page lists outsiders', async () => {
  await ev(`location.hash = '#person=yael'`);
  await waitFor(`document.getElementById('person-name') && document.getElementById('person-name').textContent === 'Yael'`, 8000, 'the Yael page');
  await ev(`window.__old = true`);
  await cdp.send('Page.reload');
  await waitFor(`!window.__old && document.getElementById('person-name') && document.getElementById('person-name').textContent === 'Yael'`, 8000, 'the Yael page after a reload');
  await ev(`location.hash = '#person=reserve'`);
  await waitFor(`document.getElementById('person-name') && document.getElementById('person-name').textContent === 'Outside people'`, 8000, 'the reserve page');
  const info = await ev(`({ side: document.querySelector('.side').textContent, labels: [...document.querySelectorAll('svg.lanes text.lanelabel')].map((t) => t.textContent), recent: [...document.querySelectorAll('.hist > li')].map((l) => l.dataset.hist) })`);
  must(info.side.includes('Yossi') && info.side.includes('M-005'), 'outsiders: ' + info.side);
  must(info.labels.join() === 'Missions', 'reserve lanes: ' + info.labels.join());
  must(info.recent.includes('M-005'), 'reserve history: ' + info.recent.join());
  await shot('reserve-page');
  await ev(`location.hash = ''`);
  await waitFor(`document.getElementById('pageview').hidden && document.querySelectorAll('.card').length > 0`, 8000, 'the board again');
});

check('37 /lib serves only history.mjs and format.mjs', async () => {
  const codes = [];
  for (const u of ['/lib/history.mjs', '/lib/format.mjs', '/lib/store.mjs', '/lib/', '/lib/..%2Fserver.mjs', '/lib/history.mjs/x']) codes.push((await fetch(base.replace(/\/$/, '') + u, { headers: { Cookie: nodeCookie }, redirect: 'manual' })).status);
  must(codes.join() === '200,200,404,404,400,404', 'status codes: ' + codes.join());
});

check('17 no page exceptions or console errors', async () => {
  must(problems.length === 0, problems.join(' || '));
  must(refusals === 1 + conflictRefusals + dragRefusals, `${refusals} refused requests were logged by Chrome, expected the one from check 6, ${conflictRefusals} notes conflicts and ${dragRefusals} refused drops`);
  must(mailRefusals === 1, `${mailRefusals} refused mail uploads were logged by Chrome, expected exactly the one from check 21`);
});

// ---------- the lock (these run last: they leave the page and come back) ----------
check('45 login page: a wrong password is refused, the right one opens the board, Lock goes back to the login page', async () => {
  await click('#lock');
  await waitFor(`location.pathname === '/login' && !!document.getElementById('loginform')`, 8000, 'the login page after Lock');
  must(await ev(`getComputedStyle(document.body).backgroundColor !== 'rgba(0, 0, 0, 0)'`), 'the login page has no background');
  must((await ev(`fetch('/api/state').then((r) => r.status)`)) === 401, 'the API still answered after Lock');
  await shot('login');
  await typeInto('#password', 'not the password');
  await key('Enter', 'Enter', 13);
  await waitFor(`/not right/.test(document.getElementById('loginmsg').textContent)`, 8000, 'the wrong-password sentence');
  must(await ev(`location.pathname === '/login'`), 'a wrong password left the login page');
  await cdp.send('Page.navigate', { url: base });
  await logIn();
  must(await ev(`location.pathname === '/' && !!document.getElementById('lock')`), 'the board did not open after login');
});

check('46 a 401 in the middle of a session (a restarted server) sends the board to the login page', async () => {
  await cdp.send('Network.enable');
  await cdp.send('Network.deleteCookies', { name: 'board_session', url: base });
  await typeInto('#cmdtext', 'M-010 to top');
  await click('#cmdgo');
  await waitFor(`location.pathname === '/login' && !!document.getElementById('loginform')`, 8000, 'the login page after a 401');
  must(lockedAnswers >= 2, `${lockedAnswers} locked answers were logged`);
  await cdp.send('Page.navigate', { url: base });
  await logIn();
});

// ---------- run ----------
async function main() {
  let server, chrome, userDir, exitCode = 0;
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mission-ui-'));
  shotDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mission-ui-shots-'));
  try {
    dataDir = path.join(tmpRoot, 'data');
    await fs.cp(path.join(ROOT, 'sample-data'), dataDir, { recursive: true });
    await writePasswordFile(dataDir, PASSWORD);
    dropDir = path.join(tmpRoot, 'drops');
    await fs.mkdir(dropDir);
    const laptop = buildMsg({ subject: 'Laptop order for Noa', senderName: 'Dana Example', senderSmtp: 'dana@example.org', body: 'Please order the laptop.', submitTime: new Date(Date.UTC(2026, 10, 20, 12)) });
    await fs.writeFile(path.join(dropDir, 'Laptop order.msg'), laptop);
    await fs.writeFile(path.join(dropDir, 'Broken.msg'), laptop.subarray(0, 700));
    await fs.writeFile(path.join(dropDir, 'Budget.pdf'), '%PDF-1.4 not a mail');
    await fs.copyFile(path.join(HERE, 'fixtures', 'plain-ascii.eml'), path.join(dropDir, 'Printer queue.eml'));
    server = await startServer({ dataDir, port: 0, opener: async (p) => { opened.push(p); } });
    base = server.url;
    userDir = path.join(tmpRoot, 'chrome');
    chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${userDir}`, '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--window-size=1400,1000', 'about:blank'], { stdio: 'ignore' });
    let chromeFailed = null;
    chrome.on('error', (e) => { chromeFailed = e; });
    let port = null;
    for (let i = 0; i < 150 && !port; i++) {
      if (chromeFailed) throw chromeFailed;
      try { port = (await fs.readFile(path.join(userDir, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim(); } catch { await sleep(100); }
    }
    if (!port) throw new Error('Chrome did not report a DevTools port.');
    let target;
    for (let i = 0; i < 50 && !target; i++) {
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch { /* not yet */ }
      if (!target) await sleep(100);
    }
    if (!target) throw new Error('Chrome has no page to drive.');
    cdp = await Cdp.open(target.webSocketDebuggerUrl);
    cdp.on((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') problems.push('exception: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') problems.push('console.error: ' + msg.params.args.map((a) => a.value ?? a.description).join(' '));
      // Chrome logs every HTTP 400 as a console error. Check 6 provokes exactly one refused change on purpose.
      const refusal = msg.method === 'Log.entryAdded' && /status of 400/.test(msg.params.entry.text) && /\/api\/apply$/.test(msg.params.entry.url || '');
      // A locked board answers 401 on purpose (checks 45 and 46); Chrome logs those too.
      if (msg.method === 'Log.entryAdded' && /status of 401/.test(msg.params.entry.text)) lockedAnswers++;
      else if (refusal) refusals++;
      else if (msg.method === 'Log.entryAdded' && /status of 400/.test(msg.params.entry.text) && /\/api\/missions\/M-\d+\/mails\?/.test(msg.params.entry.url || '')) mailRefusals++;
      else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') problems.push('log: ' + msg.params.entry.text + ' ' + (msg.params.entry.url || ''));
    });
    for (const d of ['Page', 'Runtime', 'Log']) await cdp.send(d + '.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1300, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: base });
    await logIn();
    nodeCookie = (await (await fetch(base + 'api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) })).headers.get('set-cookie')).split(';')[0];

    for (const c of checks) {
      try { await c.fn(); results.push({ name: c.name, ok: true }); console.log('PASS ' + c.name); }
      catch (e) {
        results.push({ name: c.name, ok: false });
        console.log('FAIL ' + c.name + ': ' + (e && e.message ? e.message : e));
        try { await shot('FAILED-' + c.name.split(' ')[0]); } catch { /* page gone */ }
      }
    }
    if (results.some((r) => !r.ok)) exitCode = 1;
    console.log(`\n${results.filter((r) => r.ok).length} of ${results.length} checks passed; ${dragMode.real} drags used real pointer input (Input.dispatchMouseEvent + Input.dispatchDragEvent); ${dragMode.files} file drops used Input.dispatchDragEvent with file paths.`);
  } catch (e) {
    console.log('FAIL setup: ' + (e && e.stack ? e.stack : e));
    exitCode = 1;
  } finally {
    try { if (cdp) cdp.ws.close(); } catch { /* ignore */ }
    if (chrome) { chrome.kill('SIGKILL'); await sleep(200); }
    try { if (server) await server.close(); } catch { /* ignore */ }
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    console.log('Screenshots: ' + shotDir);
  }
  process.exit(exitCode);
}
if (!process.env.NODE_TEST_CONTEXT) main(); // the test runner (Node 18/20 scan the test folder) must not start Chrome
