// Dai campioni del microfono agli istanti dei colpi, in una banda di frequenze.
// Nessuna dipendenza dal browser: lo stesso file gira nella pagina e nei test.

const HOP_S = 0.005;       // un valore di energia ogni 5 ms
const WINDOW_HOPS = 4;     // energia mediata su 20 ms: copre il periodo di una cassa (~15 ms)
const LOOKBACK_HOPS = 12;  // il colpo si confronta col minimo degli ultimi 60 ms
const PEAK_HOPS = 6;       // 30 ms di attesa per trovare il picco
const RISE = 1.8;          // quanto deve crescere l'energia per essere un attacco
const REFRACTORY_S = 0.12; // sotto questa distanza è lo stesso colpo
const HISTORY_HOPS = 40;
const FADE_S = 4;          // il riferimento di volume scende da solo: così un piano dopo un forte si ritrova

// Biquad (Audio EQ Cookbook), Q di Butterworth.
class Biquad {
  constructor(type, freq, sampleRate) {
    const w = (2 * Math.PI * freq) / sampleRate;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / Math.SQRT2;
    const a0 = 1 + alpha;
    const k = type === 'lowpass' ? 1 - cos : 1 + cos;
    this.b0 = k / 2 / a0;
    this.b1 = (type === 'lowpass' ? k : -k) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }

  run(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

export class OnsetDetector {
  // `quietest`: livello minimo di un colpo a sensibilità 5.
  constructor(sampleRate, sensitivity, { low, high, quietest }) {
    this.quietest = quietest;
    this.sampleRate = sampleRate;
    this.hop = Math.round(sampleRate * HOP_S);
    this.highpass = new Biquad('highpass', low, sampleRate);
    this.lowpass = new Biquad('lowpass', high, sampleRate);
    this.sum = 0;
    this.count = 0;
    this.energies = [];
    this.history = [];      // { t, level }, un elemento per hop
    this.reference = 0;     // forza tipica dei colpi recenti
    this.lastOnset = -Infinity;
    this.pending = null;
    this.level = 0;
    this.setSensitivity(sensitivity);
  }

  // 1 = sente solo i colpi forti, 10 = sente anche i colpi leggeri.
  setSensitivity(value) {
    this.floor = this.quietest * 2 ** ((5 - value) / 1.5);
    this.ratio = 0.42 * 2 ** ((5 - value) / 4);
  }

  // `time` è l'istante del primo campione. Restituisce gli istanti dei colpi trovati.
  process(samples, time) {
    const onsets = [];
    for (let i = 0; i < samples.length; i++) {
      const y = this.lowpass.run(this.highpass.run(samples[i]));
      this.sum += y * y;
      if (++this.count === this.hop) {
        const onset = this.step(this.sum / this.hop, time + (i + 1) / this.sampleRate);
        if (onset !== null) onsets.push(onset);
        this.sum = 0;
        this.count = 0;
      }
    }
    return onsets;
  }

  step(energy, t) {
    this.energies.push(energy);
    if (this.energies.length > WINDOW_HOPS) this.energies.shift();
    const level = Math.sqrt(this.energies.reduce((a, b) => a + b, 0) / WINDOW_HOPS);
    this.level = level;
    // La finestra guarda indietro di 20 ms: il suo centro è 10 ms prima.
    this.history.push({ t: t - (WINDOW_HOPS * HOP_S) / 2, level });
    if (this.history.length > HISTORY_HOPS) this.history.shift();

    if (this.pending) {
      if (--this.pending.hops > 0) return null;
      const { base } = this.pending;
      this.pending = null;
      return this.locate(base);
    }

    this.reference *= Math.exp(-HOP_S / FADE_S);
    const threshold = Math.max(this.floor, this.ratio * this.reference);
    if (t - this.lastOnset < REFRACTORY_S || level < threshold) return null;
    const base = Math.min(...this.history.slice(-LOOKBACK_HOPS).map((h) => h.level));
    if (level > base * RISE) this.pending = { base, hops: PEAK_HOPS };
    return null;
  }

  // Istante in cui l'energia attraversa metà della salita: non dipende dalla forza del colpo.
  locate(base) {
    const recent = this.history.slice(-(PEAK_HOPS + LOOKBACK_HOPS));
    let top = 0;
    for (let i = 1; i < recent.length; i++) if (recent[i].level > recent[top].level) top = i;
    const half = (base + recent[top].level) / 2;
    let i = top;
    while (i > 0 && recent[i - 1].level > half) i--;
    let onset = recent[i].t;
    if (i > 0) {
      const a = recent[i - 1];
      const b = recent[i];
      onset = a.t + ((b.t - a.t) * (half - a.level)) / (b.level - a.level);
    }
    // Sale in fretta e scende piano: un falso colpo debole non deve aprire la porta al successivo.
    const peak = recent[top].level;
    if (!this.reference) this.reference = peak;
    else this.reference += (peak > this.reference ? 0.5 : 0.25) * (peak - this.reference);
    this.lastOnset = onset;
    return onset;
  }
}
