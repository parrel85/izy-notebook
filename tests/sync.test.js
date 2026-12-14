'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fake = require('./fake-supabase');
const { createSupa } = require('../app/supa');
const { createSync, hashText } = require('../app/sync');

const USERS = [{ email: 'g@example.test', password: 'segreta' }];
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const TODAY = '2026-12-09';

// Archivio locale in memoria. Il "Markdown" è "title: …\n\n<testo>": come serializeNote
// contiene il titolo ma NON il quaderno (che sta in nb/path).
function makeLocal(list, opts) {
  opts = opts || {};
  const notes = new Map();
  const files = new Map();
  const trashed = [];
  const merges = [];
  const nbs = new Set(opts.notebooks || []);
  const ctl = { busy: false, merge: opts.merge === undefined ? true : opts.merge };
  // opts.head: intestazione diversa da quella delle righe remote (come isoLocal in un altro fuso)
  const ser = n => (opts.head || 'title: ') + n.title + '\n\n' + n.text;
  const view = n => Object.assign({}, n, { body: ser(n), images: imgs(n.text) });
  const imgs = t => [...t.matchAll(/data-src="([^"]+)"/g)].map(m => m[1]);
  const pathFor = (nb, title) => (nb ? nb + '/' : '') + title + '.md';
  function add(n) {
    const nb = n.nb || '';
    notes.set(n.id, {
      id: n.id, title: n.title, nb, path: pathFor(nb, n.title), text: n.text || '',
      created: T0, modified: T0, untouchedSeed: !!n.seed,
    });
  }
  (list || []).forEach(add);
  for (const [p, c] of Object.entries(opts.files || {})) files.set(p, Buffer.from(c));
  return {
    notes: () => [...notes.values()].map(view),
    note: id => (notes.has(id) ? view(notes.get(id)) : undefined),
    async apply(row, o) {
      o = o || {};
      const id = o.id || row.id;
      const title = o.title || row.title;
      const i = row.body.indexOf('\n\n');
      notes.set(id, {
        id, title, nb: row.nb, path: o.title ? pathFor(row.nb, title) : row.path,
        text: i >= 0 ? row.body.slice(i + 2) : row.body,
        created: Date.parse(row.created), modified: Date.parse(row.modified), untouchedSeed: false,
      });
    },
    async trash(id) { const n = notes.get(id); if (n) { trashed.push(n); notes.delete(id); } },
    notebooks: () => [...nbs],
    async addNotebook(n) { nbs.add(n); },
    async removeNotebook(n) { if (ctl.keepNb) return false; nbs.delete(n); },
    titleTaken(t, except) { for (const n of notes.values()) if (n.title === t && n.id !== except) return true; return false; },
    async hasImage(p) { return files.has(p); },
    async readImage(p) { return new Blob([files.get(p)], { type: 'image/png' }); },
    async writeImage(p, blob) { files.set(p, Buffer.from(await blob.arrayBuffer())); return true; },
    async renameImage(a, b) {
      files.set(b, files.get(a)); files.delete(a);
      for (const n of notes.values()) n.text = n.text.split(a).join(b);
    },
    busy: () => ctl.busy,
    async confirmMerge(x) { merges.push(x); return ctl.merge; },
    // aiuti per i test
    ctl, files, trashed, merges, add,
    get: id => notes.get(id),
    edit(id, text) { const n = notes.get(id); n.text = text; n.modified = Date.now(); n.untouchedSeed = false; },
    rename(id, title, nb) { const n = notes.get(id); n.title = title; n.nb = nb; n.path = pathFor(nb, title); },
    remove(id) { notes.delete(id); },
    byTitle: t => [...notes.values()].find(n => n.title === t),
  };
}

async function device(srv, list, opts) {
  const supa = createSupa({ url: srv.url, key: srv.key });
  await supa.signIn(USERS[0].email, USERS[0].password);
  const local = makeLocal(list, opts);
  const state = {};
  const saves = [];
  const starts = [];
  const sync = createSync({
    api: supa, local, state,
    onStart: () => starts.push(Date.now()),
    save: s => { saves.push(JSON.parse(JSON.stringify(s))); },
    today: () => TODAY,
  });
  return { supa, local, state, sync, saves, starts };
}

const rows = srv => Object.values(srv.state.notes);
const row = (srv, id) => rows(srv).find(r => r.id === id);

