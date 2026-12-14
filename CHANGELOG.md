# Novità

## 1.5.0
- **Cloud facoltativo** (*File → Cloud…*): le note, i quaderni e le immagini si sincronizzano con un tuo progetto Supabase, sul desktop e sul web. Un indicatore ☁ mostra lo stato.
- La sincronizzazione avviene nota per nota. Se la stessa nota cambia in due posti, la versione remota diventa una copia "(conflitto data)": nessun testo va perso.
- Le eliminazioni si propagano solo dal **Quaderno**, non dalle cartelle modificate da fuori.
- Le immagini si sincronizzano anche sul web.
- Sul desktop il token di accesso è cifrato quando il sistema lo permette (altrimenti resta in chiaro nella cartella dei dati dell'app); la password non viene mai salvata.
- I nomi delle immagini nuove hanno un suffisso casuale, per evitare doppioni tra dispositivi.
- Senza configurazione cloud l'app non fa nessuna richiesta di rete.

## 1.4.0
- **Stile Moderno**: un interruttore in alto a destra nella barra del titolo passa dallo stile Windows 3.1 a uno stile chiaro e pulito: foglio appena off-white, testo e titoli in Hanken Grotesk, margine opzionale in rosso corallo. La scelta resta salvata. Il carattere è incluso nell'app e funziona anche senza internet.
- **Barra strumenti a icone**: icone disegnate apposta per Quaderno (indietro/avanti, libreria, nuova nota, evidenziatori, sottolineato, gomma, collega, immagine, margine), con il nome del comando al passaggio del mouse. Il margine si accende e si spegne con un pulsante.
- **Data in alto a destra** sul foglio: è la data dell'ultima modifica e si aggiorna da sola quando modifichi la nota. Nella finestra di stampa puoi scegliere se stamparla.
- La pagina stampabile scaricata segue lo stile scelto e include il carattere.
- Cambiando tipo di foglio il foglio non si sposta più di lato (lo spazio della barra di scorrimento resta sempre riservato).
- Corretto: se la pagina veniva nascosta mentre la nota si salvava (cambio di scheda, pannello chiuso), il titolo della nota diventava tutto il testo di seguito. Le note già colpite si riparano da sole all'apertura, compresi i collegamenti.
- **Stampa**: corretta la pagina vuota in più che usciva con carta Letter o con stampanti che non stampano fino al bordo.

## 1.3.0
- In fondo al foglio compaiono il **quaderno** e il **numero progressivo** della nota. Il numero è salvato nel file (`numero:`) e resta lo stesso nel tempo. Se sposti la nota in un altro quaderno, riceve il numero successivo di quel quaderno.
- **Finestra di stampa**: scegli se stampare con il foglio (quadretti, puntini, righe, margine) o su pagina bianca, e se stampare il quaderno e il numero in fondo alla pagina.
- Dove il browser blocca la stampa (es. l'anteprima di una chat), Quaderno scarica una pagina stampabile che si stampa da sola.
- *Esporta come HTML* crea una pagina con il foglio e le immagini incorporate.

## 1.2.0
- **Quaderni**: ogni quaderno è una sottocartella della cartella di lavoro. I collegamenti valgono tra tutti i quaderni.
- Spostamento delle note tra quaderni (le immagini viaggiano con la nota), rinomina ed eliminazione dei quaderni.
- Libreria con l'elenco dei quaderni. Il menu @ mostra il quaderno di ogni nota.
- **Immagini** nelle note: si incollano, si trascinano o si inseriscono da menu. Sono salvate in `allegati/` e scritte in Markdown standard. Dimensioni 25/50/100% e altezza arrotondata alla griglia.
- Import da Tomboy: i taccuini diventano quaderni.

## 1.1.0
- **Cartella di lavoro**: ogni nota è un file Markdown (`.md`) con il titolo come nome. Collegamenti `[[così]]`, compatibili con Obsidian.
- Ricarica automatica dei file modificati da fuori, avviso in caso di conflitto, cestino.
- Import di note Tomboy/Gnote (`.note`) e Markdown.
- Le note della versione 1.0 vengono spostate da sole nella cartella di lavoro.

## 1.0.0
- Prima versione: foglio a quadretti, puntini o righe con margine rosso, menu in stile Windows 3.1, font Consolas.
- Collegamenti tra note alla Tomboy (Ctrl+L, link automatici, menu @), tre evidenziatori e sottolineato.
