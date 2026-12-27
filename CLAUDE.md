# Metronomo adattivo

Web app statica, zero dipendenze, per chi suona la grancassa in sfilata: telefono appoggiato sul
tamburo, BPM misurato dai colpi in tempo reale, click in cuffia che accompagna verso un obiettivo.
Sito: https://disteroas.github.io/metronomo-adattivo/ (GitHub Pages, ramo `main`, radice).
Nota di progetto nel vault: `05-Progetti/Metronomo adattivo.md`.

## Struttura

- `core/onset.js` campioni → istanti dei colpi in una banda. `core/ear.js` due ascolti (cassa, colpi qualsiasi): con la cassa presente conta solo lei. `core/tempo.js` colpi → BPM e fase. `core/guide.js` griglia dei passi (click e palla), precisione, ritardo cuffie.
  Sono JavaScript puro, senza browser: è la parte da riscrivere in Swift per l'app Watch, con gli stessi test.
- `core/capture-worklet.js` inoltra solo i campioni. `app.js` audio del browser, stati, schermo.
- `sw.js` fa partire l'app senza rete.

## Regole

- **A ogni pubblicazione che cambia un file, alzare il numero di `CACHE` in `sw.js`**: altrimenti i telefoni
  tengono la versione vecchia. Un file nuovo va aggiunto a `FILES`.
- Tutti gli istanti sono nel tempo dell'`AudioContext`, riferiti a quando il colpo arriva al microfono.
  Il click parte a `passo - ritardo`, dove il ritardo misurato comprende cuffie e microfono.
  La palla tocca terra a `passo - SCREEN_LEAD`. Il segnale visivo deve far prevedere il colpo: niente lampi al suo posto.
- Il campo 80-160 BPM è un'ottava esatta: è ciò che rende univoco «un colpo ogni due passi». Non allargarlo.

## Comandi (Claude li può eseguire)

```
npm test                    # nucleo, 1 s
npm run test:e2e            # Chrome vero, circa 2 min; fuori dalla sandbox (apre porte e lancia Chrome)
node tests/e2e.js <url>     # le stesse prove sul sito pubblicato
npm run dev                 # http://localhost:8123
```

Perché di ogni prova e limiti noti: `docs/VALIDAZIONE.md`.
