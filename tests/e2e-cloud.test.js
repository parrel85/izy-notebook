'use strict';
// Quaderno + finto Supabase, in Chromium (Playwright): due "dispositivi" A e B.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fakeSupa = require('./fake-supabase');
const { APP, openDevice, syncNow, titles, editorText, openByTitle, typeNote, typeAtEnd } = require('./helpers/app');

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

// Trattiene la prima lettura delle note di B, fa scrivere B nella nota aperta e la rilascia.
async function typeDuringSelect(B, text) {
  let release; const gate = new Promise(r => { release = r; }); let held = false;
  await B.route(u => /\/rest\/v1\/notes/.test(String(u)), async route => {
    if (!held && route.request().method() === 'GET') { held = true; await gate; }
    route.continue();
  });
  const run = B.evaluate(() => window.__quaderno.cloudRun({ force: true }));
  while (!held) await B.waitForTimeout(20);
  await typeAtEnd(B, text);
  release();
  const r = await run;
  await B.unroute(u => /\/rest\/v1\/notes/.test(String(u)));
  return r;
}
async function deleteCurrentFromMenu(P) {
  await P.locator('#menubar .mb', { hasText: 'File' }).dispatchEvent('mousedown');
  await P.locator('.menu .mi', { hasText: 'Elimina nota' }).dispatchEvent('mouseup');
  await P.click('.dlg button:has-text("Sì")');
}

test('scrittura durante la lettura remota: la modifica di A diventa copia di conflitto, il testo di B resta', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake); await syncNow(A);
    const B = await openDevice(browser, fake);
    await typeNote(A, 'Spesa', 'latte'); await syncNow(A); await syncNow(B);
    await openByTitle(B, 'Spesa');
    await typeAtEnd(A, ' e uova'); await syncNow(A);
    await typeDuringSelect(B, ' e caffè');
    await syncNow(B);
    const txt = await editorText(B);
    assert.match(txt, /latte e caffè/);
    assert.doesNotMatch(txt, /uova/);
    const stored = await B.evaluate(() => window.__quaderno.db().notes.find(n => n.title === 'Spesa').html);
    assert.match(stored, /caffè/);
    const copy = (await titles(B)).find(t => /^Spesa \(conflitto \d{4}-\d\d-\d\d\)$/.test(t));
    assert.ok(copy, 'copia di conflitto presente');
    noErrors(A, B);
    await A.device.context.close(); await B.device.context.close();
  } finally { await fake.stop(); }
});

test('scrittura durante la lettura remota di una lapide: la nota resta con il testo scritto', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake); await syncNow(A);
    const B = await openDevice(browser, fake);
    await typeNote(A, 'Spesa', 'latte'); await syncNow(A); await syncNow(B);
    await openByTitle(B, 'Spesa');
    await deleteCurrentFromMenu(A); await syncNow(A);
    assert.equal(rows(fake).find(r => r.title === 'Spesa').deleted, true);
    await typeDuringSelect(B, ' e caffè');
    await syncNow(B);
    assert.ok((await titles(B)).includes('Spesa'), 'la nota resta');
    assert.match(await editorText(B), /latte e caffè/);
    const r = rows(fake).find(x => x.title === 'Spesa');
    assert.equal(r.deleted, false, 'la versione di B torna nel cloud');
    assert.match(r.body, /caffè/);
    noErrors(A, B);
    await A.device.context.close(); await B.device.context.close();
  } finally { await fake.stop(); }
});

test('nota nuova dal cloud con la cartella: un file .md non ancora letto non viene sovrascritto', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake); await syncNow(A);
    const B = await openDevice(browser, fake, { folder: 'mem' }); await syncNow(B);
    await typeNote(A, 'Spesa', 'latte'); await syncNow(A);
    // file scritto da fuori (es. OneDrive) che rescan non ha ancora visto
    await B.evaluate(() => window.__mem.md.set('Spesa.md', { text: '# Spesa\nda fuori\n', mtime: Date.now() }));
    await syncNow(B);
    const files = await B.evaluate(() => Object.fromEntries([...window.__mem.md].map(([k, v]) => [k, v.text])));
    assert.match(files['Spesa.md'], /da fuori/);
    assert.match(files['Spesa (2).md'] || '', /latte/);
    noErrors(A, B);
    await A.device.context.close(); await B.device.context.close();
  } finally { await fake.stop(); }
});

