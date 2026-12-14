# Quaderno 1.5 — Sincronizzazione nel cloud (Supabase) e kit "personali"

Data: 2026-12-09 · Stato: da approvare

## Perché

Gabriele vuole usare Quaderno **ovunque si trovi**: PC di casa, PC del lavoro (dove non è amministratore), browser di un altro computer, telefono. Il prodotto da distribuire resta l'**app desktop**. Il cloud serve **solo a lui**, per studio e annotazione. Chi scarica l'app la usa in locale come oggi.

Per i suoi software ha due progetti Supabase gratuiti: uno per le **app personali** e uno per quelle **di ingegneria**. Quaderno va nel progetto **personali**, che è anche il primo a ricevere il "kit": la struttura e gli automatismi da riusare per le prossime app.

## Obiettivi

1. **Stesse note ovunque**:
   - nell'app desktop (Windows/Mac) e nella versione web (GitHub Pages, anche da telefono);
   - dopo l'accesso con il suo account, le note compaiono e si aggiornano da sole.
2. **Il locale resta il padrone, il cloud è una copia sincronizzata**:
   - l'app desktop continua a salvare i file `.md` nella cartella di lavoro e funziona senza rete;
   - quando la rete torna, sincronizza.
3. **Mai perdere testo.** Se la stessa nota cambia in due posti tra una sincronizzazione e l'altra, si tengono entrambe le versioni: la seconda diventa "Titolo (conflitto AAAA-MM-GG)".
4. **Immagini comprese**:
   - le immagini delle note salgono su Supabase Storage e scendono sugli altri dispositivi;
   - la versione web, con l'accesso fatto, le mostra e può inserirne di nuove, cosa che oggi senza cartella di lavoro non può fare.
5. **Kit "personali"** pronto da riusare:
   - convenzioni (uno schema Postgres per app, RLS ovunque);
   - SQL di Quaderno;
   - Action che tiene sveglio il progetto;
   - Action di backup;
   - istruzioni passo passo.

## Non obiettivi

- Account per altri utenti, registrazioni aperte, condivisione di note.
- Modifica a più mani in tempo reale (niente Realtime/CRDT): l'unità di sincronizzazione è la nota intera.
- Sincronizzare le impostazioni (tema, carta): restano per dispositivo.
- Un'app mobile nativa: da telefono si usa la versione web.
- Ridimensionare o comprimere le immagini al caricamento. Per ora c'è solo un avviso quando lo spazio si avvicina a 1 GB.

## Anti-obiettivi (sarebbe un fallimento anche se "funziona")

- Una nota sovrascritta in silenzio da una versione più vecchia o da un altro dispositivo.
- L'app distribuita che contiene l'indirizzo o le chiavi del progetto di Gabriele, o che mostra a un estraneo un login verso il suo progetto.
- Senza rete o senza account, l'app desktop smette di funzionare o diventa più lenta.
- Un utente di altre app personali che vede le note di Quaderno: il login è condiviso tra le app del progetto, quindi le regole RLS devono valere per utente e per schema.
- Backup del database finiti in un posto pubblico: il repository `izy-notebook` è pubblico.

## Vincoli

- **Piano gratuito di Supabase:**
  - 2 progetti attivi, 500 MB di database per progetto, 1 GB di Storage;
  - il progetto va in pausa dopo circa 7 giorni senza attività sul database;
  - niente backup scaricabili.
- **Quaderno è un'unica pagina** (`app/index.html`) che gira sia in Electron sia nel browser, senza passaggio di build.
  - Ogni dipendenza va inclusa nel repository: niente CDN a runtime, perché il desktop deve partire anche offline.
- **Electron:** `contextIsolation` e `sandbox` attivi. Tutto passa da `preload.js` → IPC → `main.js` con chiamate sincrone (`qapi.*`).
- **Tre archivi locali esistenti** (`backend`):
  - browser senza cartella → `localStorage` (`quaderno.v1`, niente immagini);
  - Chrome/Edge con cartella → File System Access (`fsaBackend`);
  - desktop → cartella di lavoro (`elBackend` + `fsops.js`).
  - Il formato di una nota su disco è il Markdown prodotto da `serializeNote()`: front matter con `id`, `numero`, `creata`, `modificata`, poi `# Titolo` e il corpo.
- **Identità delle note:**
  - le note hanno un `id` stabile;
  - il titolo è la prima riga e decide il nome del file;
  - i collegamenti `[[Titolo]]` puntano al titolo, quindi due note con lo stesso titolo nello stesso archivio sono un problema.