async function withServer(fn) {
  const srv = await fake.start({ users: USERS });
  try { await fn(srv); } finally { await srv.stop(); }
}

const SEEDS = [
  { id: 'w1', title: 'Benvenuto', text: 'ciao', seed: true },
  { id: 'w2', title: 'Come si usa', text: 'istruzioni', seed: true },
];
const TWO = () => [
  { id: 'a1', title: 'Limiti', nb: 'Analisi', text: 'testo limiti' },
  { id: 'a2', title: 'Derivate', nb: 'Analisi', text: 'testo derivate' },
];

test('hashText: FNV-1a 32 bit in base 36', () => {
  assert.equal(hashText(''), (0x811c9dc5).toString(36));
  assert.equal(hashText('a'), (0xe40c292c).toString(36));
  assert.notEqual(hashText('ab'), hashText('ba'));
});

test('primo caricamento: A con 2 note → cloud con 2 righe rev 1', () => withServer(async srv => {
  const A = await device(srv, TWO());
  const r = await A.sync.run();
  assert.equal(r.pushed, 2);
  assert.equal(rows(srv).length, 2);
  assert.ok(rows(srv).every(x => x.rev === 1 && !x.deleted));
  assert.equal(row(srv, 'a1').title, 'Limiti');
  assert.equal(row(srv, 'a1').nb, 'Analisi');
  assert.equal(row(srv, 'a1').path, 'Analisi/Limiti.md');
  assert.equal(row(srv, 'a1').created, new Date(T0).toISOString());
  assert.ok(A.state.lastPull === null || typeof A.state.lastPull === 'string');
  assert.deepEqual(A.state.notes.a1.rev, 1);
  assert.equal(A.sync.pending(), 0);
  assert.ok(A.saves.length > 0);
}));

test('B con solo note di benvenuto intatte: riceve le note di A, nessuna nota di benvenuto nel cloud', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, SEEDS);
  const r = await B.sync.run();
  assert.deepEqual(B.local.notes().map(n => n.id).sort(), ['a1', 'a2']);
  assert.equal(B.local.merges.length, 0, 'nessuna conferma richiesta');
  assert.deepEqual(B.local.trashed.map(n => n.id).sort(), ['w1', 'w2']);
  assert.deepEqual(rows(srv).map(x => x.id).sort(), ['a1', 'a2']);
  assert.equal(r.pulled, 2);
  assert.equal(B.local.get('a1').path, 'Analisi/Limiti.md');
}));

test('cloud vuoto: anche le note di benvenuto vengono caricate', () => withServer(async srv => {
  const A = await device(srv, SEEDS);
  await A.sync.run();
  assert.deepEqual(rows(srv).map(x => x.id).sort(), ['w1', 'w2']);
}));

test('modifica su A arriva su B', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  A.local.edit('a1', 'nuovo testo');
  await A.sync.run();
  assert.equal(row(srv, 'a1').rev, 2);
  const r = await B.sync.run();
  assert.equal(B.local.get('a1').text, 'nuovo testo');
  assert.equal(r.pulled, 1);
  assert.equal(r.pushed, 0);
  assert.equal(row(srv, 'a1').rev, 2, 'B non ricarica la nota appena scaricata');
}));

test('stessa nota modificata su A e B → copia di conflitto, entrambi i testi nel cloud', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  A.local.edit('a1', 'versione A');
  await A.sync.run();
  B.local.edit('a1', 'versione B');
  const r = await B.sync.run();
  assert.equal(B.local.get('a1').text, 'versione B');
  assert.equal(B.local.get('a1').title, 'Limiti');
  const copy = B.local.byTitle('Limiti (conflitto 2026-12-09)');
  assert.ok(copy, 'copia di conflitto');
  assert.equal(copy.text, 'versione A');
  assert.equal(copy.nb, 'Analisi');
  assert.notEqual(copy.id, 'a1');
  assert.deepEqual(r.conflicts, ['Limiti (conflitto 2026-12-09)']);
  assert.match(row(srv, 'a1').body, /versione B/);
  assert.match(row(srv, copy.id).body, /versione A/);
  assert.equal(row(srv, copy.id).title, 'Limiti (conflitto 2026-12-09)');
  // A riceve entrambe
  await A.sync.run();
  assert.equal(A.local.get('a1').text, 'versione B');
  assert.equal(A.local.get(copy.id).text, 'versione A');
  // un altro giro non produce nuove copie
  const again = await B.sync.run();
  assert.deepEqual(again.conflicts, []);
  assert.equal(B.local.notes().length, 3);
}));