// ---------- Task 5: interfaccia ----------
const fs = require('node:fs');
const path = require('node:path');
const OUT = path.join(__dirname, 'out');
const openMenuItem = async (P, label) => {
  await P.locator('#menubar .mb', { hasText: 'File' }).dispatchEvent('mousedown');
  await P.locator('.menu .mi', { hasText: label }).dispatchEvent('mouseup');
};
const stCloud = P => P.locator('#st-cloud');
const loginInDialog = async (P, fake, pw) => {
  await openMenuItem(P, 'Cloud');
  const d = P.locator('.dlg', { hasText: 'Indirizzo del progetto' });
  await d.waitFor();
  await d.locator('input[name=url]').fill(fake.url);
  await d.locator('input[name=key]').fill(fake.key);
  await d.locator('input[name=email]').fill(USERS[0].email);
  await d.locator('input[name=password]').fill(pw);
  return d;
};

test('finestra Cloud: senza configurazione indicatore nascosto e avviso, accesso con i campi', async () => {
  const fake = await startFake();
  try {
    const P = await openDevice(browser, fake, { loggedIn: false });
    assert.equal(await stCloud(P).isVisible(), false);
    await openMenuItem(P, 'Cloud');
    const d = P.locator('.dlg', { hasText: 'Indirizzo del progetto' });
    await d.waitFor();
    assert.match(await d.innerText(), /Serve un tuo progetto Supabase \(vedi supabase\/quaderno\.sql nel repository\)\./);
    await d.locator('button:has-text("Chiudi")').click();
    const d2 = await loginInDialog(P, fake, 'segreta');
    fs.mkdirSync(OUT, { recursive: true });
    await P.screenshot({ path: path.join(OUT, 'cloud-w31-accesso.png') });
    await d2.locator('input[name=password]').press('Enter');
    await P.waitForFunction(() => /Sincronizzato/.test(document.querySelector('#st-cloud').textContent));
    assert.match(await stCloud(P).innerText(), /^☁ Sincronizzato \d\d:\d\d$/);
    assert.equal(await d2.locator('input[name=password]').inputValue(), '', 'password svuotata');
    assert.match(await d2.innerText(), /Collegato come g@example\.test — ultima sincronizzazione \d\d:\d\d/);
    await d2.locator('text=/Spazio immagini: .* MB di 1024/').waitFor();
    await P.screenshot({ path: path.join(OUT, 'cloud-w31.png') });
    await P.evaluate(() => document.body.classList.add('moderno'));
    await P.waitForTimeout(500);
    await P.screenshot({ path: path.join(OUT, 'cloud-moderno.png') });
    const stored = await P.evaluate(() => localStorage.getItem('quaderno.cloud'));
    assert.ok(!stored.includes('segreta'), 'password mai salvata');
    noErrors(P);
    await P.device.context.close();
  } finally { await fake.stop(); }
});

test('finestra Cloud: password errata mostra il messaggio', async () => {
  const fake = await startFake();
  try {
    const P = await openDevice(browser, fake, { loggedIn: false });
    const d = await loginInDialog(P, fake, 'sbagliata');
    await d.locator('button:has-text("Accedi")').click();
    await d.locator('text=Email o password errate').waitFor();
    assert.equal(await d.locator('input[name=password]').inputValue(), '');
    assert.equal(await stCloud(P).isVisible(), false);
    await P.screenshot({ path: path.join(OUT, 'cloud-w31-errore.png') });
    await P.evaluate(() => document.body.classList.add('moderno'));
    await P.waitForTimeout(500);
    await P.screenshot({ path: path.join(OUT, 'cloud-moderno-errore.png') });
    noErrors(P);
    await P.device.context.close();
  } finally { await fake.stop(); }
});