- **Note di benvenuto:** `seed()` crea le note di benvenuto con id casuali a ogni installazione nuova. Senza attenzione, ogni dispositivo caricherebbe la sua copia di "Inizia da qui".

## Approcci considerati

- **A. Sincronizzazione nota per nota (scelto da Gabriele).**
  - Ogni nota è una riga nel database con un numero di revisione. Le immagini sono file in Storage.
  - L'archivio locale resta com'è; un motore di sincronizzazione nella pagina confronta locale e cloud nota per nota.
  - Funziona offline, rileva i conflitti per singola nota e non perde nulla.
  - È l'approccio più laborioso.
- **B. Cloud solo per la versione web.** Meno lavoro, ma il desktop e il web diventano due quaderni separati. Scartato: va contro "ovunque".
- **C. Tutto il quaderno in un unico pacchetto, con pulsanti carica/scarica.** Semplice, ma un passaggio dimenticato sovrascrive tutto. Scartato: viola l'anti-obiettivo principale.

## Il progetto

### 1. Supabase, progetto "personali"

**Convenzione del kit:**
- uno **schema Postgres per app** (`quaderno`, poi `spese`, …);
- **RLS attiva su ogni tabella**, con la regola "ogni riga ha `user_id = auth.uid()`";
- **un bucket Storage per app**, privato, con la cartella iniziale uguale a `auth.uid()`;
- ogni nuovo schema va aggiunto agli *Exposed schemas* dell'API.

**Registrazioni chiuse:**
- *Authentication → Sign In / Providers*: "Allow new users to sign up" disattivato;
- l'utente di Gabriele lo si crea a mano da *Authentication → Users → Add user*, con email e password.

**Schema `quaderno`:**

```
quaderno.notes
  user_id    uuid    default auth.uid()  references auth.users on delete cascade
  id         text                         -- l'id della nota (front matter)
  path       text                         -- percorso relativo, es. "Analisi 2/Limiti.md"
  nb         text    default ''           -- quaderno ('' = Generale)
  title      text
  body       text                         -- il Markdown completo di serializeNote()
  created    timestamptz
  modified   timestamptz                  -- "modificata" della nota (data mostrata)
  deleted    boolean default false        -- lapide: la nota è stata eliminata
  rev        bigint  default 1            -- revisione, cresce a ogni scrittura
  updated_at timestamptz default now()    -- ora del server dell'ultima scrittura
  primary key (user_id, id)

quaderno.notebooks                        -- i quaderni (servono per quelli vuoti)
  user_id uuid default auth.uid(), name text, deleted boolean default false,
  updated_at timestamptz default now(), primary key (user_id, name)
```

- `rev` e `updated_at` li imposta un trigger, mai il client.
- Indice su `(user_id, updated_at)` per leggere solo le modifiche dall'ultima volta.

**Scrittura condizionata** con una funzione `quaderno.push_note(p_id, p_base_rev, p_path, p_nb, p_title, p_body, p_created, p_modified, p_deleted)`:
- è `security invoker`, quindi la RLS si applica;
- se la riga non esiste, la crea con `rev = 1`;
- se esiste e `rev = p_base_rev`, la aggiorna e porta `rev` a `p_base_rev + 1`;
- altrimenti non scrive e restituisce `{conflict:true}` con la riga attuale.
- PostgREST da solo non sa fare questo controllo in una sola chiamata.

**Storage:**
- bucket privato `quaderno`; percorso `{user_id}/{percorso relativo dell'immagine}`, per esempio `…/Analisi 2/allegati/grafico.png`;
- policy di lettura e scrittura solo quando `(storage.foldername(name))[1] = auth.uid()::text`;
- **Nomi delle immagini:**
  - Da questa versione le immagini nuove ricevono un breve suffisso casuale (`grafico-k3f9.png`), così due dispositivi offline non producono lo stesso nome. Le immagini già esistenti mantengono il loro nome.
  - Il caricamento non sovrascrive mai (`x-upsert: false`). Se il percorso esiste già con dimensione diversa, l'immagine locale viene rinominata con un suffisso e il riferimento nella nota viene aggiornato.
  - Le immagini restano immutabili: non si cancellano dal bucket, come oggi restano in `allegati`.

### 2. Collegare Quaderno al cloud (impostazioni, accesso)

