# Sincronizzazione nel cloud (Quaderno 1.5) – Piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quaderno 1.5.0 sincronizza note, quaderni e immagini con il progetto Supabase "personali" di Gabriele, su desktop e web, senza mai perdere testo. In più, un kit privato `supabase-personali` con SQL, sveglia e backup.

**Architecture:**
- Due nuovi file caricati da `app/index.html` prima dello script principale:
  - `app/supa.js`: client HTTP minimale per Auth, PostgREST e Storage, basato su `fetch`;
  - `app/sync.js`: motore di sincronizzazione puro, che parla con l'archivio locale tramite un adattatore.
- Entrambi funzionano sia nel browser (`window.Supa`, `window.QSync`) sia in Node (`module.exports`) per i test.
- `index.html` fornisce l'adattatore sopra `db.notes` e `backend`, gli inneschi, l'interfaccia (indicatore, finestra *Cloud…*) e il salvataggio dello stato.
- Electron aggiunge l'IPC per il token cifrato (`safeStorage`) e per lo stato di sincronizzazione.

**Tech Stack:** JS senza framework, Electron 45, Postgres 16 locale (per i test SQL), Node 22 `node:test`, Playwright (preinstallato), GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-09-sincronizzazione-cloud-design.md`

## Global Constraints
- Nessun dato del progetto di Gabriele (URL, chiavi, email) nel repository `izy-notebook` né nella build.
- Senza configurazione cloud l'app non fa **nessuna** richiesta di rete.
- Nessuna dipendenza a runtime da CDN o npm: `supa.js` e `sync.js` sono file nostri in `app/`.
- Schema Postgres `quaderno`, bucket privato `quaderno`, percorso degli oggetti `{user_id}/{percorso relativo}`.
- La password non viene mai salvata. Il refresh token va cifrato con `safeStorage` sul desktop; sul web sta in `localStorage['quaderno.cloud']`.
- Titolo della copia di conflitto: `"<Titolo> (conflitto AAAA-MM-GG)"`. Suffisso per i titoli doppi: `" (2)"`, `" (3)"`, …
- Giri di sincronizzazione:
  - all'accesso e all'avvio;
  - 3 s dopo l'ultimo salvataggio;
  - ogni 60 s con la finestra visibile;
  - su `online` e `focus`;
  - mai due insieme;
  - mai con una finestra modale aperta o una scrittura in corso.
- Lettura con sovrapposizione: `updated_at > lastPull − 60 s`. L'elaborazione è idempotente.
- Avviso sullo spazio Storage oltre 800 MB.
- Versione `1.5.0`. Testi dell'interfaccia in italiano.

## Review Focus
- **Cambio di cartella di lavoro, o passaggio da memoria del browser a cartella:** nessuna lapide inviata e unione con conferma. Test: `sync.test.js › note mancanti senza markDeleted non diventano lapidi` (Task 3) e scenario e2e `cambio archivio` (Task 4).
- **Due scritture concorrenti nel cloud con `updated_at` fuori ordine:** la riga non va persa. Test: `sync.test.js › riga con updated_at entro 60 s prima di lastPull viene applicata` (Task 3).
- **Token scaduto durante l'uso:** il client rinnova e ripete la richiesta una volta; l'utente non vede errori. Test: `supa.test.js › 401 rinnova il token e ripete` (Task 2).
- **Nota aperta nell'editor quando arriva una versione remota:**
  - senza modifiche locali → l'editor si aggiorna;
  - con modifiche non ancora salvate → l'editor non viene toccato e la versione remota diventa copia di conflitto.

  Test: e2e `nota aperta` (Task 4).
- **Risposte di Supabase reale diverse dal finto** (duplicato nello Storage restituito come HTTP 400 con `statusCode:"409"` oppure come 409): sono gestite entrambe. Test: `supa.test.js › upload duplicato 400/409` (Task 2).

---

### Task 1: SQL di Quaderno e test su Postgres locale

**Files:**
- Create: `supabase/quaderno.sql`, `tests/sql/stubs.sql`, `tests/sql/quaderno.test.sql`, `tests/sql/run.sh`

**Interfaces:**
- Produces (SQL):
  - tabelle `quaderno.notes(user_id uuid, id text, path text, nb text, title text, body text, created timestamptz, modified timestamptz, deleted boolean, rev bigint, updated_at timestamptz, pk(user_id,id))` e `quaderno.notebooks(user_id uuid, name text, deleted boolean, updated_at timestamptz, pk(user_id,name))`;
  - `quaderno.push_note(p_id text, p_base_rev bigint, p_path text, p_nb text, p_title text, p_body text, p_created timestamptz, p_modified timestamptz, p_deleted boolean) returns jsonb` → `{"ok":true,"row":{…}}` oppure `{"conflict":true,"row":{…}|null}`;
  - `quaderno.storage_usage() returns bigint`;
  - `public.ping() returns timestamptz`, eseguibile da `anon`.

Regole:
- **Trigger `quaderno.touch`** (before insert/update): `updated_at = clock_timestamp()`; `rev` = 1 in insert, `old.rev + 1` in update.
- **`push_note`**, `security invoker`:
  - `p_base_rev = 0` significa "mi aspetto che non esista";
  - riga assente con base 0 → insert;
  - `rev = p_base_rev` → update;
  - altrimenti → conflitto, con la riga attuale.
- **RLS su entrambe le tabelle:** `user_id = auth.uid()` per select, insert e update (`with check`). Grant a `authenticated` di select, insert e update; nessun grant a `anon`; nessuna delete.
- **Bucket `quaderno`** privato (`on conflict do nothing`). Policy select e insert su `storage.objects` per `authenticated` con `bucket_id='quaderno' and (storage.foldername(name))[1] = auth.uid()::text`; nessuna update o delete.
- **`storage_usage`:** somma `(metadata->>'size')::bigint` degli oggetti visibili del bucket.
- **Idempotenza:** `quaderno.sql` si può rieseguire senza errori (`if not exists`, `create or replace`, `drop policy if exists`).
- **Stub locali** (`stubs.sql`):
  - ruoli `anon` e `authenticated`;
  - `auth.users(id uuid pk)`;
  - `auth.uid()` = `nullif(current_setting('request.jwt.claim.sub', true), '')::uuid`;
  - `storage.buckets(id,name,public)` e `storage.objects(id, bucket_id, name, owner uuid, metadata jsonb)` con RLS attiva;
  - `storage.foldername(text) returns text[]`.

- [ ] **Step 1: scrivi i test in `tests/sql/quaderno.test.sql`.** Usa blocchi `do $$ … assert …; $$` e `set role authenticated` + `set request.jwt.claim.sub = '<uuid>'`. Asserzioni:
  - push nuova (base 0) → `ok`, `rev=1`;
  - push con base 1 → `rev=2` e `updated_at` cresce;
  - push con base 1 di nuovo → `conflict`, `row.rev=2`;
  - push base 0 su id esistente → `conflict`;
  - utente B non vede la riga di A, e il suo `push_note` sullo stesso id crea una riga sua separata;
  - `anon` riceve errore di permesso su `select` da `quaderno.notes`;
  - `anon` può chiamare `public.ping()`;
  - insert in `storage.objects` con prefisso di un altro utente → errore RLS; con il proprio → ok;
  - `storage_usage()` = somma delle sole sue dimensioni;
  - rieseguire `quaderno.sql` non dà errori.
- [ ] **Step 2: scrivi `tests/sql/run.sh`.** Crea un cluster temporaneo (`/usr/lib/postgresql/16/bin/initdb` in `mktemp -d`, eseguito come utente `postgres` se si è root, porta 54329), carica `stubs.sql`, `supabase/quaderno.sql`, `tests/sql/quaderno.test.sql` con `psql -v ON_ERROR_STOP=1`, ferma il cluster ed esce con il codice di psql. Esegui `bash tests/sql/run.sh` → deve FALLIRE (manca `supabase/quaderno.sql`).
- [ ] **Step 3: scrivi `supabase/quaderno.sql`** secondo le regole sopra, con commenti in italiano in testa che spiegano dove incollarlo (*SQL Editor*) e il passo *Exposed schemas*.
- [ ] **Step 4: verifica.** `bash tests/sql/run.sh` → exit 0, nessun `ERROR`.
- [ ] **Step 5: commit.** `git add supabase tests/sql && git commit -m "SQL di Quaderno per Supabase (schema quaderno, RLS, push_note, Storage) con test"`

### Task 2: Finto Supabase e client `supa.js`

**Files:**
- Create: `tests/fake-supabase.js`, `app/supa.js`, `tests/supa.test.js`
- Modify: `package.json` (script `"test": "node --test tests/ && bash tests/sql/run.sh"`)

**Interfaces:**
- Produces `tests/fake-supabase.js`:
  - `start({users:[{email,password}]}) → Promise<{url, key, stop(), state, setDuplicateStyle('400'|'409'), expireTokens()}>`;
  - server HTTP su porta libera, CORS aperto (anche preflight `OPTIONS`), dati in memoria, stessa semantica di `push_note` (Task 1) e `updated_at` crescente;
  - endpoint:
    - `POST /auth/v1/token?grant_type=password|refresh_token`, `POST /auth/v1/logout`;
    - `GET /rest/v1/notes|notebooks?select=*&updated_at=gt.<iso>&order=updated_at.asc` (richiede `Accept-Profile: quaderno`);
    - `POST /rest/v1/notebooks` (upsert, header `Prefer: resolution=merge-duplicates`);
    - `POST /rest/v1/rpc/push_note|storage_usage` (`Content-Profile: quaderno`);
    - `POST /storage/v1/object/quaderno/<path>` (con `x-upsert: false`: duplicato secondo lo stile impostato);
    - `HEAD` e `GET /storage/v1/object/authenticated/quaderno/<path>`;
    - `POST /storage/v1/object/sign/quaderno/<path>` → `{signedURL:"/object/sign/quaderno/<path>?token=…"}`;
    - `GET /storage/v1/object/sign/...`;
  - token non validi o scaduti → 401; ogni richiesta autenticata controlla l'header `apikey`.
- Produces `app/supa.js`: `createSupa({url, key, session = null, onSession = s => {}, fetch = globalThis.fetch})` → oggetto con:
  - `user() → {id, email} | null`
  - `signIn(email, password) → Promise<{id,email}>` (errore con messaggio italiano "Email o password errate" sul 400)
  - `signOut() → Promise<void>`
  - `select(table, since /* iso|null */) → Promise<Row[]>` (ordinate per `updated_at`)
  - `rpc(fn, args) → Promise<any>`
  - `upsert(table, row) → Promise<void>`
  - `upload(path, blob, type) → Promise<'ok'|'exists'>`
  - `size(path) → Promise<number|null>`
  - `download(path) → Promise<Blob>`
  - `signedUrl(path, secs = 3600) → Promise<string>`

  Altre regole:
  - Tutti i percorsi Storage passati al client sono relativi all'utente: il client antepone `user().id + '/'`.
  - Errore di rete → `Error` con `.offline = true`.
  - Su 401 rinnova una volta con il refresh token, chiama `onSession(nuovaSessione)` e ripete la richiesta. Se il rinnovo fallisce, chiama `onSession(null)` ed emette un errore con `.auth = true`.
  - `session` ha la forma `{access_token, refresh_token, expires_at, user:{id,email}}`.
  - In fondo al file: `if (typeof module !== 'undefined') module.exports = {createSupa}; else window.Supa = {createSupa};`

- [ ] **Step 1: test in `tests/supa.test.js`** (`node:test`, contro `start()`):
  - `signIn` giusto → `user().email`; sbagliato → rifiuta con "Email o password errate";
  - `rpc('push_note', …)` poi `select('notes', null)` restituisce la riga con `rev:1`;
  - `select` con `since` filtra;
  - **401 rinnova il token e ripete**: dopo `expireTokens()` una `select` riesce e `onSession` viene chiamato con un nuovo access token;
  - **upload duplicato 400/409**: con entrambi gli stili il secondo `upload` dello stesso percorso restituisce `'exists'`;
  - `size` dopo l'upload = byte caricati; percorso assente → `null`;
  - `signedUrl` restituisce un URL assoluto scaricabile senza header;
  - server fermato → l'errore ha `offline === true`.
- [ ] **Step 2: esegui** `node --test tests/supa.test.js` → FAIL (`createSupa` non esiste).
- [ ] **Step 3: implementa** `tests/fake-supabase.js` e `app/supa.js`.
- [ ] **Step 4: esegui** `node --test tests/supa.test.js` → PASS.
- [ ] **Step 5: commit.** "Client Supabase minimale (supa.js) e finto Supabase per i test"

### Task 3: Motore di sincronizzazione `sync.js`

**Files:**
- Create: `app/sync.js`, `tests/sync.test.js`

**Interfaces:**
- Consumes: il client di Task 2, cioè `select`, `rpc('push_note')`, `upsert('notebooks')`, `upload`, `size`, `download`.
- Produces: `createSync({api, local, state, save, today = () => new Date().toISOString().slice(0,10), newId = () => 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)})` → `{run() → Promise<Result>, markDeleted(id), markNotebookDeleted(name), pending() → number}`.
  - `Result = {pulled, pushed, conflicts:[title], renamed:[title], skipped?:'busy'|'declined'}`.
  - `hashText(s) → string` (FNV-1a 32 bit, base 36), esportato.
  - **`state`** (oggetto che il chiamante carica e salva con `save(state)`):

    ```
    {lastPull: iso|null,
     notes: {[id]: {rev, hash|null}},
     delPending: {[id]: true},
     nbKnown: [name],
     nbDelPending: {[name]: true},
     images: {[path]: true}}
    ```
  - **`local`** (adattatore, implementato in Task 4):
    - `notes() → [{id, title, nb, path, body, created, modified, untouchedSeed:boolean, images:[relPath]}]`
    - `apply(row, {id?, title?}) → Promise<void>`: crea o sovrascrive la nota dal Markdown `row.body`, con id e titolo eventualmente sostituiti; segue `path`/`nb`.
    - `trash(id) → Promise<void>`: cestino locale, senza lapide.
    - `notebooks() → [name]`, `addNotebook(name)`, `removeNotebook(name)`
    - `titleTaken(title, exceptId) → boolean`
    - `hasImage(p) → Promise<boolean>`, `readImage(p) → Promise<Blob>`
    - `writeImage(p, blob) → Promise<boolean>` (false = archivio senza file: le immagini si mostrano con URL firmato)
    - `renameImage(from, to) → Promise<void>`: rinomina il file e aggiorna i riferimenti nelle note.
    - `busy() → boolean`
    - `confirmMerge({incoming, outgoing}) → Promise<boolean>`

Algoritmo di `run()`. Le regole sono quelle dello spec, §3; qui l'ordine esatto:
1. Se `local.busy()` → `{skipped:'busy'}`. Un `run` già in corso restituisce la stessa promise.
2. `rows = api.select('notes', lastPull ? lastPull − 60 s : null)` e `nbRows` lo stesso.
3. **Prima unione:** con `lastPull === null`, righe remote non cancellate > 0 e almeno una nota locale con `!untouchedSeed`:
   - chiedi `confirmMerge({incoming: righe remote non presenti in locale, outgoing: note locali non presenti in remoto})`;
   - se l'utente rifiuta → `{skipped:'declined'}`, senza modifiche.
   - Se invece tutte le note locali sono `untouchedSeed` e il cloud ha note → `local.trash` di ciascuna, senza lapide.
4. **Per ogni riga** `r` (sia `st = state.notes[r.id]` e `l` la nota locale):
   - `l` assente:
     - `r.deleted` → `st = {rev:r.rev, hash:null}`;
     - `delPending[r.id]` con `r.rev !== st.rev` → resuscita (`apply`) e togli il pending;
     - altrimenti `apply`, con titolo de-duplicato tramite `titleTaken` + `" (n)"`;
     - `st = {rev, hash: hashText(r.body)}`, che dopo una rinomina differisce dall'hash locale e quindi la rinomina viene caricata.
   - `l` presente e `st && hashText(l.body) === st.hash` (nessuna modifica locale):
     - `r.rev === st.rev` → nulla;
     - `r.deleted` → `trash`;
     - altrimenti → `apply`;
     - aggiorna `st`.
   - `l` presente e modificata (o `st` assente):
     - `l.body === r.body` → `st = {rev:r.rev, hash}`;
     - `r.deleted` → `st = {rev:r.rev, hash:null}` (la nota locale vince e verrà ricaricata);
     - altrimenti → **conflitto**: `apply(r, {id: newId(), title: "<r.title> (conflitto <today()>)"})` e `st = {rev:r.rev, hash:null}`.
   - `lastPull = max(updated_at)`.
5. **Push:**
   - per ogni nota locale con `!st || hashText(body) !== st.hash`, saltando le `untouchedSeed` se `lastPull` era null prima del giro: `rpc('push_note', {p_base_rev: st?.rev ?? 0, …})`;
   - `ok` → `st = {rev:row.rev, hash}`;
   - `conflict` → applica il passo 4 alla riga restituita, poi un secondo tentativo con la nuova base;
   - poi `delPending`: push con `p_deleted:true`; un conflitto vuol dire che il remoto è cambiato, quindi la nota resuscita con `apply`.
6. **Quaderni:**
   - righe remote non cancellate e sconosciute → `addNotebook`;
   - cancellate e presenti in locale senza note → `removeNotebook`;
   - quaderni locali non in `nbKnown` → `upsert({name, deleted:false})`;
   - `nbDelPending` → `upsert({name, deleted:true})`.
7. **Immagini:**
   - per le note spinte: ogni `images[p]` non presente in `state.images` → `upload`.
   - Se `'exists'` e `size(p) !== blob.size` → `p2 = p` con suffisso `-xxxx` prima dell'estensione, poi `renameImage(p, p2)` e `upload(p2)`.
   - Per le note applicate: le immagini mancanti, con `hasImage` false → `download` + `writeImage`.
8. Chiama `save(state)` dopo ogni fase. Un errore con `.offline` interrompe il giro e lo stato resta coerente.

- [ ] **Step 1: test in `tests/sync.test.js`.** Usano il finto Supabase di Task 2 e un `local` in memoria definito nel test (`makeLocal()`), con due dispositivi A e B sullo stesso utente:
  - primo caricamento: A con 2 note → cloud con 2 righe `rev:1`;
  - B con solo le note di benvenuto intatte: dopo `run` ha solo le 2 note di A, e nessuna nota di benvenuto arriva nel cloud;
  - modifica su A → arriva su B;
  - stessa nota modificata su A e B → B ha l'originale e la `"… (conflitto 2026-12-09)"` (con `today` fissato), e i due testi sono entrambi nel cloud;
  - testo identico modificato su A e B → nessun conflitto;
  - rinomina e spostamento di quaderno su A → su B cambiano `title`, `nb` e `path`, con lo stesso id;
  - `markDeleted` su A → su B la nota va nel cestino; nel cloud la riga ha `deleted:true` e mantiene il `body`;
  - **note mancanti senza `markDeleted` non diventano lapidi**: tolta una nota da `local` di A senza `markDeleted`, dopo `run` la riga remota non è cancellata e A la riscarica;
  - eliminata su A mentre B la modificava → la nota resta, con il testo di B;
  - titolo doppio: B ha una nota "Limiti" con id diverso → quella scaricata diventa "Limiti (2)" e questo titolo arriva nel cloud;
  - **riga con `updated_at` entro 60 s prima di `lastPull` viene applicata**;
  - prima unione rifiutata (`confirmMerge` → false) → nessuna scrittura né remota né locale;
  - immagine: A carica `allegati/x.png` → B la scarica; nome uguale con contenuto diverso → rinominata e riferimento aggiornato;
  - server fermo → `run` rifiuta con `offline` e `pending()` conta le note da inviare;
  - `run` concorrenti → un solo giro.
- [ ] **Step 2: esegui** `node --test tests/sync.test.js` → FAIL.
- [ ] **Step 3: implementa** `app/sync.js` (stesso schema di export di `supa.js`, `window.QSync`).
- [ ] **Step 4: esegui** `node --test tests/` → PASS (sync e supa).
- [ ] **Step 5: commit.** "Motore di sincronizzazione nota per nota (sync.js) con test"

### Task 4: Collegamento all'app (adattatore, stato, inneschi, Electron)

**Files:**
- Modify: `app/index.html`
- Modify: `main.js`, `preload.js`
- Create: `tests/e2e-cloud.test.js`, `tests/helpers/app.js`

**Interfaces:**
- Consumes: `Supa.createSupa`, `QSync.createSync`, `QSync.hashText`.
- Produces in `index.html`:
  - `cloud` = `{cfg:{url,key}|null, api, sync, status:'off'|'ok'|'busy'|'offline'|'error', last:Date|null, err:string}`;
  - `cloudStart()`, `cloudSoon(ms)`, `cloudRun()`;
  - `archiveKey() → 'el:'+folder | 'fsa:'+root.name | 'local'`;
  - `SEED_TITLES` (i titoli creati da `seed()`).
- Produces IPC (`preload.js` → `qapi`):
  - `cloudLoad() → string` (JSON decifrato oppure `''`) e `cloudSave(json)`, salvati in `userData/cloud.bin` con `safeStorage.encryptString` se `isEncryptionAvailable()`, altrimenti in chiaro in `cloud.json`;
  - `syncLoad(key) → string` e `syncSave(key, json)`, salvati in `userData/sync/<sha1(key)>.json`.
- Web: `localStorage['quaderno.cloud']` per configurazione e sessione, `localStorage['quaderno.sync.'+user.id+'.'+archiveKey()]` per lo stato.

Regole d'integrazione:
- **Caricamento:** `<script src="supa.js">` e `<script src="sync.js">` prima dello script principale.
- **Adattatore `local`** su `db.notes`:
  - `body` = `serializeNote(n)`, `path` = `n.file || fileNameFor(n)`;
  - `images` = `data-src` delle `img` dell'HTML, con prefisso `nb/`;
  - `untouchedSeed` = `SEED_TITLES.includes(title) && modified - created < 1000`.
- **`apply`:**
  - usa `mdToNote(body, path)`; su una nota esistente applica come `reloadFromDisk` (aggiorna `mtime` e `_text` dopo la scrittura); segna `_w`, imposta `_renameFrom` se cambia `path`, poi `persist()`;
  - se la nota è `cur` e c'è `dirty || editTimer`, il motore non deve chiamare `apply`: l'adattatore espone la nota corrente come modificata facendo prima `flushEdit()` in `busy()`;
  - con nota aperta e senza modifiche, aggiorna l'editor come `reloadFromDisk`.
- **`trash`:** stesso percorso di `deleteNote`, ma senza `markDeleted`. **`deleteNote` e `deleteNotebook`** chiamano `cloud.sync?.markDeleted(id)` / `markNotebookDeleted(nb)`.
- **`writeImage`:**
  - con `backend` → `backend.writeBin` (se il nome restituito differisce, `renameImage`);
  - senza → `false`.
- **`resolveImages`:** senza `backend` e con il cloud attivo usa `cloud.api.signedUrl(path)`, con una cache di 50 minuti.
- **`insertImages`:**
  - nome con suffisso casuale `-` + 4 caratteri `[a-z0-9]` prima dell'estensione, sempre;
  - senza `backend` ma con il cloud attivo → `cloud.api.upload` diretto e riferimento `allegati/<nome>`; segna `state.images`.
- **`busy()`:** `scanning || writing || flushTimer || modalCount > 0`.
- **Inneschi:**
  - `cloudSoon(3000)` in `persist()`;
  - `setInterval(60000)` se `!document.hidden`;
  - `online` e `focus`;
  - dopo `useFolder`/`useBrowserMemory` cambia `archiveKey()` → nuovo stato (prima unione).
- **Senza `cloud.cfg`:** nessuna `fetch`.

- [ ] **Step 1: test e2e in `tests/e2e-cloud.test.js`** (`node:test` + Playwright). `tests/helpers/app.js` contiene:
  - `openDevice(browser, fake, {loggedIn, folder:false|'mem'}) → page`: un contesto nuovo che apre `file://…/app/index.html` con `localStorage['quaderno.cloud']` preimpostato;
  - con `'mem'`, un backend in memoria iniettato via `useFolder(memBackend)` che implementa l'interfaccia di `elBackend`;
  - `syncNow(page)`, che chiama `cloudRun()`.

  Scenari:
  - **senza configurazione**: zero richieste di rete diverse da `file:` (`page.on('request')`);
  - A scrive una nota → `syncNow(A)`, `syncNow(B)` → B la apre con lo stesso testo; vale sia per B in memoria del browser sia per B con il backend `mem` (file `.md` scritto);
  - **nota aperta**:
    - B ha la nota aperta senza modifiche → l'editor di B mostra il nuovo testo;
    - B sta scrivendo (testo digitato, `syncNow` subito) → l'editor di B conserva il suo testo ed esiste la copia "(conflitto …)";
  - eliminazione con il menu su A → B non ha più la nota;
  - **cambio archivio**: A passa da `mem` alla memoria del browser → il cloud non riceve lapidi; dopo la conferma della prima unione le note ci sono;
  - immagine inserita su A con `mem` → B in memoria del browser la mostra (`img.naturalWidth > 0`).