test('testo identico modificato su A e B → nessun conflitto', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  A.local.edit('a1', 'uguale');
  B.local.edit('a1', 'uguale');
  await A.sync.run();
  const r = await B.sync.run();
  assert.deepEqual(r.conflicts, []);
  assert.equal(B.local.notes().length, 2);
  assert.equal(B.state.notes.a1.rev, 2);
  assert.equal(row(srv, 'a1').rev, 2);
  assert.equal(B.sync.pending(), 0);
}));

test('rinomina e spostamento di quaderno su A → su B cambiano title, nb e path con lo stesso id', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  A.local.rename('a1', 'Limiti notevoli', 'Analisi 2');
  await A.sync.run();
  await B.sync.run();
  const n = B.local.get('a1');
  assert.equal(n.title, 'Limiti notevoli');
  assert.equal(n.nb, 'Analisi 2');
  assert.equal(n.path, 'Analisi 2/Limiti notevoli.md');
  assert.equal(B.local.notes().length, 2);
}));

test('markDeleted su A → su B la nota va nel cestino; la riga è una lapide col body', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  A.sync.markDeleted('a1');
  A.local.remove('a1');
  assert.equal(A.sync.pending(), 1);
  await A.sync.run();
  assert.equal(row(srv, 'a1').deleted, true);
  assert.match(row(srv, 'a1').body, /testo limiti/);
  assert.equal(A.sync.pending(), 0);
  await B.sync.run();
  assert.equal(B.local.get('a1'), undefined);
  assert.deepEqual(B.local.trashed.map(n => n.id), ['a1']);
  // giri successivi: niente resurrezioni
  await A.sync.run();
  await B.sync.run();
  assert.equal(A.local.get('a1'), undefined);
  assert.equal(B.local.get('a1'), undefined);
}));

test('note mancanti senza markDeleted non diventano lapidi', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  // righe vecchie: la riga non rientra nella finestra di 60 s
  for (const r of rows(srv)) r.updated_at = '2026-01-01T00:00:00.000Z';
  A.state.lastPull = '2026-06-01T00:00:00.000Z';
  A.local.remove('a1');
  await A.sync.run();
  assert.equal(row(srv, 'a1').deleted, false);
  assert.equal(A.local.get('a1').text, 'testo limiti', 'A la riscarica');
}));

test('eliminata su A mentre B la modificava → la nota resta con il testo di B (B dopo A)', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  A.sync.markDeleted('a1');
  A.local.remove('a1');
  await A.sync.run();
  B.local.edit('a1', 'modifica di B');
  await B.sync.run();
  assert.equal(B.local.get('a1').text, 'modifica di B');
  assert.equal(row(srv, 'a1').deleted, false);
  assert.match(row(srv, 'a1').body, /modifica di B/);
  await A.sync.run();
  assert.equal(A.local.get('a1').text, 'modifica di B');
}));

test('eliminata su A mentre B la modificava → la nota resta con il testo di B (A dopo B)', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  A.sync.markDeleted('a1');
  A.local.remove('a1');
  B.local.edit('a1', 'modifica di B');
  await B.sync.run();
  await A.sync.run();
  assert.equal(A.local.get('a1').text, 'modifica di B');
  assert.equal(row(srv, 'a1').deleted, false);
  assert.equal(A.sync.pending(), 0);
}));

test('titolo doppio: la nota scaricata diventa "Limiti (2)" e il titolo arriva nel cloud', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, [{ id: 'b1', title: 'Limiti', nb: 'Analisi', text: 'i miei limiti' }]);
  const r = await B.sync.run();
  assert.equal(B.local.merges.length, 1);
  assert.deepEqual(B.local.merges[0].incoming.map(x => x.id).sort(), ['a1', 'a2']);
  assert.deepEqual(B.local.merges[0].outgoing.map(x => x.id), ['b1']);
  assert.equal(B.local.get('b1').title, 'Limiti');
  assert.equal(B.local.get('a1').title, 'Limiti (2)');
  assert.deepEqual(r.renamed, ['Limiti (2)']);
  assert.equal(row(srv, 'a1').title, 'Limiti (2)');
  assert.equal(row(srv, 'b1').title, 'Limiti');
  await A.sync.run();
  assert.equal(A.local.get('a1').title, 'Limiti (2)');
  assert.equal(A.local.get('b1').title, 'Limiti');
}));