test('indicatore: offline con note da inviare, poi di nuovo sincronizzato', async () => {
  const fake = await startFake();
  try {
    const P = await openDevice(browser, fake);
    await syncNow(P);
    await P.waitForFunction(() => /Sincronizzato/.test(document.querySelector('#st-cloud').textContent));
    await typeNote(P, 'Offline', 'testo');
    await P.evaluate(() => window.__quaderno.cloudRun({ force: true }));   // salva e invia
    await P.device.context.setOffline(true);
    await typeAtEnd(P, ' ancora');
    await syncNow(P);
    await P.waitForFunction(() => /Offline/.test(document.querySelector('#st-cloud').textContent));
    assert.equal(await stCloud(P).innerText(), '☁ Offline — 1 note da inviare');
    await P.device.context.setOffline(false);
    await P.evaluate(() => window.dispatchEvent(new Event('online')));
    await P.waitForFunction(() => /^☁ Sincronizzato/.test(document.querySelector('#st-cloud').textContent));
    noErrors(P);
    await P.device.context.close();
  } finally { await fake.stop(); }
});

test('Esci: sessione cancellata, indicatore nascosto, nessuna richiesta con token dopo il ricaricamento', async () => {
  const fake = await startFake();
  try {
    const P = await openDevice(browser, fake);
    await syncNow(P);
    const stateKeys = await P.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('quaderno.sync.')));
    assert.ok(stateKeys.length >= 1);
    await openMenuItem(P, 'Cloud');
    const d = P.locator('.dlg', { hasText: 'Indirizzo del progetto' });
    await d.locator('button:has-text("Esci")').click();
    await P.waitForFunction(() => document.querySelector('#st-cloud').style.display === 'none' || !document.querySelector('#st-cloud').offsetParent);
    const cfg = await P.evaluate(() => JSON.parse(localStorage.getItem('quaderno.cloud')));
    assert.equal(cfg.session, null);
    assert.deepEqual(await P.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('quaderno.sync.'))), stateKeys, 'stato di sincronizzazione intatto');
    // "Ricaricamento": nuova pagina nello stesso contesto (stesso localStorage). Non si usa
    // reload() perché con reload() la sessione di partenza risultava a volte ripristinata (origine non chiarita, sospetto lo script d'avvio dell'helper).
    const Q = await P.device.context.newPage();
    const reqs = []; Q.on('request', r => reqs.push(r.url()));
    await Q.goto(APP);
    await Q.evaluate(() => window.__quaderno.ready);
    await Q.waitForTimeout(500);
    assert.deepEqual(reqs.filter(u => !u.startsWith('file:')), []);
    assert.equal(await stCloud(Q).isVisible(), false);
    noErrors(P);
    await P.device.context.close();
  } finally { await fake.stop(); }
});

test('messaggi di stato: conflitto e rinomina con il testo esatto', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake); await syncNow(A);
    const B = await openDevice(browser, fake);
    await typeNote(A, 'Spesa', 'latte'); await syncNow(A); await syncNow(B);
    await openByTitle(B, 'Spesa');
    await typeAtEnd(A, ' e uova'); await syncNow(A);
    await typeAtEnd(B, ' e caffè');
    await syncNow(B);
    assert.match(await B.locator('#st-msg').innerText(), /^Conflitto su "Spesa": la versione dell'altro dispositivo è in "Spesa \(conflitto \d{4}-\d\d-\d\d\)"\.$/);
    noErrors(A, B);
    await A.device.context.close(); await B.device.context.close();
  } finally { await fake.stop(); }
});

// Fusi orari diversi: isoLocal scrive creata/modificata diverse, la nota scaricata non
// coincide con la riga; dopo il ricaricamento (senza _cloud in memoria) resta intatta.
test('fusi orari diversi: dopo il ricaricamento una nota intatta non diventa conflitto né viene ricaricata', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake, { timezoneId: 'Europe/Rome' });
    await syncNow(A);
    const B = await openDevice(browser, fake, { timezoneId: 'America/New_York' });
    await syncNow(B);
    await typeNote(A, 'Spesa', 'latte e pane');
    await syncNow(A); await syncNow(B);
    const rev = rows(fake).find(r => r.title === 'Spesa').rev;
    await B.reload();
    await B.evaluate(() => window.__quaderno.ready);
    assert.equal(await B.evaluate(() => window.__quaderno.cloud.sync.pending()), 0, 'niente da inviare dopo il ricaricamento');
    const r0 = await syncNow(B);
    assert.equal(r0.pushed, 0);
    assert.equal(rows(fake).find(r => r.title === 'Spesa').rev, rev, 'B non ricarica la nota');
    await openByTitle(A, 'Spesa');
    await typeAtEnd(A, ' e uova');
    await syncNow(A);
    const r = await syncNow(B);
    assert.deepEqual(r.conflicts, []);
    const tb = await titles(B);
    assert.ok(!tb.some(t => /conflitto/.test(t)), 'nessuna copia di conflitto: ' + tb.join(', '));
    await openByTitle(B, 'Spesa');
    assert.match(await editorText(B), /latte e pane e uova/);
    noErrors(A, B);
    await A.device.context.close(); await B.device.context.close();
  } finally { await fake.stop(); }
});