**Nessun dato di Gabriele dentro l'app.** Nuova voce *File → Cloud…* che apre una finestra con:
- **indirizzo del progetto** (`https://xxxx.supabase.co`);
- **chiave pubblica** (`anon` / publishable);
- **email** e **password**;
- pulsanti **Accedi**, **Esci** e **Sincronizza ora**;
- lo stato.

Indirizzo e chiave si inseriscono una volta per dispositivo (per il web, una volta per browser). Questo lascia anche aperta la strada a "ognuno il suo Supabase".

**Accesso:**
- email e password tramite l'API Auth di Supabase (`/auth/v1/token?grant_type=password`);
- poi rinnovo automatico con il refresh token.
- Il codice OTP via email è scartato perché richiede di aprire la posta a ogni dispositivo; il magic link è scartato perché in Electron il redirect è scomodo.

**Dove sta il token:**
- **desktop**: il refresh token è cifrato con `safeStorage` di Electron, tramite due nuove chiamate IPC `cloud:load`/`cloud:save` in un file accanto alle impostazioni;
- **web**: in `localStorage` (`quaderno.cloud`).
- La password non viene mai salvata.

**Client Supabase.** Si usa il protocollo HTTP con `fetch` direttamente (Auth, PostgREST con gli header `Accept-Profile`/`Content-Profile: quaderno`, Storage), in un piccolo modulo dentro `index.html`.
- Niente `supabase-js`: servirebbero bundling o CDN e ci basta un decimo delle sue funzioni.

