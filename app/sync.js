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

  let running = null;
  let cur = null; // risultato del giro in corso

  const persist = () => save(state);
  const needsPush = n => {
    const st = state.notes[n.id];
    return !st || hashText(n.body) !== st.hash;
  };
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

  // Applica una riga remota con titolo de-duplicato.
  async function applyRow(r) {
    const title = uniqueTitle(r.title, r.id);
    if (title !== r.title) cur.renamed.push(title);
    await local.apply(r, title !== r.title ? { title } : {});
    cur.applied.add(r.id);
    cur.pulled++;
  }

  // Passo 4 per una riga. `l` è la nota locale (o undefined).
  // Restituisce 'applied' | 'trashed' | altro.
  async function pullRow(r, l) {
    const st = state.notes[r.id];
    if (!l) {
      if (r.deleted) {
        delete state.delPending[r.id];
        state.notes[r.id] = { rev: r.rev, hash: null };
        return 'none';
      }
      if (state.delPending[r.id]) {
        // Remoto invariato dall'ultima versione concordata: la lapide partirà al push.
        if (st && r.rev === st.rev) return 'none';
        delete state.delPending[r.id]; // remoto cambiato: la nota resuscita
      }
      await applyRow(r);
      state.notes[r.id] = { rev: r.rev, hash: hashText(r.body) };
      return 'applied';
    }
    const h = hashText(l.body);
    if (st && h === st.hash) { // nessuna modifica locale
      if (r.rev === st.rev) return 'none';
      if (r.deleted) {
        await local.trash(r.id);
        state.notes[r.id] = { rev: r.rev, hash: null };
        cur.pulled++;
        return 'trashed';
      }
      await applyRow(r);
      state.notes[r.id] = { rev: r.rev, hash: hashText(r.body) };
      return 'applied';
    }
    // Modificata in locale (o mai concordata)
    if (st && r.rev === st.rev) return 'none'; // il remoto non è cambiato: si caricherà
    if (l.body === r.body) { state.notes[r.id] = { rev: r.rev, hash: h }; return 'none'; }
    if (r.deleted) { state.notes[r.id] = { rev: r.rev, hash: null }; return 'none'; } // vince la locale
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
    let n = local.notes().find(x => x.id === id);
    if (!n || state.delPending[id] || !needsPush(n)) return;
    await uploadImages(n);
    n = local.notes().find(x => x.id === id) || n; // la rinomina di un'immagine cambia il testo
    for (let attempt = 0; attempt < 2; attempt++) {
      const st = state.notes[id];
      const r = await api.rpc('push_note', pushArgs(n, st ? st.rev : 0, false));
      if (r && r.ok) {
        state.notes[id] = { rev: r.row.rev, hash: hashText(n.body) };
        cur.pushed++;
        return;
      }
      if (!r || !r.row) { delete state.notes[id]; continue; } // sparita dal cloud: si ricrea
      await pullRow(r.row, n);
      const st2 = state.notes[id];
      if (st2 && st2.hash === hashText(n.body)) return; // stesso testo: concordata
    }
  }

  async function pushTombstones(rowById) {
    for (const id of Object.keys(state.delPending)) {
      const st = state.notes[id];
      const snap = typeof state.delPending[id] === 'object' ? state.delPending[id] : rowById.get(id);
      if (!st || !snap) { delete state.delPending[id]; continue; } // mai arrivata nel cloud
      const r = await api.rpc('push_note', pushArgs(Object.assign({}, snap, { id }), st.rev, true));
      delete state.delPending[id];
      if (r && r.ok) { state.notes[id] = { rev: r.row.rev, hash: null }; cur.pushed++; continue; }
      if (!r || !r.row) { delete state.notes[id]; continue; }
      if (r.row.deleted) { state.notes[id] = { rev: r.row.rev, hash: null }; continue; }
      // Il remoto è cambiato dopo l'ultima versione concordata: la nota resuscita
      await applyRow(r.row);
      state.notes[id] = { rev: r.row.rev, hash: hashText(r.row.body) };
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
          await local.removeNotebook(r.name);
          have.delete(r.name);
        }
      } else if (!state.nbDelPending[r.name]) {
        if (!have.has(r.name)) { await local.addNotebook(r.name); have.add(r.name); }
        known.add(r.name);
      }
    }
    for (const name of have) {
      if (!name || known.has(name) || state.nbDelPending[name]) continue;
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

  async function go() {
    const notesNow = local.notes();
    const present = new Map();
    for (const n of notesNow) if (!state.delPending[n.id]) present.set(n.id, n);

    // Passo 2: lettura con sovrapposizione
    let since = state.lastPull ? new Date(Date.parse(state.lastPull) - OVERLAP_MS).toISOString() : null;
    const nbSince = since;
    // Note concordate e sparite in locale senza markDeleted (o lapidi senza testo): serve tutto
    const missing = id => state.notes[id].hash !== null && !present.has(id) && !state.delPending[id];
    const full = since && (Object.keys(state.notes).some(missing) ||
      Object.keys(state.delPending).some(id => state.delPending[id] === true && state.notes[id]));
    if (full) since = null;
    const rows = await api.select('notes', since);
    const nbRows = await api.select('notebooks', nbSince);

    // Passo 3: prima unione
    if (!state.lastPull) {
      const live = rows.filter(r => !r.deleted);
      if (live.length && notesNow.length) {
        if (notesNow.some(n => !n.untouchedSeed)) {
          const remoteIds = new Set(rows.map(r => r.id));
          const ok = await local.confirmMerge({
            incoming: live.filter(r => !present.has(r.id)),
            outgoing: notesNow.filter(n => !remoteIds.has(n.id)),
          });
          if (!ok) return Object.assign(result(), { skipped: 'declined' });
        } else {
          for (const n of notesNow) { await local.trash(n.id); present.delete(n.id); }
        }
      }
    }

    // Immagini delle note da caricare, prima di applicare quelle remote:
    // così una rinomina per collisione non tocca le note appena scaricate.
    for (const n of toPush()) await uploadImages(n);
    await persist();

    // Passo 4: righe remote
    const rowById = new Map();
    let maxTs = state.lastPull;
    // Prima le note già presenti (rinomine comprese), poi quelle nuove: così il
    // controllo dei titoli doppi vede i titoli già aggiornati.
    const ordered = rows.filter(r => present.has(r.id)).concat(rows.filter(r => !present.has(r.id)));
    for (const r of ordered) {
      rowById.set(r.id, r);
      const what = await pullRow(r, present.get(r.id));
      if (what === 'applied') present.set(r.id, { id: r.id });
      else if (what === 'trashed') present.delete(r.id);
      if (!maxTs || Date.parse(r.updated_at) > Date.parse(maxTs)) maxTs = r.updated_at;
    }
    for (const r of nbRows) if (!maxTs || Date.parse(r.updated_at) > Date.parse(maxTs)) maxTs = r.updated_at;
    if (since === null && state.lastPull) {
      // Lettura completa: le note concordate assenti dal cloud non sono più concordate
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
    cur = { pulled: 0, pushed: 0, conflicts: [], renamed: [], applied: new Set() };
    running = (async () => {
      try {
        return await go();
      } catch (e) {
        try { await persist(); } catch (_) { /* resta l'errore originale */ }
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
      return persist();
    },
    pending() {
      return local.notes().filter(n => !state.delPending[n.id] && needsPush(n)).length +
        Object.keys(state.delPending).length;
    },
  };
}

if (typeof module !== 'undefined') module.exports = { createSync, hashText }; else window.QSync = { createSync, hashText };