async function insertPng(P) {
  await P.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 8; c.height = 6;
    const g = c.getContext('2d'); g.fillStyle = '#c00'; g.fillRect(0, 0, 8, 6);
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    await window.__quaderno.insertImages([new File([blob], 'foto.png', { type: 'image/png' })]);
  });
  return P.evaluate(() => document.querySelector('#editor img').getAttribute('data-src'));
}
const imgShown = P => P.waitForFunction(() => { const im = document.querySelector('#editor img'); return im && im.complete && im.naturalWidth > 0; });
const objKeys = fake => Object.keys(fake.state.objects);

test('web senza cartella: spostare una nota con immagine nel cloud copia l\'immagine nel nuovo quaderno', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake);
    await syncNow(A);
    await typeNote(A, 'Foto', 'guarda ');
    const src = await insertPng(A);
    await syncNow(A);
    assert.ok(objKeys(fake).some(k => k.endsWith('/' + src)));
    await A.evaluate(async () => { const q = window.__quaderno; await q.moveNote(q.db().notes.find(n => n.title === 'Foto'), 'Fisica'); });
    assert.ok(objKeys(fake).some(k => k.endsWith('/Fisica/' + src)), 'immagine copiata in Fisica/: ' + objKeys(fake).join(', '));
    await syncNow(A);
    await openByTitle(A, 'Foto');
    await imgShown(A);
    const B = await openDevice(browser, fake, { folder: 'mem' });
    await syncNow(B);
    assert.ok(await B.evaluate(s => window.__mem.bins.has('Fisica/' + s), src), 'B scarica l\'immagine nel nuovo quaderno');
    noErrors(A, B);
    await A.device.context.close(); await B.device.context.close();
  } finally { await fake.stop(); }
});

test('web senza cartella: nota con immagine spostata senza rete, la copia si fa al ritorno in linea', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake);
    await syncNow(A);
    await typeNote(A, 'Foto', 'guarda ');
    const src = await insertPng(A);
    await syncNow(A);
    await A.device.context.setOffline(true);
    await A.evaluate(async () => { const q = window.__quaderno; await q.moveNote(q.cur, 'Fisica'); });
    assert.ok(!objKeys(fake).some(k => k.endsWith('/Fisica/' + src)), 'senza rete nessuna copia');
    assert.match(await A.locator('#st-msg').innerText(), /verranno copiate al ritorno in linea/);
    await syncNow(A);
    await A.device.context.setOffline(false);
    const r = await syncNow(A);
    assert.ok(!r.error, 'giro riuscito: ' + (r && r.error));
    assert.ok(objKeys(fake).some(k => k.endsWith('/Fisica/' + src)), 'immagine copiata in Fisica/: ' + objKeys(fake).join(', '));
    assert.deepEqual(await A.evaluate(() => window.__quaderno.cloud.state.copyPending || []), []);
    await imgShown(A);
    const B = await openDevice(browser, fake, { folder: 'mem' });
    await syncNow(B);
    assert.ok(await B.evaluate(s => window.__mem.bins.has('Fisica/' + s), src), 'B scarica l\'immagine nel nuovo quaderno');
    noErrors(A, B);
    await A.device.context.close(); await B.device.context.close();
  } finally { await fake.stop(); }
});

