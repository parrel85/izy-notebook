'use strict';
// Quaderno + finto Supabase, in Chromium (Playwright): due "dispositivi" A e B.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fakeSupa = require('./fake-supabase');
const { openDevice, syncNow, titles, editorText, openByTitle, typeNote, typeAtEnd } = require('./helpers/app');

const USERS = [{ email: 'g@example.test', password: 'segreta' }];
let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { if (browser) await browser.close(); });

async function startFake() {
  const fake = await fakeSupa.start({ users: USERS });
  fake.users = USERS;
  return fake;
}
const rows = fake => Object.values(fake.state.notes);
const noErrors = (...pages) => { for (const p of pages) assert.deepEqual(p.errors, [], 'errori nella pagina'); };

test('senza configurazione: nessuna richiesta di rete', async () => {
  const fake = await startFake();
  try {
    const page = await openDevice(browser, fake, { loggedIn: false });
    await typeNote(page, 'Locale', 'solo qui');
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(500);
    const net = page.requests.filter(u => !u.startsWith('file:'));
    assert.deepEqual(net, []);
    assert.equal(await page.evaluate(() => window.__quaderno.cloud.status), 'off');
    noErrors(page);
    await page.device.context.close();
  } finally { await fake.stop(); }
});

for (const bFolder of [false, 'mem']) {
  test('A scrive una nota, B la riceve (B ' + (bFolder ? 'con cartella' : 'in memoria del browser') + ')', async () => {
    const fake = await startFake();
    try {
      const A = await openDevice(browser, fake, { folder: false });
      await syncNow(A);
      const B = await openDevice(browser, fake, { folder: bFolder });
      await syncNow(B);
      await typeNote(A, 'Spesa', 'latte e pane');
      await syncNow(A);
      assert.ok(rows(fake).some(r => r.title === 'Spesa' && r.body.includes('latte e pane')));
      await syncNow(B);
      await openByTitle(B, 'Spesa');
      assert.match(await editorText(B), /latte e pane/);
      if (bFolder === 'mem') {
        const f = await B.evaluate(() => { const x = window.__mem.md.get('Spesa.md'); return x && x.text; });
        assert.ok(f, 'file Spesa.md scritto');
        assert.match(f, /^# Spesa$/m);
        assert.match(f, /latte e pane/);
      }
      // Stabile: un altro giro non scarica e non carica nulla
      for (const P of [A, B, A]) {
        const r = await syncNow(P);
        assert.deepEqual([r.pulled, r.pushed], [0, 0], 'giro a vuoto');
      }
      // Nessuna copia doppia: le note di benvenuto di B sono state scartate
      const tb = await titles(B), ta = await titles(A);
      assert.deepEqual([...tb].sort(), [...ta].sort());
      noErrors(A, B);
      await A.device.context.close(); await B.device.context.close();
    } finally { await fake.stop(); }
  });
}

test('nota aperta: senza modifiche si aggiorna, mentre si scrive nasce la copia di conflitto', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake);
    await syncNow(A);
    const B = await openDevice(browser, fake);
    await typeNote(A, 'Spesa', 'latte');
    await syncNow(A);
    await syncNow(B);
    await openByTitle(B, 'Spesa');

    // B ha la nota aperta senza modifiche
    await typeAtEnd(A, ' e pane');
    await syncNow(A);
    await syncNow(B);
    assert.match(await editorText(B), /latte e pane/);

    // B sta scrivendo quando arriva la versione di A
    await typeAtEnd(A, ' e uova');
    await syncNow(A);
    await typeAtEnd(B, ' e caffè');
    await syncNow(B);
    const txt = await editorText(B);
    assert.match(txt, /latte e pane e caffè/);
    assert.doesNotMatch(txt, /uova/);
    const copy = (await titles(B)).find(t => /^Spesa \(conflitto \d{4}-\d\d-\d\d\)$/.test(t));
    assert.ok(copy, 'copia di conflitto presente');
    const copyText = await B.evaluate(t => window.__quaderno.db().notes.find(n => n.title === t).html, copy);
    assert.match(copyText, /uova/);
    noErrors(A, B);
    await A.device.context.close(); await B.device.context.close();
  } finally { await fake.stop(); }
});

