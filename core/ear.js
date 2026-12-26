// Due ascolti in parallelo: la grancassa (bassi) e qualunque colpo netto (mani, tavolo, bacchette).
// Finché non c'è una cassa vale il secondo; appena la cassa dà un tempo conta solo lei,
// così in sfilata rullante e ottoni non disturbano. Nessuna dipendenza dal browser.
import { OnsetDetector } from './onset.js';
import { TempoTracker } from './tempo.js';

// La cassa è a contatto col telefono, le mani possono essere a un metro: serve una soglia molto più bassa.
export const DRUM = { low: 30, high: 160, quietest: 0.012 };
export const WIDE = { low: 250, high: 6000, quietest: 0.0015 };
const DRUM_SILENCE_S = 8;  // cassa ferma da tanto: si torna ad ascoltare tutto

export class Ear {
  constructor(sampleRate, sensitivity) {
    this.drum = new OnsetDetector(sampleRate, sensitivity, DRUM);
    this.wide = new OnsetDetector(sampleRate, sensitivity, WIDE);
    this.drumTracker = new TempoTracker();
    this.wideTracker = new TempoTracker();
    this.onDrum = false;
  }

  get tracker() {
    return this.onDrum ? this.drumTracker : this.wideTracker;
  }

  get level() {
    return Math.max(this.drum.level, this.wide.level);
  }

  // Ultimo colpo sentito, regolare o no.
  get lastOnset() {
    return Math.max(this.drum.lastOnset, this.wide.lastOnset);
  }

  setSensitivity(value) {
    this.drum.setSensitivity(value);
    this.wide.setSensitivity(value);
  }

  // Colpi trovati nel blocco: { t, beat }, beat = riconosciuto come passo.
  process(samples, time) {
    const drum = this.drum.process(samples, time).map((t) => ({ t, beat: this.drumTracker.hit(t) }));
    const wide = this.wide.process(samples, time).map((t) => ({ t, beat: this.wideTracker.hit(t) }));
    if (!this.onDrum && drum.some((h) => h.beat)) {
      this.onDrum = true;
    } else if (this.onDrum && time - this.drum.lastOnset > DRUM_SILENCE_S) {
      this.onDrum = false;
      this.drumTracker.reset();
      this.wideTracker.reset();
    }
    return this.onDrum ? drum : wide;
  }
}
