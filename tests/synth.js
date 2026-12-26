// Audio sintetico di una sfilata, con gli istanti veri dei colpi noti in partenza.

export function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gauss(random) {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

// Colpi a tempo con l'imprecisione umana (jitter in secondi). bpmAt(i) dà il tempo del passo i.
export function march({ beats, bpmAt, start = 0.5, jitter = 0.01, seed = 1, play = () => true }) {
  const random = rng(seed);
  const hits = [];
  let t = start;
  for (let i = 0; i < beats; i++) {
    if (play(i)) hits.push(t + jitter * gauss(random));
    t += 60 / bpmAt(i);
  }
  return hits;
}

// Grancassa: colpo del battente + pelle a 62 Hz che si smorza.
function addDrum(out, sr, at, gain, random) {
  const from = Math.round(at * sr);
  for (let i = 0; i < 0.6 * sr && from + i < out.length; i++) {
    const t = i / sr;
    const attack = Math.min(1, t / 0.003);
    out[from + i] += gain * attack * (Math.exp(-t / 0.14) * Math.sin(2 * Math.PI * 62 * t)
      + 0.3 * Math.exp(-t / 0.008) * (2 * random() - 1));
  }
}

// Banda vicina: tuba alternata, rullante in ottavi, rumore di fondo. `level` relativo alla cassa.
function addBand(out, sr, level, random) {
  const notes = [58, 87, 65, 98];
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const slot = t / 0.53;
    const inNote = slot % 1;
    const env = Math.min(1, inNote / 0.12) * Math.min(1, (1 - inNote) / 0.2);
    out[i] += level * (0.5 * env * Math.sin(2 * Math.PI * notes[Math.floor(slot) % 4] * t)
      + 0.4 * Math.exp(-(t % 0.26) / 0.04) * (2 * random() - 1)
      + 0.15 * (2 * random() - 1));
  }
}

export function render({ hits, seconds, sr = 48000, gain = 0.6, gains, band = 0, seed = 7 }) {
  const random = rng(seed);
  const out = new Float32Array(Math.round(seconds * sr));
  hits.forEach((t, i) => addDrum(out, sr, t, gains ? gains[i] : gain, random));
  if (band) addBand(out, sr, band, random);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, out[i])); // il microfono satura
  return out;
}

// Toglie i bassi (quattro poli): una mano non ne produce.
function thin(samples, freq, sr = 48000) {
  const a = Math.exp((-2 * Math.PI * freq) / sr);
  for (let pole = 0; pole < 4; pole++) {
    let x1 = 0;
    let y1 = 0;
    for (let i = 0; i < samples.length; i++) {
      const y = a * (y1 + samples[i] - x1);
      x1 = samples[i];
      y1 = y;
      samples[i] = y;
    }
  }
  return samples;
}

// Battito di mani: scoppio di rumore di pochi ms, coda della stanza, fruscio di fondo.
export function claps({ hits, seconds, sr = 48000, gain = 0.4, noise = 0.002, seed = 3 }) {
  const random = rng(seed);
  const out = new Float32Array(Math.round(seconds * sr));
  for (const hit of hits) {
    const from = Math.round(hit * sr);
    for (let i = 0; i < 0.4 * sr && from + i < out.length; i++) {
      const t = i / sr;
      out[from + i] += gain * (2 * random() - 1) * (Math.exp(-t / 0.006) + 0.12 * Math.exp(-t / 0.1));
    }
  }
  thin(out, 500, sr);
  for (let i = 0; i < out.length; i++) out[i] += noise * (2 * random() - 1);
  return out;
}

export function wav(samples, sr = 48000) {
  const buffer = Buffer.alloc(44 + samples.length * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples.length * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sr, 24);
  buffer.writeUInt32LE(sr * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => buffer.writeInt16LE(Math.round(s * 32767), 44 + i * 2));
  return buffer;
}
