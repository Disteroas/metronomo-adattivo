// Inoltra i campioni del microfono alla pagina, a blocchi, con l'istante del primo campione.
const BLOCK = 512;

class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(BLOCK);
    this.fill = 0;
    this.start = 0;
  }

  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    if (this.fill === 0) this.start = currentTime;
    this.buffer.set(samples, this.fill);
    this.fill += samples.length;
    if (this.fill >= BLOCK) {
      this.port.postMessage({ samples: this.buffer, time: this.start }, [this.buffer.buffer]);
      this.buffer = new Float32Array(BLOCK);
      this.fill = 0;
    }
    return true;
  }
}

registerProcessor('capture', Capture);
