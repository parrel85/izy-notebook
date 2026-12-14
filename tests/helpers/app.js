'use strict';
// Aiuti per i test e2e: apre Quaderno (file://) in un contesto Playwright nuovo,
// con il cloud preimpostato in localStorage['quaderno.cloud'] = {url, key, session}.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createSupa } = require('../../app/supa');

const APP = pathToFileURL(path.join(__dirname, '..', '..', 'app', 'index.html')).href;

// Archivio "cartella" in memoria, con la stessa interfaccia di elBackend.
// Iniettato nella pagina: window.__makeMemBackend(label).
function memInit() {
  window.__makeMemBackend = label => {
    const md = new Map(), bins = new Map(), dirs = new Set(), trash = [];
    let clock = Date.now();
    const tick = () => (clock += 10);
    const IMG = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
    const dirOf = n => (n.includes('/') ? n.split('/')[0] : '');
    const touchDir = n => { const d = dirOf(n); if (d && d.toLowerCase() !== 'allegati') dirs.add(d); };
    const free = r => {
      if (!bins.has(r)) return r;
      const m = /^(.*?)(\.[^.]+)$/.exec(r);
      for (let i = 2; ; i++) { const q = m[1] + '-' + i + m[2]; if (!bins.has(q)) return q; }
    };
    const urls = new Map();
    const be = {
      kind: 'mem', label, folder: label, md, bins, trash,
      async loadAll() { return { files: [...md].map(([name, f]) => ({ name, text: f.text, mtime: f.mtime })), dirs: [...dirs] }; },
      async list() { return { files: [...md].map(([name, f]) => ({ name, mtime: f.mtime })), dirs: [...dirs] }; },
      async read(n) { const f = md.get(n); if (!f) throw new Error('file mancante: ' + n); return { text: f.text, mtime: f.mtime }; },
      async write(n, text, expect) {
        const f = md.get(n);
        if (expect != null && f && Math.abs(f.mtime - expect) > 1) return { conflict: true, mtime: f.mtime };
        touchDir(n); const mtime = tick(); md.set(n, { text, mtime }); return { ok: true, mtime };
      },
      async rename(a, b) {
        if (a.toLowerCase() === b.toLowerCase() && a === b) return { ok: true, same: true };
        if (!md.has(a)) return { ok: true };
        if (md.has(b)) return { error: 'esiste già il file ' + b };
        const f = md.get(a); md.delete(a); touchDir(b); const mtime = tick(); md.set(b, { text: f.text, mtime }); return { ok: true, mtime };
      },
      async trash(n) { if (md.has(n)) { trash.push([n, md.get(n).text]); md.delete(n); } return { ok: true }; },
      async mkdir(d) { dirs.add(d); return { ok: true }; },
      async renameDir(a, b) {
        for (const [n, f] of [...md]) if (dirOf(n) === a) { md.delete(n); md.set(b + n.slice(a.length), f); }
        for (const [n, x] of [...bins]) if (dirOf(n) === a) { bins.delete(n); bins.set(b + n.slice(a.length), x); }
        dirs.delete(a); dirs.add(b); return { ok: true };
      },
      async dirEmpty(d) { return { ok: true, empty: ![...md.keys(), ...bins.keys()].some(n => dirOf(n) === d) }; },
      async trashDir(d) {
        for (const [n, f] of [...md]) if (dirOf(n) === d) { trash.push([n, f.text]); md.delete(n); }
        dirs.delete(d); return { ok: true };
      },
      async writeBin(r, blob) { const name = free(r); bins.set(name, blob); touchDir(name); return { ok: true, name }; },
      async copyBin(a, b) { if (bins.has(a) && !bins.has(b)) bins.set(b, bins.get(a)); return { ok: true }; },
      async hasBin(r) { return bins.has(r); },
      async readBin(r) { if (!bins.has(r)) throw new Error('immagine mancante: ' + r); return bins.get(r); },
      async renameBin(a, b) {
        if (!bins.has(a)) return { ok: true };
        if (bins.has(b)) return { error: 'esiste già il file ' + b };
        bins.set(b, bins.get(a)); bins.delete(a); urls.delete(a); return { ok: true };
      },
      async url(r) {
        if (!IMG.test(r) || !bins.has(r)) return '';
        if (!urls.has(r)) urls.set(r, URL.createObjectURL(bins.get(r)));
        return urls.get(r);
      },
      open() {},
    };
    return be;
  };
}

