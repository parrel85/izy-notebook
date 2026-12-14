'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fake = require('./fake-supabase');
const { createSupa } = require('../app/supa');

const USERS = [{ email: 'g@example.test', password: 'segreta' }];
const NOTE = (id, extra) => Object.assign({
  p_id: id, p_base_rev: 0, p_path: id + '.md', p_nb: '', p_title: 'T ' + id,
  p_body: 'corpo', p_created: '2026-01-01T00:00:00.000Z', p_modified: '2026-01-01T00:00:00.000Z', p_deleted: false,
}, extra || {});

async function setup() {
  const srv = await fake.start({ users: USERS });
  const sessions = [];
  const supa = createSupa({ url: srv.url, key: srv.key, onSession: s => sessions.push(s) });
  return { srv, supa, sessions };
}

test('signIn giusto restituisce utente', async () => {
  const { srv, supa } = await setup();
  try {
    const u = await supa.signIn('g@example.test', 'segreta');
    assert.equal(u.email, 'g@example.test');
    assert.equal(supa.user().email, 'g@example.test');
    assert.ok(supa.user().id);
  } finally { await srv.stop(); }
});

test('indirizzo incollato con /rest/v1/ in fondo: funziona lo stesso', async () => {
  const srv = await fake.start({ users: USERS });
  try {
    for (const tail of ['/rest/v1/', '/rest/v1', '/auth/v1/', '/storage/v1', '/']) {
      const supa = createSupa({ url: srv.url + tail, key: srv.key });
      const u = await supa.signIn('g@example.test', 'segreta');
      assert.equal(u.email, 'g@example.test', tail);
    }
  } finally { await srv.stop(); }
});

test('signIn sbagliato rifiuta in italiano', async () => {
  const { srv, supa } = await setup();
  try {
    await assert.rejects(supa.signIn('g@example.test', 'no'), /Email o password errate/);
    assert.equal(supa.user(), null);
  } finally { await srv.stop(); }
});

test('rpc push_note poi select', async () => {
  const { srv, supa } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    const r = await supa.rpc('push_note', NOTE('a'));
    assert.equal(r.ok, true);
    assert.equal(r.row.rev, 1);
    const rows = await supa.select('notes', null);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, 'a');
    assert.equal(rows[0].rev, 1);
    assert.equal(rows[0].user_id, supa.user().id);
  } finally { await srv.stop(); }
});

test('push_note: semantica di conflitto', async () => {
  const { srv, supa } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    assert.equal((await supa.rpc('push_note', NOTE('a', { p_base_rev: 3 }))).row, null);
    const r1 = await supa.rpc('push_note', NOTE('a'));
    const dup = await supa.rpc('push_note', NOTE('a'));
    assert.equal(dup.conflict, true);
    assert.equal(dup.row.rev, 1);
    const r2 = await supa.rpc('push_note', NOTE('a', { p_base_rev: 1, p_body: 'nuovo' }));
    assert.equal(r2.ok, true);
    assert.equal(r2.row.rev, 2);
    assert.ok(r2.row.updated_at > r1.row.updated_at);
    const bad = await supa.rpc('push_note', NOTE('a', { p_base_rev: 1 }));
    assert.equal(bad.conflict, true);
    assert.equal(bad.row.rev, 2);
  } finally { await srv.stop(); }
});

test('select con since filtra', async () => {
  const { srv, supa } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    const a = await supa.rpc('push_note', NOTE('a'));
    const b = await supa.rpc('push_note', NOTE('b'));
    const rows = await supa.select('notes', a.row.updated_at);
    assert.deepEqual(rows.map(r => r.id), ['b']);
    assert.ok(b.row.updated_at > a.row.updated_at);
  } finally { await srv.stop(); }
});

test('upsert notebooks e select', async () => {
  const { srv, supa } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    await supa.upsert('notebooks', { name: 'Casa', deleted: false });
    await supa.upsert('notebooks', { name: 'Casa', deleted: true });
    const rows = await supa.select('notebooks', null);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].deleted, true);
  } finally { await srv.stop(); }
});

test('401 rinnova il token e ripete', async () => {
  const { srv, supa, sessions } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    await supa.rpc('push_note', NOTE('a'));
    const old = sessions[sessions.length - 1].access_token;
    srv.expireTokens();
    const rows = await supa.select('notes', null);
    assert.equal(rows.length, 1);
    const last = sessions[sessions.length - 1];
    assert.ok(last.access_token && last.access_token !== old);
  } finally { await srv.stop(); }
});