- [ ] **Step 2: esegui** `node --test tests/e2e-cloud.test.js` → FAIL.
- [ ] **Step 3: implementa** le regole sopra in `index.html`, e l'IPC in `main.js`/`preload.js`, che devono superare `node --check`.
- [ ] **Step 4: esegui** `node --test tests/` → PASS. Verifica anche che gli script Playwright esistenti in `docs/` o nel README (stampa, temi) non mostrino errori in console all'avvio.
- [ ] **Step 5: commit.** "Quaderno sincronizza con il cloud: adattatore, stato per archivio, immagini, IPC cifrato"

### Task 5: Interfaccia (finestra Cloud, indicatore, avvisi)

**Files:**
- Modify: `app/index.html`
- Modify: `tests/e2e-cloud.test.js`

**Interfaces:**
- Consumes: `cloud`, `cloudStart`, `cloudRun` (Task 4), `msgBox`, `h()`, lo stile dei dialoghi esistenti e quello Moderno.
- Produces: `showCloudDialog()`, voce di menu *File → &Cloud…* (dopo "Apri cartella di lavoro"), `<div class="sp" id="st-cloud">` nella barra di stato, `updateCloudStatus()`.

Testi esatti:
- **Indicatore** (`#st-cloud`, nascosto se `cloud.cfg` è null):
  - `☁ Sincronizzato HH:MM`
  - `☁ In corso…`
  - `☁ Offline — N note da inviare` (N = `sync.pending()`; con N = 0 solo `☁ Offline`)
  - `☁ Errore`, con il messaggio nel `title`
  - Clic → `showCloudDialog()`.