test('eliminazione con il menu su A: B non ha più la nota, il cloud tiene il testo', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake);
    await syncNow(A);
    const B = await openDevice(browser, fake);
    await typeNote(A, 'Da buttare', 'testo da conservare');
    await syncNow(A);
    await syncNow(B);
    assert.ok((await titles(B)).includes('Da buttare'));
    await A.locator('#menubar .mb', { hasText: 'File' }).dispatchEvent('mousedown');
    await A.locator('.menu .mi', { hasText: 'Elimina nota' }).dispatchEvent('mouseup');
    await A.click('.dlg button:has-text("Sì")');
    assert.ok(!(await titles(A)).includes('Da buttare'));
    await syncNow(A);
    const r = rows(fake).find(x => x.title === 'Da buttare');
    assert.equal(r.deleted, true);
    assert.match(r.body, /testo da conservare/);
    await syncNow(B);
    assert.ok(!(await titles(B)).includes('Da buttare'));
    noErrors(A, B);
    await A.device.context.close(); await B.device.context.close();
  } finally { await fake.stop(); }
});

test('cambio archivio: dalla cartella alla memoria del browser, niente lapidi e unione confermata', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake, { folder: 'mem' });
    await syncNow(A);
    await typeNote(A, 'Nota in cartella', 'scritta nella cartella');
    await syncNow(A);
    const before = rows(fake).length;
    assert.ok(before >= 3);
    // Nella memoria del browser di A c'era già un appunto mai sincronizzato
    await A.evaluate(() => localStorage.setItem('quaderno.v1', JSON.stringify({ version: 2, notes: [
      { id: 'nbrowser1', title: 'Appunto del browser', nb: '', num: 1, html: '<div>Appunto del browser</div><div>ciao</div>', created: 1765000000000, modified: 1765000500000 },
    ] })));
    await A.locator('#menubar .mb', { hasText: 'File' }).dispatchEvent('mousedown');
    await A.locator('.menu .mi', { hasText: 'memoria del browser' }).dispatchEvent('mouseup');
    const dlg = A.locator('.dlg', { hasText: 'Vuoi unirle?' });
    await dlg.waitFor();
    assert.equal(await dlg.locator('.mtext').innerText(),
      `Nel cloud ci sono ${before} note che qui non ci sono, e qui ci sono 1 note che nel cloud non ci sono.\nVuoi unirle?`);
    await dlg.locator('button:has-text("Unisci")').click();
    await syncNow(A);
    assert.equal(rows(fake).filter(r => r.deleted).length, 0, 'nessuna lapide');
    const t = await titles(A);
    assert.ok(t.includes('Nota in cartella'));
    assert.ok(t.includes('Appunto del browser'));
    assert.ok(rows(fake).some(r => r.title === 'Appunto del browser'));
    noErrors(A);
    await A.device.context.close();
  } finally { await fake.stop(); }
});

test('immagine inserita su A con la cartella: B in memoria del browser la mostra', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake, { folder: 'mem' });
    await syncNow(A);
    const B = await openDevice(browser, fake);
    await typeNote(A, 'Foto', 'guarda qui ');
    await A.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 8; c.height = 6;
      const g = c.getContext('2d'); g.fillStyle = '#c00'; g.fillRect(0, 0, 8, 6);
      const blob = await new Promise(r => c.toBlob(r, 'image/png'));
      await window.__quaderno.insertImages([new File([blob], 'foto.png', { type: 'image/png' })]);
    });
    const src = await A.evaluate(() => document.querySelector('#editor img').getAttribute('data-src'));
    assert.match(src, /^allegati\/foto-[a-z0-9]{4}\.png$/);
    await syncNow(A);
    assert.ok(Object.keys(fake.state.objects).some(k => k.endsWith('/' + src)), 'immagine nel bucket');
    await syncNow(B);
    await openByTitle(B, 'Foto');
    await B.waitForFunction(() => { const im = document.querySelector('#editor img'); return im && im.complete && im.naturalWidth > 0; });
    noErrors(A, B);
    await A.device.context.close(); await B.device.context.close();
  } finally { await fake.stop(); }
});
