'use strict';
// Motore di sincronizzazione nota per nota (spec §3).
// Puro: parla con il cloud tramite il client di supa.js (`api`) e con
// l'archivio locale tramite un adattatore (`local`). Browser: window.QSync.

const OVERLAP_MS = 60 * 1000;

// FNV-1a 32 bit sulle unità UTF-16, in base 36.
function hashText(s) {
  s = String(s == null ? '' : s);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

// Impronta concordata: percorso, quaderno e testo (il Markdown non contiene il quaderno).
// Vale sia per le note locali sia per le righe remote.
function hashNote(n) {
  return hashText((n.path || '') + '\n' + (n.nb || '') + '\n' + (n.body == null ? '' : n.body));
}

function toIso(v) {
  const d = new Date(v == null || v === '' ? Date.now() : v);
  return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function createSync(opts) {
  const api = opts.api;
  const local = opts.local;
  const save = opts.save || (() => {});
  const today = opts.today || (() => new Date().toISOString().slice(0, 10));
  const newId = opts.newId || (() => 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7));

  // Stato: lo stesso oggetto del chiamante, completato dove manca.
  const state = opts.state || {};
  if (state.lastPull === undefined) state.lastPull = null;
  state.notes = state.notes || {};
  state.delPending = state.delPending || {};
  state.nbKnown = state.nbKnown || [];
  state.nbDelPending = state.nbDelPending || {};
  state.images = state.images || {};
  // Quaderni eliminati altrove ma tenuti qui (removeNotebook → false): non si rimettono nel cloud
  state.nbKept = state.nbKept || {};

  let running = null;
  let cur = null; // risultato del giro in corso

  const persist = () => save(state);
  // Stato per nota: {rev, hash, lhash}. hash = impronta concordata (quella della riga);
  // lhash = impronta della stessa versione come la vede questo dispositivo (la sua
  // serializzazione può differire: fuso orario, nome del file). Gli stati salvati
  // prima di lhash non ce l'hanno: vale solo hash.
  const agreed = (st, h) => !!st && (h === st.hash || (st.lhash != null && h === st.lhash));
  const needsPush = n => !agreed(state.notes[n.id], hashNote(n));
  // Lettura fresca di una nota (mai una copia presa prima di un await).
  const freshNote = id => {
    if (state.delPending[id]) return undefined;
    return (typeof local.note === 'function' ? local.note(id) : local.notes().find(x => x.id === id)) || undefined;
  };
  const BUSY = { busyStop: true };
  // Prima di toccare l'archivio: se l'utente sta scrivendo, il giro si ferma.
  const guard = () => { if (local.busy()) throw BUSY; };
  const toPush = () => local.notes().filter(n => !state.delPending[n.id] && needsPush(n));

  function uniqueTitle(title, exceptId) {
    if (!local.titleTaken(title, exceptId)) return title;
    for (let n = 2; ; n++) {
      const t = title + ' (' + n + ')';
      if (!local.titleTaken(t, exceptId)) return t;
    }
  }

  function withSuffix(p) {
    const slash = p.lastIndexOf('/');
    const dot = p.lastIndexOf('.');
    const cut = dot > slash + 1 ? dot : p.length;
    return p.slice(0, cut) + '-' + Math.random().toString(36).slice(2, 6).padEnd(4, '0') + p.slice(cut);
  }

  // Applica una riga remota con titolo de-duplicato e restituisce lo stato concordato.
  // lhash solo se la nota è proprio la riga applicata: non con un titolo cambiato (va
  // caricato) né se nel frattempo è stata modificata (la data di modifica non è quella della riga).
  async function applyRow(r) {
    guard();
    const title = uniqueTitle(r.title, r.id);
    if (title !== r.title) cur.renamed.push(title);
    await local.apply(r, title !== r.title ? { title } : {});
    cur.applied.add(r.id);
    cur.pulled++;
    const st = { rev: r.rev, hash: hashNote(r) };
    const l = title === r.title ? freshNote(r.id) : undefined;
    if (l && toIso(l.modified) === toIso(r.modified)) {
      const lh = hashNote(l);
      if (lh !== st.hash) st.lhash = lh;
    }
    return st;
  }

  // Passo 4 per una riga. La nota locale si rilegge qui, subito prima di decidere.
  // Restituisce 'applied' | 'trashed' | 'conflict' | 'none'.
  async function pullRow(r) {
    const st = state.notes[r.id];
    const l = freshNote(r.id);
    const rh = hashNote(r);
    if (!l) {
      if (r.deleted) {
        delete state.delPending[r.id];
        state.notes[r.id] = { rev: r.rev, hash: null };
        return 'none';
      }
      // Remoto invariato dall'ultima versione concordata: la lapide partirà al push.
      if (state.delPending[r.id] && st && r.rev === st.rev) return 'none';
      const nst = await applyRow(r); // nota nuova, riscaricata o resuscitata
      delete state.delPending[r.id];
      state.notes[r.id] = nst;
      return 'applied';
    }
    const h = hashNote(l);
    if (agreed(st, h)) { // nessuna modifica locale
      if (r.rev === st.rev) return 'none';
      if (r.deleted) {
        guard();
        await local.trash(r.id);
        state.notes[r.id] = { rev: r.rev, hash: null };
        cur.pulled++;
        return 'trashed';
      }
      state.notes[r.id] = await applyRow(r);
      return 'applied';
    }
    // Modificata in locale (o mai concordata)
    if (st && r.rev === st.rev) return 'none'; // il remoto non è cambiato: si caricherà
    if (h === rh) { state.notes[r.id] = { rev: r.rev, hash: h }; return 'none'; }
    if (r.deleted) { state.notes[r.id] = { rev: r.rev, hash: null }; return 'none'; } // vince la locale
    guard();
    const id = newId();
    const title = uniqueTitle(r.title + ' (conflitto ' + today() + ')', id);
    await local.apply(r, { id, title });
    cur.applied.add(id);
    cur.conflicts.push(title);
    cur.pulled++;
    state.notes[r.id] = { rev: r.rev, hash: null };
    return 'conflict';
  }

  // Carica le immagini non ancora nel bucket; rinomina in caso di collisione.
  async function uploadImages(n) {
    for (const p of n.images || []) {
      if (state.images[p]) continue;
      if (!(await local.hasImage(p))) continue;
      const blob = await local.readImage(p);
      let target = p;
      let done = false;
      for (let i = 0; i < 5 && !done; i++) {
        if ((await api.upload(target, blob, blob.type || undefined)) === 'ok') done = true;
        else if ((await api.size(target)) === blob.size) done = true; // già lì, stessa immagine
        else target = withSuffix(p);
      }
      if (!done) continue;
      if (target !== p) await local.renameImage(p, target);
      state.images[target] = true;
    }
  }

  const pushArgs = (n, base, deleted) => ({
    p_id: n.id, p_base_rev: base, p_path: n.path, p_nb: n.nb || '', p_title: n.title,
    p_body: n.body, p_created: toIso(n.created), p_modified: toIso(n.modified), p_deleted: !!deleted,
  });

  async function pushNote(id) {
    let n = freshNote(id);
    if (!n || !needsPush(n)) return;
    await uploadImages(n);
    for (let attempt = 0; attempt < 2; attempt++) {
      n = freshNote(id); // la rinomina di un'immagine o l'utente possono averla cambiata
      if (!n) return;
      const st = state.notes[id];
      const r = await api.rpc('push_note', pushArgs(n, st ? st.rev : 0, false));
      if (r && r.ok) {
        state.notes[id] = { rev: r.row.rev, hash: hashNote(n) };
        cur.pushed++;
        cur.pushTs.push(r.row.updated_at);
        return;
      }
      if (!r || !r.row) { delete state.notes[id]; continue; } // sparita dal cloud: si ricrea
      await pullRow(r.row);
      const st2 = state.notes[id];
      const now = freshNote(id);
      if (!now || agreed(st2, hashNote(now))) return; // concordata
    }
  }

  async function pushTombstones(rowById) {
    for (const id of Object.keys(state.delPending)) {
      const st = state.notes[id];
      const snap = typeof state.delPending[id] === 'object' ? state.delPending[id] : rowById.get(id);
      if (!st || !snap) { delete state.delPending[id]; continue; } // mai arrivata nel cloud
      const r = await api.rpc('push_note', pushArgs(Object.assign({}, snap, { id }), st.rev, true));
      if (r && r.ok) {
        state.notes[id] = { rev: r.row.rev, hash: null };
        cur.pushed++;
        cur.pushTs.push(r.row.updated_at);
      } else if (!r || !r.row) {
        delete state.notes[id];
      } else if (r.row.deleted) {
        state.notes[id] = { rev: r.row.rev, hash: null };
      } else {
        // Il remoto è cambiato dopo l'ultima versione concordata: la nota resuscita
        state.notes[id] = await applyRow(r.row);
      }
      delete state.delPending[id];
    }
  }

  async function syncNotebooks(nbRows) {
    const have = new Set(local.notebooks());
    const known = new Set(state.nbKnown);
    const used = new Set(local.notes().map(n => n.nb || ''));
    for (const r of nbRows) {
      if (!r.name) continue;
      if (r.deleted) {
        known.delete(r.name);
        if (have.has(r.name) && !used.has(r.name) && !state.nbDelPending[r.name]) {
          if ((await local.removeNotebook(r.name)) === false) state.nbKept[r.name] = true;
          have.delete(r.name);
        }
      } else if (!state.nbDelPending[r.name]) {
        delete state.nbKept[r.name];
        if (!have.has(r.name)) { await local.addNotebook(r.name); have.add(r.name); }
        known.add(r.name);
      }
    }
    for (const name of have) {
      if (!name || known.has(name) || state.nbDelPending[name]) continue;
      if (state.nbKept[name]) {
        if (!used.has(name)) continue;
        delete state.nbKept[name]; // una nota lo usa di nuovo: torna nel cloud
      }
      await api.upsert('notebooks', { name, deleted: false });
      known.add(name);
      state.nbKnown = [...known];
    }
    for (const name of Object.keys(state.nbDelPending)) {
      await api.upsert('notebooks', { name, deleted: true });
      known.delete(name);
      delete state.nbDelPending[name];
      state.nbKnown = [...known];
    }
    state.nbKnown = [...known];
  }

  async function downloadImages() {
    if (!cur.applied.size) return;
    const seen = new Set();
    for (const n of local.notes()) {
      if (!cur.applied.has(n.id)) continue;
      for (const p of n.images || []) {
        if (seen.has(p)) continue;
        seen.add(p);
        if (await local.hasImage(p)) continue;
        let blob;
        try { blob = await api.download(p); } catch (e) {
          if (e && (e.offline || e.auth)) throw e;
          continue; // non nel bucket: si salta
        }
        state.images[p] = true;
        if (!(await local.writeImage(p, blob))) return; // archivio senza file: URL firmati
      }
    }
  }

  const isPresent = () => {
    const set = new Set();
    for (const n of local.notes()) if (!state.delPending[n.id]) set.add(n.id);
    return set;
  };
  const later = (a, b) => !a || (b && Date.parse(b) > Date.parse(a)) ? b : a;

  async function go() {
    let present = isPresent();

    // Passo 2: lettura con sovrapposizione
    let since = state.lastPull ? new Date(Date.parse(state.lastPull) - OVERLAP_MS).toISOString() : null;
    const nbSince = since;
    // Note concordate e sparite in locale senza markDeleted (o lapidi senza testo): serve tutto
    const missing = id => state.notes[id].hash !== null && !present.has(id) && !state.delPending[id];
    const full = since && (Object.keys(state.notes).some(missing) ||
      Object.keys(state.delPending).some(id => state.delPending[id] === true && state.notes[id]));
    if (full) since = null;
    const selectStart = Date.now();
    const rows = await api.select('notes', since);
    const nbRows = await api.select('notebooks', nbSince);

    // Passo 3: prima unione (archivio mai sincronizzato). Note rilette dopo la lettura remota.
    if (!state.lastPull && !Object.keys(state.notes).length) {
      const live = rows.filter(r => !r.deleted);
      const notesNow = local.notes().filter(n => !state.delPending[n.id]);
      if (live.length && notesNow.length) {
        if (notesNow.some(n => !n.untouchedSeed)) {
          const remoteIds = new Set(rows.map(r => r.id));
          const ids = new Set(notesNow.map(n => n.id));
          const ok = await local.confirmMerge({
            incoming: live.filter(r => !ids.has(r.id)),
            outgoing: notesNow.filter(n => !remoteIds.has(n.id)),
          });
          if (!ok) return Object.assign(result(), { skipped: 'declined' });
        } else {
          for (const n of notesNow) {
            guard();
            const f = freshNote(n.id);
            if (f && f.untouchedSeed) await local.trash(n.id);
          }
        }
      }
    }

    // Immagini delle note da caricare, prima di applicare quelle remote:
    // così una rinomina per collisione non tocca le note appena scaricate.
    for (const n of toPush()) await uploadImages(n);
    await persist();

    // Passo 4: righe remote. Prima le note già presenti (rinomine comprese), poi
    // quelle nuove: così il controllo dei titoli doppi vede i titoli aggiornati.
    present = isPresent();
    const rowById = new Map();
    let maxTs = state.lastPull;
    const ordered = rows.filter(r => present.has(r.id)).concat(rows.filter(r => !present.has(r.id)));
    for (const r of ordered) {
      rowById.set(r.id, r);
      await pullRow(r);
      maxTs = later(maxTs, r.updated_at);
    }
    for (const r of nbRows) maxTs = later(maxTs, r.updated_at);
    if (since === null && state.lastPull) {
      // Lettura completa: le note concordate assenti dal cloud non sono più concordate
      present = isPresent();
      for (const id of Object.keys(state.notes)) if (missing(id) && !rowById.has(id)) delete state.notes[id];
    }
    state.lastPull = maxTs || null;
    await persist();

    // Passo 5: push (le copie di conflitto nate qui partono nel passaggio successivo)
    const tried = new Set();
    for (let pass = 0; pass < 3; pass++) {
      const ids = toPush().map(n => n.id).filter(id => !tried.has(id));
      if (!ids.length) break;
      for (const id of ids) { tried.add(id); await pushNote(id); }
    }
    await pushTombstones(rowById);
    // lastPull avanza anche con le proprie scritture (cloud vuoto al primo giro),
    // arretrato del tempo trascorso dalla lettura: le righe altrui scritte nel
    // frattempo restano nella finestra.
    for (const ts of cur.pushTs) {
      const safe = Date.parse(ts) - (Date.now() - selectStart);
      if (Number.isFinite(safe)) maxTs = later(maxTs, new Date(safe).toISOString());
    }
    state.lastPull = maxTs || null;
    await persist();

    // Passo 6: quaderni
    await syncNotebooks(nbRows);
    await persist();

    // Passo 7: immagini delle note scaricate
    await downloadImages();
    await persist();
    return result();
  }

  function result() {
    return { pulled: cur.pulled, pushed: cur.pushed, conflicts: cur.conflicts.slice(), renamed: cur.renamed.slice() };
  }

  function run() {
    if (running) return running;
    if (local.busy()) return Promise.resolve({ pulled: 0, pushed: 0, conflicts: [], renamed: [], skipped: 'busy' });
    if (opts.onStart) { try { opts.onStart(); } catch (_) { /* solo avviso */ } }
    cur = { pulled: 0, pushed: 0, conflicts: [], renamed: [], applied: new Set(), pushTs: [] };
    running = (async () => {
      try {
        return await go();
      } catch (e) {
        try { await persist(); } catch (_) { /* resta l'errore originale */ }
        if (e === BUSY) return Object.assign(result(), { skipped: 'busy' }); // riprova al prossimo giro
        throw e;
      }
    })().finally(() => { running = null; });
    return running;
  }

  return {
    run,
    // Da chiamare prima di togliere la nota dall'archivio locale: la lapide porta il suo testo.
    markDeleted(id) {
      const n = local.notes().find(x => x.id === id);
      state.delPending[id] = n
        ? { path: n.path, nb: n.nb || '', title: n.title, body: n.body, created: n.created, modified: n.modified }
        : true;
      return persist();
    },
    markNotebookDeleted(name) {
      state.nbDelPending[name] = true;
      delete state.nbKept[name];
      return persist();
    },
    pending() {
      return local.notes().filter(n => !state.delPending[n.id] && needsPush(n)).length +
        Object.keys(state.delPending).length;
    },
  };
}

if (typeof module !== 'undefined') module.exports = { createSync, hashText }; else window.QSync = { createSync, hashText };