test('riga con updated_at entro 60 s prima di lastPull viene applicata', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  const lp = Date.parse(B.state.lastPull);
  assert.ok(lp);
  const uid = B.supa.user().id;
  const at = new Date(lp - 30000).toISOString();
  srv.state.notes[uid + '/tardi'] = {
    user_id: uid, id: 'tardi', path: 'Tardi.md', nb: '', title: 'Tardi', body: 'title: Tardi\nnb: \n\narrivata tardi',
    created: at, modified: at, deleted: false, rev: 1, updated_at: at,
  };
  await B.sync.run();
  assert.equal(B.local.get('tardi').text, 'arrivata tardi');
  // idempotente: un altro giro non cambia nulla
  const again = await B.sync.run();
  assert.equal(again.pulled, 0);
  assert.equal(again.pushed, 0);
}));

test('prima unione rifiutata → nessuna scrittura remota né locale', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const before = JSON.stringify(srv.state.notes);
  const B = await device(srv, [{ id: 'b1', title: 'Mia', text: 'mia' }], { merge: false, notebooks: ['Q'] });
  const r = await B.sync.run();
  assert.equal(r.skipped, 'declined');
  assert.equal(JSON.stringify(srv.state.notes), before);
  assert.equal(Object.keys(srv.state.notebooks).filter(k => k.endsWith('/Q')).length, 0);
  assert.deepEqual(B.local.notes().map(n => n.id), ['b1']);
  assert.equal(B.local.trashed.length, 0);
  assert.equal(B.state.lastPull, null);
}));

test('immagini: A carica, B scarica; nome uguale con contenuto diverso → rinominata e riferimento aggiornato', () => withServer(async srv => {
  const A = await device(srv, [{ id: 'a1', title: 'Con figura', text: '<img data-src="allegati/x.png">' }],
    { files: { 'allegati/x.png': 'AAAA' } });
  await A.sync.run();
  const uid = A.supa.user().id;
  assert.equal(srv.state.objects[uid + '/allegati/x.png'].data.toString(), 'AAAA');
  const B = await device(srv, []);
  await B.sync.run();
  assert.equal(B.local.files.get('allegati/x.png').toString(), 'AAAA');

  // collisione: stesso nome, contenuto diverso
  A.local.add({ id: 'a2', title: 'Figura A', text: '<img data-src="allegati/y.png">' });
  A.local.files.set('allegati/y.png', Buffer.from('CC'));
  B.local.add({ id: 'b2', title: 'Figura B', text: '<img data-src="allegati/y.png">' });
  B.local.files.set('allegati/y.png', Buffer.from('BBBB'));
  await A.sync.run();
  await B.sync.run();
  const m = /data-src="(allegati\/y-[a-z0-9]{4}\.png)"/.exec(B.local.get('b2').text);
  assert.ok(m, 'riferimento aggiornato: ' + B.local.get('b2').text);
  const p2 = m[1];
  assert.equal(srv.state.objects[uid + '/' + p2].data.toString(), 'BBBB');
  assert.equal(srv.state.objects[uid + '/allegati/y.png'].data.toString(), 'CC');
  assert.match(row(srv, 'b2').body, new RegExp(p2.replace('.', '\\.')));
  assert.equal(B.local.files.get(p2).toString(), 'BBBB');
  assert.equal(B.local.files.get('allegati/y.png').toString(), 'CC', 'la figura di A scaricata su B');
  assert.match(B.local.get('a2').text, /allegati\/y\.png/);
  await A.sync.run();
  assert.equal(A.local.files.get(p2).toString(), 'BBBB');
}));

test('quaderni: creato e poi eliminato su A arriva su B', () => withServer(async srv => {
  const A = await device(srv, [], { notebooks: ['Vuoto'] });
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  assert.deepEqual(B.local.notebooks(), ['Vuoto']);
  A.sync.markNotebookDeleted('Vuoto');
  await A.local.removeNotebook('Vuoto');
  await A.sync.run();
  await B.sync.run();
  assert.deepEqual(B.local.notebooks(), []);
  await A.sync.run();
  assert.deepEqual(A.local.notebooks(), []);
}));