test('rinnovo fallito: onSession(null) ed errore auth', async () => {
  const { srv, supa, sessions } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    srv.expireTokens(true); // invalida anche i refresh token
    await assert.rejects(supa.select('notes', null), e => e.auth === true);
    assert.equal(sessions[sessions.length - 1], null);
  } finally { await srv.stop(); }
});

for (const style of ['400', '409']) {
  test('upload duplicato ' + style, async () => {
    const { srv, supa } = await setup();
    try {
      srv.setDuplicateStyle(style);
      await supa.signIn('g@example.test', 'segreta');
      const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
      assert.equal(await supa.upload('img/a b.png', blob, 'image/png'), 'ok');
      assert.equal(await supa.upload('img/a b.png', blob, 'image/png'), 'exists');
    } finally { await srv.stop(); }
  });
}

test('upload duplicato 400/409 (entrambi gli stili)', async () => {
  const { srv, supa } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    const blob = new Blob(['x']);
    for (const style of ['400', '409']) {
      srv.setDuplicateStyle(style);
      const p = 'd/' + style + '.bin';
      await supa.upload(p, blob, 'application/octet-stream');
      assert.equal(await supa.upload(p, blob, 'application/octet-stream'), 'exists');
    }
  } finally { await srv.stop(); }
});

test('size, download e percorso assente', async () => {
  const { srv, supa } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    await supa.upload('x/f.bin', new Blob([new Uint8Array(10)]), 'application/octet-stream');
    assert.equal(await supa.size('x/f.bin'), 10);
    assert.equal(await supa.size('x/nope.bin'), null);
    const b = await supa.download('x/f.bin');
    assert.equal(b.size, 10);
    assert.equal(await supa.rpc('storage_usage', {}), 10);
    assert.ok(srv.state.objects[supa.user().id + '/x/f.bin']);
  } finally { await srv.stop(); }
});

test('signedUrl scaricabile senza header', async () => {
  const { srv, supa } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    await supa.upload('x/f.txt', new Blob(['ciao']), 'text/plain');
    const url = await supa.signedUrl('x/f.txt');
    assert.match(url, /^http:\/\//);
    const r = await fetch(url);
    assert.equal(r.status, 200);
    assert.equal(await r.text(), 'ciao');
  } finally { await srv.stop(); }
});

test('server fermato: errore offline', async () => {
  const { srv, supa } = await setup();
  await supa.signIn('g@example.test', 'segreta');
  await srv.stop();
  await assert.rejects(supa.select('notes', null), e => e.offline === true);
});

test('CORS preflight', async () => {
  const { srv } = await setup();
  try {
    const r = await fetch(srv.url + '/rest/v1/notes', { method: 'OPTIONS', headers: { Origin: 'http://x', 'Access-Control-Request-Method': 'GET' } });
    assert.ok(r.status === 204 || r.status === 200);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
  } finally { await srv.stop(); }
});

test('sessione iniziale e dati separati per utente', async () => {
  const srv = await fake.start({ users: [{ email: 'a@x.t', password: '1' }, { email: 'b@x.t', password: '2' }] });
  try {
    const a = createSupa({ url: srv.url, key: srv.key });
    const b = createSupa({ url: srv.url, key: srv.key });
    await a.signIn('a@x.t', '1'); await b.signIn('b@x.t', '2');
    await a.rpc('push_note', NOTE('n'));
    assert.equal((await b.select('notes', null)).length, 0);
    const c = createSupa({ url: srv.url, key: srv.key, session: null });
    await assert.rejects(c.select('notes', null), e => e.auth === true);
  } finally { await srv.stop(); }
});

test('token scaduto con Storage che risponde 400 InvalidJWT: upload/size/download si riprendono', async () => {
  const { srv, supa, sessions } = await setup();
  try {
    srv.setExpiredStyle('400');
    await supa.signIn('g@example.test', 'segreta');
    const blob = new Blob([new Uint8Array(5)]);
    srv.expireTokens();
    assert.equal(await supa.upload('e/a.bin', blob, 'application/octet-stream'), 'ok');
    srv.expireTokens();
    assert.equal(await supa.size('e/a.bin'), 5);
    srv.expireTokens();
    assert.equal((await supa.download('e/a.bin')).size, 5);
    srv.expireTokens();
    assert.equal(await supa.size('e/assente.bin'), null);
    assert.ok(sessions.length >= 5);
    // senza rinnovo possibile: errore auth, mai null
    srv.expireTokens(true);
    await assert.rejects(supa.size('e/a.bin'), e => e.auth === true);
  } finally { await srv.stop(); }
});