- **Finestra "Cloud":**
  - campi "Indirizzo del progetto", "Chiave pubblica (anon)", "Email", "Password";
  - pulsanti "Accedi" / "Esci", "Sincronizza ora", "Chiudi";
  - riga di stato "Collegato come <email> — ultima sincronizzazione HH:MM" e "Spazio immagini: X MB di 1024" (`rpc('storage_usage')`); oltre 800 MB la riga è in rosso con "quasi pieno".
  - Senza configurazione, in testa: "Serve un tuo progetto Supabase (vedi supabase/quaderno.sql nel repository)."
- **Prima unione:** `msgBox('Cloud', 'Nel cloud ci sono N note che qui non ci sono, e qui ci sono M note che nel cloud non ci sono.\nVuoi unirle?', {icon:'q', buttons:['Unisci','Annulla']})`.
- **Messaggi di stato dopo un giro:**
  - conflitti → `Conflitto su "T": la versione dell'altro dispositivo è in "T (conflitto …)".`
  - rinomine → `Nota rinominata in "T (2)" per evitare un titolo doppio.`
- **"Esci":** cancella la sessione salvata ma non lo stato di sincronizzazione; l'indicatore torna nascosto se non c'è configurazione.

- [ ] **Step 1: aggiungi gli scenari e2e:**
  - login dalla finestra (campi compilati, "Accedi") → indicatore `☁ Sincronizzato`;
  - password errata → nella finestra compare "Email o password errate";
  - `context.setOffline(true)` + modifica → `☁ Offline — 1 note da inviare`; `setOffline(false)` + evento `online` → `☁ Sincronizzato`;
  - "Esci" → dopo il ricaricamento non c'è sessione e nessuna richiesta di rete con token;
  - screenshot della finestra in entrambi i temi in `tests/out/` (ignorato da git), da guardare.