async function login(fake, i) {
  const u = (fake.users || [])[i || 0];
  let session = null;
  const api = createSupa({ url: fake.url, key: fake.key, onSession: s => { session = s; } });
  await api.signIn(u.email, u.password);
  return session;
}

// fake: {url, key, users:[{email,password}]} (il chiamante aggiunge users all'oggetto di start()).
async function openDevice(browser, fake, opts) {
  opts = Object.assign({ loggedIn: true, folder: false }, opts || {});
  const context = await browser.newContext(opts.timezoneId ? { timezoneId: opts.timezoneId } : {});
  const page = await context.newPage();
  page.errors = [];
  page.requests = [];
  page.on('pageerror', e => page.errors.push(String(e && e.stack || e)));
  page.on('request', r => page.requests.push(r.url()));
  await page.addInitScript(memInit);
  const cfg = opts.loggedIn ? { url: fake.url, key: fake.key, session: await login(fake, opts.user) } : null;
  // Con la cartella in memoria il cloud si collega dopo averla aperta (come chi accede dopo).
  if (cfg && !opts.folder) {
    await page.addInitScript(c => { if (!localStorage.getItem('quaderno.cloud')) localStorage.setItem('quaderno.cloud', c); }, JSON.stringify(cfg));
  }
  await page.goto(APP);
  await page.evaluate(() => window.__quaderno.ready);
  if (opts.folder === 'mem') {
    await page.evaluate(() => window.__quaderno.useFolder(window.__mem = window.__makeMemBackend('mem')));
    if (cfg) {
      await page.evaluate(c => { localStorage.setItem('quaderno.cloud', c); return window.__quaderno.cloudStart(); }, JSON.stringify(cfg));
    }
  }
  page.device = { context, cfg };
  return page;
}

// Un giro di sincronizzazione completo (aspetta quello in corso, ripete se l'app era occupata).
async function syncNow(page) {
  return page.evaluate(async () => {
    const q = window.__quaderno;
    let r = null;
    for (let i = 0; i < 40; i++) {
      if (q.cloud.running) await q.cloud.running.catch(() => {});
      r = await q.cloudRun({ force: true });
      if (!r || r.skipped !== 'busy') break;
      await new Promise(res => setTimeout(res, 100));
    }
    return r;
  });
}

const titles = page => page.evaluate(() => window.__quaderno.db().notes.map(n => n.title));
const editorText = page => page.evaluate(() => document.querySelector('#editor').innerText);
const openByTitle = (page, t) => page.evaluate(t => {
  const q = window.__quaderno; const n = q.db().notes.find(x => x.title === t);
  if (!n) throw new Error('nota non trovata: ' + t);
  q.openNote(n.id);
}, t);

// Nuova nota scritta con la tastiera: titolo sulla prima riga, poi il testo.
async function typeNote(page, title, text) {
  await page.keyboard.press('Control+KeyN');
  await page.keyboard.type(title);
  await page.keyboard.press('Enter');
  await page.keyboard.type(text);
}

// Scrive in fondo all'ultima riga della nota aperta.
async function typeAtEnd(page, text) {
  await page.evaluate(() => {
    const ed = document.querySelector('#editor');
    const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    let last = null; while (w.nextNode()) last = w.currentNode;
    ed.focus();
    const r = document.createRange(); r.setStart(last, last.length); r.collapse(true);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await page.keyboard.type(text);
}

module.exports = { APP, openDevice, syncNow, login, titles, editorText, openByTitle, typeNote, typeAtEnd };