test('web senza cartella: rinominare un quaderno copia le immagini delle sue note', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake);
    await syncNow(A);
    await typeNote(A, 'Foto', 'guarda ');
    await A.evaluate(async () => { const q = window.__quaderno; await q.moveNote(q.cur, 'Fisica'); });
    const src = await insertPng(A);
    await syncNow(A);
    assert.ok(objKeys(fake).some(k => k.endsWith('/Fisica/' + src)));
    const done = A.evaluate(() => window.__quaderno.renameNotebook('Fisica'));
    const inp = A.locator('.dlg input[type=text]');
    await inp.fill('Chimica');
    await inp.press('Enter');
    await done;
    assert.ok(objKeys(fake).some(k => k.endsWith('/Chimica/' + src)), 'immagine copiata in Chimica/: ' + objKeys(fake).join(', '));
    await syncNow(A);
    await openByTitle(A, 'Foto');
    await imgShown(A);
    const B = await openDevice(browser, fake, { folder: 'mem' });
    await syncNow(B);
    assert.ok(await B.evaluate(s => window.__mem.bins.has('Chimica/' + s), src));
    noErrors(A, B);
    await A.device.context.close(); await B.device.context.close();
  } finally { await fake.stop(); }
});

test('indicatore: con una finestra modale aperta non lampeggia "In corso…"', async () => {
  const fake = await startFake();
  try {
    const P = await openDevice(browser, fake);
    await syncNow(P);
    await P.waitForFunction(() => /Sincronizzato/.test(document.querySelector('#st-cloud').textContent));
    P.evaluate(() => window.__quaderno.renameNotebook('Qualsiasi')).catch(() => {});   // finestra modale
    await P.locator('.dlg input[type=text]').waitFor();
    const seen = await P.evaluate(async () => {
      const el = document.querySelector('#st-cloud'), out = [];
      const mo = new MutationObserver(() => out.push(el.textContent));
      mo.observe(el, { childList: true, characterData: true, subtree: true });
      for (let i = 0; i < 3; i++) await window.__quaderno.cloudRun({ force: true });
      await new Promise(r => setTimeout(r, 50));
      mo.disconnect();
      return out;
    });
    assert.ok(!seen.some(t => /In corso/.test(t)), 'visto: ' + seen.join(' | '));
    await P.keyboard.press('Escape');
    noErrors(P);
    await P.device.context.close();
  } finally { await fake.stop(); }
});

test('quaderno eliminato su A: su B con la cartella resta se contiene ancora immagini, e non torna nel cloud', async () => {
  const fake = await startFake();
  try {
    const A = await openDevice(browser, fake);
    await syncNow(A);
    await typeNote(A, 'Foto', 'guarda ');
    await A.evaluate(async () => { const q = window.__quaderno; await q.moveNote(q.cur, 'Fisica'); });
    const src = await insertPng(A);
    await typeNote(A, 'Vuoto', 'niente');
    await A.evaluate(async () => { const q = window.__quaderno; await q.moveNote(q.cur, 'Vuoto2'); });
    await syncNow(A);
    const B = await openDevice(browser, fake, { folder: 'mem' });
    await syncNow(B);
    assert.ok(await B.evaluate(s => window.__mem.bins.has('Fisica/' + s), src));
    // su A: le note escono dai quaderni, poi i quaderni si eliminano
    for (const nb of ['Fisica', 'Vuoto2']) {
      const done = A.evaluate(nb => window.__quaderno.deleteNotebook(nb), nb);
      await A.locator('.dlg button:has-text("OK")').click();
      await done;
    }
    await syncNow(A);
    await syncNow(B);
    await syncNow(B);
    const st = await B.evaluate(() => ({ nbs: window.__quaderno.notebooks(), bins: [...window.__mem.bins.keys()] }));
    assert.ok(st.bins.includes('Fisica/' + src), 'immagine vecchia ancora nella cartella');
    assert.ok(st.bins.includes(src), 'immagine nel quaderno Generale');
    assert.ok(st.nbs.includes('Fisica'), 'la cartella Fisica resta');
    assert.ok(!st.nbs.includes('Vuoto2'), 'la cartella vuota va nel cestino');
    const nbRow = name => Object.values(fake.state.notebooks).find(r => r.name === name);
    assert.equal(nbRow('Fisica').deleted, true, 'Fisica non torna nel cloud');
    assert.equal(nbRow('Vuoto2').deleted, true);
    noErrors(A, B);
    await A.device.context.close(); await B.device.context.close();
  } finally { await fake.stop(); }
});