- [ ] **Step 2: esegui** → FAIL.
- [ ] **Step 3: implementa.**
- [ ] **Step 4: esegui** `node --test tests/` → PASS; controlla gli screenshot dei due temi.
- [ ] **Step 5: commit.** "Finestra Cloud, indicatore di sincronizzazione e avvisi"

### Task 6: Kit privato `supabase-personali`

**Files** (nuovo repository privato `parrel85/supabase-personali`, creato con `gh api user/repos -f name=supabase-personali -F private=true`, poi `add_repo` con accesso push e clone accanto a `izy-notebook`):
- Create: `README.md`, `CONVENZIONI.md`, `sql/00_base.sql`, `sql/10_quaderno.sql` (copia di `supabase/quaderno.sql`), `sql/_modello_app.sql`, `scripts/backup-db.sh`, `scripts/mirror-storage.mjs`, `.github/workflows/sveglia.yml`, `.github/workflows/backup.yml`, `.gitignore`, `test/run.sh`

**Interfaces:**
- **`sql/00_base.sql`:** `public.ping()` e la funzione trigger generica `public.touch_rev()` (`updated_at` + `rev`). `_modello_app.sql` la usa, con il segnaposto `nomeapp`.
- **`scripts/backup-db.sh <DB_URL> <outdir>`:**
  - ricava gli schemi delle app con `select nspname from pg_namespace` escludendo `pg_%`, `information_schema`, `auth`, `storage`, `realtime`, `extensions`, `graphql%`, `vault`, `supabase_%`, `net`, `pgsodium%`, `cron`;
  - fa `pg_dump --no-owner --no-privileges -n …` → `<outdir>/db/AAAA-MM-GG.sql.gz`;
  - tiene gli ultimi 30.