test('rinnovo proattivo con expires_at vicino', async () => {
  const { srv, supa, sessions } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    const s = sessions[0];
    const supa2 = createSupa({ url: srv.url, key: srv.key, session: Object.assign({}, s, { expires_at: Math.floor(Date.now() / 1000) + 10 }), onSession: x => sessions.push(x) });
    const n = sessions.length;
    await supa2.select('notes', null);
    assert.equal(sessions.length, n + 1);
  } finally { await srv.stop(); }
});

test('senza refresh token: errore auth e nessuna promessa bloccata', async () => {
  const { srv } = await setup();
  try {
    const supa = createSupa({ url: srv.url, key: srv.key, session: { access_token: 'x', user: { id: 'u', email: 'e' } } });
    await assert.rejects(supa.select('notes', null), e => e.auth === true);
    await assert.rejects(supa.select('notes', null), e => e.auth === true);
  } finally { await srv.stop(); }
});

test('percorso con accenti e più segmenti', async () => {
  const { srv, supa } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    const p = 'Analisi 2/allegati/grafico è.png';
    assert.equal(await supa.upload(p, new Blob([new Uint8Array(7)]), 'image/png'), 'ok');
    assert.equal(await supa.size(p), 7);
    const r = await fetch(await supa.signedUrl(p));
    assert.equal(r.status, 200);
    assert.equal((await r.arrayBuffer()).byteLength, 7);
    assert.equal((await supa.download(p)).size, 7);
  } finally { await srv.stop(); }
});

test('rinnovo con errore temporaneo (503): la sessione resta, errore non auth', async () => {
  const { srv, supa, sessions } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    srv.expireTokens();
    srv.failRefresh(503);
    await assert.rejects(supa.select('notes', null), e => e.auth !== true && e.offline === true);
    assert.notEqual(sessions[sessions.length - 1], null, 'sessione non cancellata');
    assert.ok(supa.user());
    srv.failRefresh(0);
    assert.deepEqual(await supa.select('notes', null), []);
  } finally { await srv.stop(); }
});

test('rinnovo con 429: la sessione resta', async () => {
  const { srv, supa, sessions } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    srv.expireTokens();
    srv.failRefresh(429);
    await assert.rejects(supa.select('notes', null), e => e.auth !== true);
    assert.notEqual(sessions[sessions.length - 1], null);
  } finally { await srv.stop(); }
});

test('copy: copia un oggetto nel bucket; destinazione già presente = exists; sorgente assente = errore', async () => {
  const { srv, supa } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    const uid = supa.user().id;
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
    await supa.upload('Fisica/allegati/a b.png', blob, 'image/png');
    assert.equal(await supa.copy('Fisica/allegati/a b.png', 'Chimica/allegati/a b.png'), 'ok');
    const o = srv.state.objects[uid + '/Chimica/allegati/a b.png'];
    assert.ok(o, 'copiato con il prefisso utente');
    assert.equal(o.data.length, 4);
    assert.equal(o.type, 'image/png');
    assert.ok(srv.state.objects[uid + '/Fisica/allegati/a b.png'], 'la sorgente resta');
    assert.equal(await supa.copy('Fisica/allegati/a b.png', 'Chimica/allegati/a b.png'), 'exists');
    await assert.rejects(supa.copy('Fisica/allegati/manca.png', 'X/allegati/manca.png'), e => !e.auth);
  } finally { await srv.stop(); }
});

test('select: ordine stabile per updated_at e id anche con updated_at uguali (paginazione)', async () => {
  const { srv, supa } = await setup();
  try {
    await supa.signIn('g@example.test', 'segreta');
    for (const id of ['c', 'a', 'b']) await supa.rpc('push_note', NOTE(id));
    for (const r of Object.values(srv.state.notes)) r.updated_at = '2026-01-01T00:00:00.000Z';
    assert.deepEqual((await supa.select('notes', null)).map(r => r.id), ['a', 'b', 'c']);
    await supa.upsert('notebooks', { name: 'Zeta' });
    await supa.upsert('notebooks', { name: 'Alfa' });
    for (const r of Object.values(srv.state.notebooks)) r.updated_at = '2026-01-01T00:00:00.000Z';
    assert.deepEqual((await supa.select('notebooks', null)).map(r => r.name), ['Alfa', 'Zeta']);
  } finally { await srv.stop(); }
});
