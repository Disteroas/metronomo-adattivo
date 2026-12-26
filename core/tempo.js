// Dagli istanti dei colpi al tempo di marcia (BPM e posizione del passo).
// Nessuna dipendenza dal browser.

export const MIN_BPM = 80;
export const MAX_BPM = 160;

const LONGEST = 60 / MIN_BPM;
const SHORTEST = 60 / MAX_BPM;
const WINDOW_BEATS = 8;     // il BPM è la pendenza sugli ultimi 8 passi
const TOLERANCE = 0.2;      // un colpo è "sul passo" se cade entro il 20% del passo
const MAX_GAP_BEATS = 8;    // oltre 8 passi di silenzio il conteggio dei passi non è più affidabile
const LOCK_HITS = 4;
const LOCK_SPREAD = 0.1;

// Un colpo ogni due passi, o un raddoppio, riportato alla durata di un passo.
// L'intervallo 80-160 è esattamente un'ottava: ogni distanza ha una sola lettura.
export function foldPeriod(period) {
  while (period > LONGEST) period /= 2;
  while (period <= SHORTEST) period *= 2;
  return period;
}

export class TempoTracker {
  constructor() {
    this.reset();
  }

  reset() {
    this.recent = [];   // ultimi colpi, tutti
    this.beats = [];    // colpi sul passo: { n, t }, n = numero del passo
    this.period = null;
    this.origin = null; // istante stimato del passo 0
    this.rejected = 0;
  }

  get locked() {
    return this.period !== null;
  }

  get bpm() {
    return this.locked ? 60 / this.period : null;
  }

  get lastBeat() {
    return this.beats.at(-1) ?? null;
  }

  // Restituisce true se il colpo è stato riconosciuto come un passo.
  hit(t) {
    if (this.locked && t - this.lastBeat.t > MAX_GAP_BEATS * this.period) this.reset();
    this.recent.push(t);
    if (this.recent.length > LOCK_HITS) this.recent.shift();
    if (!this.locked) return this.tryLock();

    const steps = (t - this.lastBeat.t) / this.period;
    const n = Math.round(steps);
    if (n >= 1 && Math.abs(steps - n) <= TOLERANCE) {
      this.rejected = 0;
      this.beats.push({ n: this.lastBeat.n + n, t });
      this.fit();
      return true;
    }
    // Tutti gli ultimi colpi fuori passo ma regolari fra loro: il tempo è cambiato di colpo.
    if (++this.rejected >= LOCK_HITS - 1) return this.tryLock();
    return false;
  }

  tryLock() {
    if (this.recent.length < LOCK_HITS) return false;
    // Ogni distanza si porta all'ottava della prima, si controlla che siano coerenti,
    // e solo la mediana si riporta nel campo 80-160: ai bordi le singole distanze cadrebbero sparse.
    const first = this.recent[1] - this.recent[0];
    const gaps = this.recent.slice(1).map((t, i) => {
      const gap = t - this.recent[i];
      return gap / 2 ** Math.round(Math.log2(gap / first));
    });
    const middle = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
    if (gaps.some((g) => Math.abs(g - middle) > LOCK_SPREAD * middle)) return false;
    const period = foldPeriod(middle);

    // I colpi si numerano all'indietro dall'ultimo; uno solo per passo, almeno due passi
    // diversi nella finestra: con meno la retta non è definita.
    const last = this.recent.at(-1);
    const beats = [];
    for (const t of this.recent) {
      const steps = (t - last) / period;
      const n = Math.round(steps);
      if (n < -WINDOW_BEATS || Math.abs(steps - n) > TOLERANCE || beats.at(-1)?.n === n) continue;
      beats.push({ n, t });
    }
    if (beats.length < 2) return false;
    this.period = period;
    this.rejected = 0;
    this.beats = beats;
    this.fit();
    return true;
  }

  // Retta ai minimi quadrati t = origin + period * n.
  fit() {
    const newest = this.lastBeat.n;
    this.beats = this.beats.filter(({ n }) => n >= newest - WINDOW_BEATS);
    const size = this.beats.length;
    const meanN = this.beats.reduce((s, b) => s + b.n, 0) / size;
    const meanT = this.beats.reduce((s, b) => s + b.t, 0) / size;
    let num = 0;
    let den = 0;
    for (const { n, t } of this.beats) {
      num += (n - meanN) * (t - meanT);
      den += (n - meanN) ** 2;
    }
    this.period = num / den;
    this.origin = meanT - this.period * meanN;
  }

  // Primo passo previsto dopo l'istante t.
  nextBeat(t) {
    return this.origin + Math.ceil((t - this.origin) / this.period) * this.period;
  }
}