- **`scripts/mirror-storage.mjs`:**
  - accesso con `SUPABASE_EMAIL`/`SUPABASE_PASSWORD` (utente normale, niente `service_role`);
  - per ogni bucket in `buckets.txt` elenca gli oggetti (`POST /storage/v1/object/list/<bucket>`, ricorsivo) e scarica solo quelli assenti in `backups/storage/<bucket>/…`.
- **`sveglia.yml`:**
  - `cron: '17 6 */3 * *'` + `workflow_dispatch`;
  - `curl -fsS -X POST "$SUPABASE_URL/rest/v1/rpc/ping" -H "apikey: $SUPABASE_ANON_KEY" -H "Authorization: Bearer $SUPABASE_ANON_KEY"`.
- **`backup.yml`:**
  - `cron: '23 2 * * *'` + `workflow_dispatch`;
  - installa `postgresql-client-17` dal repository PGDG;
  - esegue i due script e fa commit di `backups/` come `github-actions[bot]`, solo se ci sono cambiamenti;
  - `permissions: contents: write`.
- **Segreti:** `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_DB_URL`, `SUPABASE_EMAIL`, `SUPABASE_PASSWORD`.
- **README:** passi numerati per la dashboard:
  1. creare l'utente (*Authentication → Users → Add user*);
  2. disattivare "Allow new users to sign up";
  3. eseguire `00_base.sql` e `10_quaderno.sql` nel *SQL Editor*;
  4. aggiungere `quaderno` agli *Exposed schemas* (*Project Settings → Data API*);
  5. dove trovare URL, chiave anon e stringa di connessione (*Connect* → Session pooler);
  6. inserire i segreti;
  7. lanciare a mano le due Action la prima volta.

  E come aggiungere una nuova app con `_modello_app.sql`.

