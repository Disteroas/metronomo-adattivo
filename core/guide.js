// La guida: una griglia di click che parte dal tempo di chi suona e si sposta
// verso l'obiettivo solo finché viene seguita. Nessuna dipendenza dal browser.

const FOLLOW_BPM = 2.5;     // "mi segue" = tempo misurato entro 2,5 BPM dal click...
const FOLLOW_PHASE = 0.15;  // ...e colpi in media entro il 15% del passo
const FOLLOW_HITS = 0.4;    // basta un colpo ogni due passi, con qualche mancanza
const LOST_PHASE = 0.18;    // oltre questo scarto il colpo è fuori dal click
const LOST_HITS = 4;        // quattro di fila: la banda va altrove, la guida la raggiunge

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

export class Guide {
  // tracker: TempoTracker agganciato; after: primo istante in cui può cadere un click.
  constructor({ tracker, goal, step, every, after }) {
    this.tracker = tracker;
    this.goal = goal;
    this.step = step;
    this.every = every;
    this.log = [];      // scarti di tutti i colpi, in secondi: positivo = dopo il passo
    this.realigned = 0;
    this.align(after);
  }

  align(after) {
    this.bpm = this.tracker.bpm;
    this.next = this.tracker.nextBeat(after);
    this.beats = [];
    this.errors = [];
    this.count = 0;
    this.lost = 0;
  }

  // Click da qui fino a `until`, nell'ordine.
  advance(until) {
    const added = [];
    while (this.next <= until) {
      if (this.count > 0 && this.count % this.every === 0) {
        if (this.followed()) this.moveTowardGoal();
        this.errors = [];
      }
      added.push(this.next);
      this.beats.push(this.next);
      if (this.beats.length > 16) this.beats.shift();
      this.count++;
      this.next += 60 / this.bpm;
    }
    return added;
  }

  // Posizione dentro il passo all'istante t: 0 = sul passo, 0,5 = a metà strada, poi verso 1.
  phase(t) {
    const grid = [...this.beats, this.next];
    let i = grid.length - 1;
    while (i > 0 && grid[i] > t) i--;
    const period = i + 1 < grid.length && grid[i] <= t ? grid[i + 1] - grid[i] : 60 / this.bpm;
    const steps = (t - grid[i]) / period;
    return steps - Math.floor(steps);
  }

  // Quanto bene è stata seguita: scarto tipico e quanto ne distano metà dei colpi. null se i colpi sono pochi.
  summary() {
    if (this.log.length < 16) return null;
    const offset = median(this.log);
    return {
      hits: this.log.length,
      offset,
      spread: median(this.log.map((e) => Math.abs(e - offset))),
      realigned: this.realigned,
    };
  }

  followed() {
    if (!this.tracker.locked || this.errors.length < this.every * FOLLOW_HITS) return false;
    const mean = this.errors.reduce((s, e) => s + Math.abs(e), 0) / this.errors.length;
    return Math.abs(this.tracker.bpm - this.bpm) <= FOLLOW_BPM && mean <= FOLLOW_PHASE;
  }

  moveTowardGoal() {
    const gap = this.goal - this.bpm;
    this.bpm = Math.abs(gap) <= this.step ? this.goal : Math.round(this.bpm) + Math.sign(gap) * this.step;
  }

  // Un colpo riconosciuto come passo. Restituisce true se la guida va riallineata.
  hit(t) {
    const period = 60 / this.bpm;
    let error = Infinity;
    for (const beat of [...this.beats, this.next]) {
      if (Math.abs(t - beat) < Math.abs(error)) error = t - beat;
    }
    error /= period;
    if (Math.abs(error) > 0.5) return false; // prima del primo click
    this.errors.push(error);
    this.log.push(error * period);
    this.lost = Math.abs(error) > LOST_PHASE ? this.lost + 1 : 0;
    if (this.lost < LOST_HITS) return false;
    this.realigned++;
    return true;
  }
}

// Ritardo complessivo cuffie + microfono, dai colpi dati a tempo coi click.
// Restituisce secondi, oppure null se i colpi non bastano o sono troppo sparsi.
export function measureDelay(clicks, hits, period) {
  const offsets = [];
  for (const hit of hits) {
    if (hit < clicks[0] - 0.1 || hit > clicks.at(-1) + period) continue;
    let offset = (hit - clicks[0]) % period;
    if (offset > period - 0.1) offset -= period; // chi suona può anticipare un po'
    offsets.push(offset);
  }
  if (offsets.length < clicks.length / 2) return null;
  const delay = median(offsets);
  const spread = median(offsets.map((o) => Math.abs(o - delay)));
  return spread > 0.04 ? null : Math.max(0, delay);
}