**Senza configurazione** (il caso di chi scarica l'app) non cambia nulla:
- nessuna richiesta di rete;
- nessun indicatore;
- la voce di menu c'è, ma la finestra spiega che serve un proprio progetto Supabase.

### 3. Il motore di sincronizzazione

Lavora sulle note in memoria (`db.notes`) qualunque sia l'archivio locale, e usa le funzioni esistenti per scrivere su disco (`persist()`, `writeNote`, rinomina e cestino).

**Stato salvato per archivio locale e per account.** L'archivio è la cartella di lavoro (percorso) oppure "memoria del browser". Desktop: file accanto alle impostazioni; web: `localStorage`. Se l'utente cambia cartella di lavoro, il nuovo archivio non ha stato e si comporta come una **prima sincronizzazione** (unione con conferma, vedi sotto): non deve mai sembrare che tutte le note siano state cancellate. Lo stato contiene:
- `lastPull`: l'`updated_at` più recente visto;
- per ogni nota, `{rev, hash, lhash}` dell'ultima versione concordata con il cloud. `hash` è l'impronta (percorso, quaderno e Markdown `body`) della riga in quel momento; `lhash`, se presente, è l'impronta della stessa versione come la serializza questo dispositivo subito dopo averla applicata (può differire: fuso orario nelle date, nome del file). La nota è "senza modifiche locali" se la sua impronta è uguale a `hash` oppure a `lhash`. Gli stati senza `lhash` restano validi;
- `nbKept`: i quaderni eliminati su un altro dispositivo la cui cartella qui non era vuota (contiene altro oltre a una `allegati` vuota): la cartella resta e il quaderno non si rimette nel cloud finché una nota non lo usa di nuovo.

**Un giro di sincronizzazione:**

1. **Scarica** le righe con `updated_at > lastPull`. Per ciascuna:
   - nota sconosciuta in locale e non cancellata → la crea in locale;
   - nota nota in locale, **senza modifiche locali** (hash attuale = hash concordato) → applica la versione remota (titolo, testo, quaderno, percorso, quindi rinomina o sposta il file), oppure la manda nel cestino locale se `deleted`;
   - nota **modificata anche in locale** con `rev` remota diversa da quella concordata → **conflitto** (vedi sotto).
2. **Carica** ogni nota locale con hash diverso da quello concordato, o mai caricata, con `push_note(base_rev = rev concordata)`:
   - se va a buon fine, aggiorna `{rev, hash}`;
   - se torna conflitto, lo gestisce come al punto 1.
3. **Eliminazioni locali:**
   - Si propagano **solo le eliminazioni fatte in Quaderno** (`deleteNote`, elimina quaderno). In quel momento si registra una "lapide in attesa" nello stato di sincronizzazione, che il giro successivo invia con `push_note(..., deleted = true)`.
   - Una nota che sparisce in altro modo **non** cancella nulla nel cloud: per esempio un file che `rescan` non trova più (OneDrive, spostamento a mano) o il cambio di archivio. Al giro successivo la nota viene riscaricata.
   - La lapide nel cloud **conserva il testo** (`body`), così un'eliminazione sbagliata si recupera dal database. La nota resta anche nel `_cestino` locale come oggi.
4. **Quaderni:** si allinea `quaderno.notebooks` (creati, rinominati, eliminati). Una rinomina di quaderno è un'eliminazione più una creazione, e le note seguono tramite `nb`/`path`. Sul web senza cartella, spostando una nota o rinominando un quaderno le sue immagini si copiano nel bucket nel nuovo quaderno (`object/copy`), perché i riferimenti sono relativi al quaderno.
5. **Immagini:**
   - per ogni `<img data-src>` delle note caricate, se il file non è nel bucket lo si carica;
   - per ogni immagine citata dalle note scaricate e assente in locale: sul desktop o in Chrome con cartella la si scarica in `allegati/`; sul web senza cartella la si mostra con un URL firmato (`/storage/v1/object/sign/…`, che dura un'ora e si rinnova).

**Prima di dichiarare un conflitto si confronta il contenuto.** Se il testo locale è uguale a quello remoto, per esempio perché la stessa modifica è arrivata sia via OneDrive sia via cloud quando la cartella di lavoro è anche sincronizzata con OneDrive, non è un conflitto: si adotta la `rev` remota e basta. Lo stesso vale nell'altro verso con `rescan`, perché `reloadFromDisk` già confronta il testo.

**Conflitto:**
- la versione locale resta la nota originale;
- la versione remota diventa una nota nuova (id nuovo) intitolata "Titolo (conflitto 2026-12-09)", nello stesso quaderno;
- un messaggio nella barra di stato avvisa;
- nessuna finestra modale, perché il giro di sincronizzazione può partire in qualunque momento.
- Se il conflitto riguarda la nota aperta, l'editor non viene toccato.

**Titoli doppi.**
- Se una nota scaricata ha lo stesso titolo di un'altra nota locale con id diverso, a quella scaricata si aggiunge " (2)", come fa già `fileNameFor` per i file.
- È una rinomina vera: viene caricata come modifica e vale su tutti i dispositivi. Dopo l'unione le due note convivono ovunque, quindi il titolo doppio esisterebbe ovunque.
- Un messaggio nella barra di stato la segnala.

**Quando parte un giro:**
- all'accesso e all'avvio, se l'accesso è già fatto;
- circa 3 secondi dopo l'ultimo salvataggio;
- ogni 60 secondi mentre la finestra è in primo piano;
- al ritorno della rete (`online`) e del fuoco sulla finestra.
- Non partono mai due giri insieme.
- Non parte mentre c'è una finestra modale aperta o una scrittura su disco in corso, la stessa regola di `rescan()`.

**Prima sincronizzazione su un dispositivo:**
- cloud vuoto → carica tutto;
- cloud pieno e in locale ci sono **solo** le note di benvenuto mai modificate → le note di benvenuto locali vengono scartate, non caricate, e si scarica tutto;
- altrimenti → unione per id; le note con lo stesso titolo ricevono " (2)".
- Prima della prima unione con un cloud non vuoto, l'app chiede conferma con una finestra che dice quante note arrivano e quante partono.

**Interazione con il rilevamento delle modifiche esterne del desktop.** `rescan` e `conflict()` gestiscono già i file cambiati da OneDrive o da altri programmi. Quando il motore scrive una nota scaricata, aggiorna `mtime` e `_text` come fa `reloadFromDisk`, così `rescan` non la scambia per una modifica esterna.

### 4. Cosa vede l'utente

**Barra di stato:** un indicatore compatto a destra, con il dettaglio al passaggio del mouse. Stati:
- ☁ Sincronizzato (ora)
- ☁ In corso…
- ☁ Offline — 3 note da inviare
- ☁ Errore (clic per dettagli)

```
 Pronto.                                   142 parole │ ☁ Sincronizzato 10:42
```

**File → Cloud…:** una finestra nello stile del tema attivo (Win 3.1 o Moderno), con i campi del punto 2, l'account collegato, l'ultima sincronizzazione e lo spazio usato nello Storage (avviso oltre 800 MB).

**Versione web senza cartella**, con l'accesso fatto, consente di inserire immagini: vanno direttamente nel cloud. Senza accesso resta il messaggio di oggi.

### 5. Il kit (repository privato separato)

I backup **non possono** stare in `izy-notebook`, che è pubblico. Proposta: un nuovo repository **privato** `supabase-personali` con:

```
supabase-personali/
  README.md                  istruzioni passo passo (creare utente, chiudere registrazioni, exposed schemas, secrets)
  CONVENZIONI.md             uno schema per app, RLS, bucket, nomi
  sql/
    00_base.sql              estensioni e funzioni comuni (trigger rev/updated_at riusabile)
    10_quaderno.sql          schema, tabelle, RLS, push_note, bucket e policy di Quaderno
    _modello_app.sql         modello da copiare per la prossima app
  .github/workflows/
    sveglia.yml              ogni 3 giorni: una SELECT tramite l'API (chiave anon + utente di servizio di sola lettura o funzione ping) così il progetto non va in pausa
    backup.yml               ogni notte: pg_dump di tutti gli schemi delle app in backups/db/AAAA-MM-GG.sql.gz (si tengono gli ultimi 30) + copia speculare dei file Storage in backups/storage/ (solo i file nuovi: le immagini sono immutabili, quindi la storia git le contiene una volta sola)
  backups/
```

**Segreti** (impostati da Gabriele in *Settings → Secrets* del repository, mai scritti nel codice):
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_DB_URL`, la stringa di connessione con password, solo per il backup

**Progetto "ingegneria":** quando servirà, si copia il kit in `supabase-ingegneria`.

**Lo SQL di Quaderno vive anche in `izy-notebook`** (`supabase/quaderno.sql`, senza nulla di segreto), così chi vuole il proprio Supabase sa cosa creare. Il kit ne tiene una copia.

### 6. Chi fa cosa

- **Claude:** codice dell'app, file SQL, Action, istruzioni.
- **Claude, su approvazione di questo documento:** crea il repository privato `supabase-personali` nell'account GitHub di Gabriele e lo collega alla sessione.
- **Gabriele, nel suo account, guidato dal README del kit** (sono passi bloccanti per la prova vera, non per lo sviluppo, che procede sul finto Supabase):
  - creare l'utente;
  - chiudere le registrazioni;
  - eseguire lo SQL nel *SQL Editor*;
  - aggiungere `quaderno` agli *Exposed schemas*;
  - inserire i segreti delle Action.
- **Per la prova vera da qui**, Claude chiederà l'accesso di rete all'indirizzo del progetto e, tramite il modulo sicuro, le credenziali necessarie. Le password non passano mai in chat.

### 7. Verifiche

**Test automatici con Playwright**, sulla versione web, con un **finto Supabase**: un piccolo server locale o la sostituzione di `fetch` che imita Auth, PostgREST e Storage per le chiamate usate. Scenari:
- primo caricamento;
- secondo dispositivo con solo le note di benvenuto;
- modifica da A che arriva su B;
- conflitto sulla stessa nota;
- rinomina e spostamento tra quaderni;
- eliminazione;
- offline e poi online;
- immagine caricata da A e vista su B.

**Prova vera con il progetto di Gabriele**, quando avrà creato utente e chiavi:
- lo SQL eseguito nel suo progetto;
- una sincronizzazione reale tra la versione web e una seconda scheda;
- l'app desktop la prova Gabriele.

**Lo SQL** è controllato con un Postgres locale nel container, se installabile, almeno per sintassi, trigger, `push_note` e RLS simulata.

## Decisioni prese da Claude (da controllare)

- Indirizzo e chiave inseriti nell'app, non incorporati nella build: rispetta "il cloud è solo mio" e la scelta 3 futura.
- Accesso con email e password; token cifrato con `safeStorage` sul desktop.
- `fetch` diretto invece di `supabase-js`.
- Conflitto = copia "(conflitto data)", nessuna finestra; titoli doppi = " (2)", propagato a tutti i dispositivi.
- Contenuto identico ≠ conflitto (cartella anche su OneDrive).
- Solo le eliminazioni fatte in Quaderno arrivano al cloud; le lapidi conservano il testo.
- Immagini nuove con suffisso casuale nel nome; backup anche dei file Storage.
- Le note di benvenuto mai toccate non vengono caricate se il cloud ha già note.
- Le impostazioni non si sincronizzano.
- Il kit in un nuovo repository privato `supabase-personali`, con i backup come commit.
- Versione 1.5.0.

## Lasciato a chi costruisce

- La forma esatta dei moduli JS dentro `index.html` e dei nuovi canali IPC.
- Il formato dello stato di sincronizzazione e la funzione di hash.
- I dettagli grafici della finestra Cloud, purché coerenti con i due temi.
- Come fare il "ping" della sveglia senza esporre dati: una funzione `public.ping()` eseguibile da `anon` che restituisce `now()` va bene.