- [ ] **Step 1:** crea il repository privato e collegalo. Verifica con `gh api repos/parrel85/supabase-personali --jq .private` → `true`.
- [ ] **Step 2: test** `test/run.sh`: riusa gli stub di `izy-notebook/tests/sql/stubs.sql` (copiati in `test/`), carica `00_base.sql`, `10_quaderno.sql` e `_modello_app.sql` (con `nomeapp`→`prova`), poi esegue `scripts/backup-db.sh` contro il cluster locale. Verifica che il file `.sql.gz` contenga `CREATE TABLE quaderno.notes` e `prova.` e non contenga `auth.users`. Esegui → FAIL.
- [ ] **Step 3:** scrivi i file.
- [ ] **Step 4: verifica:**
  - `bash test/run.sh` → exit 0;
  - `node --check scripts/mirror-storage.mjs`;
  - `mirror-storage.mjs` contro il finto Supabase di `izy-notebook` (avviato da un piccolo script in `test/`) scarica un file caricato e al secondo giro non scarica nulla;
  - i workflow passano `actionlint` se installabile (`go install` o binario), altrimenti un controllo YAML con `node -e "require('yaml')"` o `python3 -c "import yaml"`.
- [ ] **Step 5:** commit e push sul branch `main` del nuovo repository (è nuovo e vuoto: è il primo commit). Nessun segreto nei file.