test('server fermo → run rifiuta con offline e pending() conta le note da inviare', async () => {
  const srv = await fake.start({ users: USERS });
  const A = await device(srv, TWO());
  await srv.stop();
  assert.equal(A.sync.pending(), 2);
  await assert.rejects(A.sync.run(), e => e.offline === true);
  assert.equal(A.sync.pending(), 2);
  A.sync.markDeleted('a1');
  A.local.remove('a1');
  assert.equal(A.sync.pending(), 2);
});

test('run concorrenti → un solo giro', () => withServer(async srv => {
  const A = await device(srv, TWO());
  const p1 = A.sync.run();
  const p2 = A.sync.run();
  assert.equal(p1, p2);
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.pushed, 2);
  assert.equal(r2, r1);
  assert.ok(rows(srv).every(x => x.rev === 1));
  const p3 = A.sync.run();
  assert.notEqual(p3, p1);
  await p3;
}));

test('local.busy() → giro saltato', () => withServer(async srv => {
  const A = await device(srv, TWO());
  A.local.ctl.busy = true;
  const r = await A.sync.run();
  assert.equal(r.skipped, 'busy');
  assert.equal(rows(srv).length, 0);
}));

// --- Regressioni dalla revisione ---

test('modifica locale durante la lettura remota: il testo locale resta, il remoto diventa copia di conflitto', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  A.local.edit('a1', 'versione A');
  await A.sync.run();
  const sel = B.supa.select;
  B.supa.select = async (t, since) => {
    const out = await sel(t, since);
    if (t === 'notes') B.local.edit('a1', 'scritta durante la lettura');
    return out;
  };
  const r = await B.sync.run();
  assert.equal(B.local.get('a1').text, 'scritta durante la lettura');
  assert.equal(B.local.byTitle('Limiti (conflitto 2026-12-09)').text, 'versione A');
  assert.deepEqual(r.conflicts, ['Limiti (conflitto 2026-12-09)']);
  assert.match(row(srv, 'a1').body, /scritta durante la lettura/);
}));

test('modifica locale durante la lettura con busy(): il giro si ferma senza toccare la nota', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  A.local.edit('a1', 'versione A');
  await A.sync.run();
  const sel = B.supa.select;
  B.supa.select = async (t, since) => {
    const out = await sel(t, since);
    if (t === 'notes') B.local.ctl.busy = true;
    return out;
  };
  const before = B.state.lastPull;
  const r = await B.sync.run();
  assert.equal(r.skipped, 'busy');
  assert.equal(B.local.get('a1').text, 'testo limiti');
  assert.equal(B.state.lastPull, before, 'lastPull non avanza');
  B.supa.select = sel;
  B.local.ctl.busy = false;
  await B.sync.run();
  assert.equal(B.local.get('a1').text, 'versione A');
}));

test('primo dispositivo con cloud vuoto: il secondo giro non è una prima unione', () => withServer(async srv => {
  const A = await device(srv, TWO().concat(SEEDS));
  await A.sync.run();
  assert.ok(A.state.lastPull, 'lastPull impostato dalle proprie scritture');
  const r = await A.sync.run();
  assert.equal(A.local.merges.length, 0);
  assert.equal(A.local.trashed.length, 0);
  assert.equal(r.pulled, 0);
  assert.equal(r.pushed, 0);
  assert.equal(A.local.notes().length, 4);
}));

test('spostamento in altro quaderno con testo identico arriva sull\'altro dispositivo', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  const body = A.local.note('a1').body;
  A.local.rename('a1', 'Limiti', 'Archivio');
  assert.equal(A.local.note('a1').body, body, 'il Markdown non cambia');
  assert.equal(A.sync.pending(), 1);
  await A.sync.run();
  assert.equal(row(srv, 'a1').nb, 'Archivio');
  await B.sync.run();
  assert.equal(B.local.get('a1').nb, 'Archivio');
  assert.equal(B.local.get('a1').path, 'Archivio/Limiti.md');
}));

