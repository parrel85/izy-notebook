# Quaderno 1.4.0 – Tema "Moderno" e correzione della stampa

## Perché
Gabriele vuole poter alternare l'aspetto Windows 3.1 attuale con uno stile
contemporaneo ispirato a huyml.co (portfolio di Huy Phan): fondo chiaro, niente
rilievi, etichette piccole, un solo colore d'accento. Nella stessa versione va
corretto un problema di stampa (pagina vuota in più).

## Obiettivi
- Interruttore tra **Windows 3.1** (attuale, predefinito) e **Moderno**, salvato
  nelle impostazioni. Raggiungibile dalla barra strumenti e dal menu.
- Tema Moderno:
  - interfaccia: fondo grigio chiaro `#ECECEC`, testo `#1E1E1E`, accento rosso
    corallo `#FF4949`, nessun bordo in rilievo, pulsanti in solo testo,
    etichette piccole grigie, menu e finestre di dialogo piatti, barre di
    scorrimento sottili, transizioni morbide;
  - foglio leggerissimamente off-white (`#FCFBF8`);
  - testo della nota in un grottesco (Hanken Grotesk), titolo della nota nello
    stesso grottesco, in grassetto e più grande (scelta di Gabriele: niente serif);
  - quadretti/puntini/righe restano, con linee più tenui; margine opzionale
    come oggi, colore corallo.
- Stampa: niente pagina vuota in più quando l'area stampabile è più bassa
  dell'A4 (carta Letter, margini della stampante).

## Non obiettivi
- Nessun cambiamento al formato dei file `.md` o alle funzioni.
- Nessun terzo tema, nessuna modalità scura (per ora).

## Anti-obiettivi
- Il tema Moderno non deve spostare il testo fuori dalla griglia: l'interlinea
  resta quella del foglio scelto.
- Nessuna dipendenza da internet: i caratteri sono inclusi nell'app.

## Approcci considerati
1. **Classe sul `<body>` + regole CSS dedicate, stesso HTML** (scelto): un solo
   file `index.html` come oggi, i colori diventano variabili, le regole del tema
   Moderno stanno sotto `body.moderno`. Minimo rischio, nessun codice duplicato.
2. Due fogli di stile separati da scambiare: rompe l'idea di un solo file che
   funziona anche da solo.
3. Due interfacce HTML diverse: duplicherebbe menu, barra e dialoghi.

## Scelte di dettaglio (del costruttore)
- Impostazione `db.settings.theme` = `'w31'` | `'moderno'`, predefinita `'w31'`.
- Interruttore: voce di menu *Foglio → Stile moderno* (con segno di spunta) e
  un piccolo interruttore "Moderno" nella barra strumenti.
- Caratteri da `@fontsource` (licenza OFL), file `.woff2` copiati in
  `app/fonts/` con le licenze. Se mancano (index.html aperto da solo) si usano
  caratteri di sistema.
- Barra del titolo Moderno: titolo a sinistra, pulsanti `—  ▢  ×` a destra
  (finestra senza cornice in Electron); il menu di sistema resta sul titolo.
- Stampa: in `@media print` il foglio usa `min-height:100vh` (altezza della
  pagina reale) invece di 297 mm. La pagina stampabile scaricata fa lo stesso.
  Nel tema Moderno la stampa usa i colori e i caratteri del tema.
- Versione 1.4.0 in `package.json`, `APP_VER`, CHANGELOG, README.
