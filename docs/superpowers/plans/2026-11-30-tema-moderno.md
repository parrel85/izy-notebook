# Tema Moderno e stampa – Piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quaderno 1.4.0 con interruttore Windows 3.1 / Moderno e stampa senza pagina vuota in più.

**Architecture:** Tutto in `app/index.html`: una classe `moderno` su `<body>` attiva regole CSS dedicate; i caratteri sono file `.woff2` in `app/fonts/`. La stampa usa l'altezza della pagina reale.

**Tech Stack:** HTML/CSS/JS senza framework, Electron 45, Playwright (solo per le verifiche, già installato nell'ambiente).

**Spec:** `docs/superpowers/specs/2026-11-30-tema-moderno-design.md`

## Global Constraints
- Tema predefinito `'w31'`; impostazione `db.settings.theme` ∈ {`'w31'`, `'moderno'`}.
- Colori Moderno: fondo `#ECECEC`, testo `#1E1E1E`, accento `#FF4949`, foglio `#FCFBF8`.
- Caratteri Moderno: Hanken Grotesk (testo e interfaccia), Instrument Serif (titolo nota), licenza OFL, inclusi in `app/fonts/`.
- L'interlinea del testo resta quella del foglio (`--lh`).
- Versione `1.4.0`.

## Review Focus
- Nota più lunga di una pagina in tema Moderno: la stampa deve dare il numero giusto di pagine, senza pagina vuota finale.
- Carta Letter: una nota corta deve stampare 1 pagina (test in Task 1).
- `index.html` aperto senza la cartella `fonts/`: niente errori, caratteri di sistema.
- Cambio tema con un dialogo o menu aperto: nessun residuo grafico (i menu si ricostruiscono all'apertura).
- Impostazioni salvate da 1.3 senza `theme`: si apre in Windows 3.1.

---

### Task 1: Stampa senza pagina vuota in più
**Files:** Modify `app/index.html` (blocco `@media print` e `printableHtml`).
- [ ] Verifica che fallisce: PDF in formato Letter della nota iniziale → 2 pagine.
- [ ] In `@media print`: `#page{min-height:100vh}` al posto di `297mm`; in `printableHtml` `.page{min-height:100vh}` dentro `@media print`.
- [ ] Verifica: Letter → 1 pagina, A4 → 1 pagina, nota da 150 righe → 3 pagine con testo nella prima.
- [ ] Commit.

### Task 2: Caratteri
**Files:** Create `app/fonts/` (`hanken-grotesk-latin-wght-normal.woff2`, `instrument-serif-latin-400-normal.woff2`, `OFL-*.txt`); `package.json` già include `app/**/*`.
- [ ] Copia i file da `@fontsource-variable/hanken-grotesk` e `@fontsource/instrument-serif` (npm pack in scratchpad).
- [ ] `@font-face` in `index.html` con `font-display:swap`.
- [ ] Commit (insieme al Task 3).

### Task 3: Tema Moderno e interruttore
**Files:** Modify `app/index.html`.
**Interfaces:** Produces `applyTheme()` (legge `db.settings.theme`, imposta `body.classList` `moderno`), `setTheme(t: 'w31'|'moderno')`.
- [ ] `applyTheme()` chiamata accanto ad `applyPaper()` all'avvio; `setTheme` salva con `saveSettings()`.
- [ ] Menu *Foglio*: separatore + voce "Stile &moderno" con spunta. Barra strumenti: casella "Moderno" accanto a "Margine".
- [ ] CSS sotto `body.moderno`: finestra, barra titolo (pulsanti min/max/chiudi a destra), menu, barra strumenti, foglio, editor (titolo serif, link corallo), piè di pagina, barra di stato, dialoghi, elenchi, barre di scorrimento sottili, transizioni.
- [ ] `printableHtml`: con tema Moderno usa foglio `#FCFBF8`, caratteri Moderno (con fallback) e margine corallo.
- [ ] Verifica con Playwright: screenshot dei due temi, un menu aperto e il dialogo Stampa; nessun errore in console; `theme` salvato dopo ricarica; stampa Moderno 1 pagina.
- [ ] Commit.

### Task 4: Versione 1.4.0
**Files:** `package.json`, `app/index.html` (`APP_VER`), `CHANGELOG.md`, `README.md`, `docs/img/` (screenshot del tema Moderno).
- [ ] Aggiorna versione e testi, aggiungi screenshot `docs/img/moderno.png`.
- [ ] Commit e push.