test('lapide in conflitto: se apply fallisce la lapide resta in attesa', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  A.sync.markDeleted('a1');
  A.local.remove('a1');
  B.local.edit('a1', 'modifica di B');
  await B.sync.run();
  // A legge prima della modifica di B (finestra vuota), poi il push della lapide va in conflitto
  const sel = A.supa.select;
  A.supa.select = async () => [];
  const apply = A.local.apply;
  A.local.apply = async () => { throw new Error('disco pieno'); };
  await assert.rejects(A.sync.run(), /disco pieno/);
  assert.ok(A.state.delPending.a1, 'pending conservato');
  A.local.apply = apply;
  A.supa.select = sel;
  await A.sync.run();
  assert.equal(A.local.get('a1').text, 'modifica di B');
  assert.equal(A.state.delPending.a1, undefined);
}));

test('serializzazione locale diversa dalla riga: la nota scaricata e intatta non viene ricaricata né diventa conflitto', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  const B = await device(srv, [], { head: 'titolo: ' });
  await B.sync.run();
  assert.equal(row(srv, 'a1').rev, 1, 'B non ricarica la nota appena scaricata');
  assert.notEqual(B.local.note('a1').body, row(srv, 'a1').body, 'serializzazioni diverse');
  assert.equal(B.sync.pending(), 0, 'niente da inviare');
  const again = await B.sync.run();
  assert.equal(again.pushed, 0);
  assert.equal(row(srv, 'a1').rev, 1);
  // stato salvato e riletto (come dopo un ricaricamento): conta ancora come intatta
  const saved = JSON.parse(JSON.stringify(B.state));
  const B2 = { local: B.local, state: saved };
  B2.sync = createSync({ api: B.supa, local: B.local, state: saved, today: () => TODAY });
  assert.equal(B2.sync.pending(), 0);
  A.local.edit('a1', 'nuovo testo di A');
  await A.sync.run();
  const r = await B2.sync.run();
  assert.deepEqual(r.conflicts, []);
  assert.equal(B.local.get('a1').text, 'nuovo testo di A');
  assert.equal(B.local.notes().length, 2);
  assert.equal(row(srv, 'a1').rev, 2);
  // modifica vera su B dopo il ricaricamento: parte
  B.local.edit('a1', 'modifica di B');
  assert.equal(B2.sync.pending(), 1);
  await B2.sync.run();
  assert.match(row(srv, 'a1').body, /modifica di B/);
}));

test('stato vecchio senza lhash: continua a funzionare', () => withServer(async srv => {
  const A = await device(srv, TWO());
  await A.sync.run();
  for (const id of Object.keys(A.state.notes)) delete A.state.notes[id].lhash;
  assert.equal(A.sync.pending(), 0);
  A.local.edit('a1', 'x');
  assert.equal(A.sync.pending(), 1);
  await A.sync.run();
  assert.equal(row(srv, 'a1').rev, 2);
}));

test('onStart solo quando il giro parte davvero (non se busy)', () => withServer(async srv => {
  const A = await device(srv, TWO());
  A.local.ctl.busy = true;
  await A.sync.run();
  assert.equal(A.starts.length, 0);
  A.local.ctl.busy = false;
  await A.sync.run();
  assert.equal(A.starts.length, 1);
}));

test('quaderno eliminato altrove ma tenuto qui (cartella con altri file): non torna nel cloud', () => withServer(async srv => {
  const A = await device(srv, [], { notebooks: ['Fisica'] });
  await A.sync.run();
  const B = await device(srv, []);
  await B.sync.run();
  assert.deepEqual(B.local.notebooks(), ['Fisica']);
  B.local.ctl.keepNb = true;
  A.sync.markNotebookDeleted('Fisica');
  await A.local.removeNotebook('Fisica');
  await A.sync.run();
  await B.sync.run();
  assert.deepEqual(B.local.notebooks(), ['Fisica'], 'B tiene la cartella');
  // la lapide esce dalla finestra di lettura
  for (const r of Object.values(srv.state.notebooks)) r.updated_at = '2026-01-01T00:00:00.000Z';
  B.state.lastPull = '2026-06-01T00:00:00.000Z';
  await B.sync.run();
  const nb = Object.values(srv.state.notebooks).find(r => r.name === 'Fisica');
  assert.equal(nb.deleted, true, 'B non rimette il quaderno nel cloud');
  await A.sync.run();
  assert.deepEqual(A.local.notebooks(), []);
  // una nota nuova in quel quaderno su B lo riporta in vita
  B.local.add({ id: 'f1', title: 'Moto', nb: 'Fisica', text: 'x' });
  await B.sync.run();
  assert.equal(Object.values(srv.state.notebooks).find(r => r.name === 'Fisica').deleted, false);
}));