### Task 7: Versione 1.5.0 e documentazione

**Files:**
- Modify: `package.json` (`"version": "1.5.0"`), `app/index.html` (`APP_VER = '1.5'`), `CHANGELOG.md` (sezione `## 1.5.0`), `README.md` (paragrafo "Le note ovunque (cloud, facoltativo)" con il rimando a `supabase/quaderno.sql`)
- Modify: `.gitignore` (`tests/out/`)

- [ ] **Step 1:** aggiorna versione e testi.
- [ ] **Step 2:** controlla che `package.json` `build.files` includa `app/**/*` (comprende `supa.js` e `sync.js`) e che `pages.yml` pubblichi `app/` (vale lo stesso).
- [ ] **Step 3: verifica finale:** `node --test tests/ && bash tests/sql/run.sh` → tutto PASS; `node --check main.js preload.js fsops.js`.
- [ ] **Step 4:** commit e push su `claude/nice-einstein-bmhg1w`.
- [ ] **Step 5:** prova vera, consegnata a Gabriele: Claude non può inserire la sua password, e la password non deve passare in chat. Dopo il merge su `main`:
  - Gabriele esegue il README del kit;
  - apre la versione web su GitHub Pages in due browser (o PC e telefono), fa l'accesso da *File → Cloud…* e controlla che una nota e un'immagine passino dall'uno all'altro;
  - poi prova l'app desktop.

  Claude prepara in chat una lista di controllo di 6 punti per questa prova.
