import test from 'node:test';
import assert from 'node:assert/strict';
import { OnsetDetector } from '../core/onset.js';
import { TempoTracker, foldPeriod } from '../core/tempo.js';
import { Guide, measureDelay } from '../core/guide.js';
import { Ear, DRUM } from '../core/ear.js';
import { march, render, claps, rng, gauss } from './synth.js';

function detect(samples, sr = 48000, sensitivity = 5) {
  const detector = new OnsetDetector(sr, sensitivity, DRUM);
  const found = [];
  for (let i = 0; i < samples.length; i += 512) {
    found.push(...detector.process(samples.subarray(i, i + 512), i / sr));
  }
  return found;
}

// Confronto coi colpi veri: mancati, inventati, scarto temporale.
function compare(truth, found, window = 0.05) {
  const missed = truth.filter((t) => !found.some((f) => Math.abs(f - t) < window)).length;
  const extra = found.filter((f) => !truth.some((t) => Math.abs(f - t) < window)).length;
  const errors = found.flatMap((f) => truth.filter((t) => Math.abs(f - t) < window).map((t) => f - t));
  const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
  const sd = Math.sqrt(errors.reduce((a, b) => a + (b - mean) ** 2, 0) / errors.length);
  return { missed, extra, mean, sd };
}

function track(hits) {
  const tracker = new TempoTracker();
  return hits.map((t) => ({ t, ok: tracker.hit(t), bpm: tracker.bpm }));
}

// La prima nota della banda, prima di qualunque colpo di cassa, può passare: non c'è ancora un riferimento.
const afterFirst = (truth, found) => found.filter((f) => f > truth[0] - 0.05);

const steady = (bpm) => () => bpm;

// ---------- colpi ----------

test('colpi: cassa da sola, nessun colpo mancato o inventato', () => {
  for (const sr of [44100, 48000]) {
    const hits = march({ beats: 60, bpmAt: steady(120) });
    const r = compare(hits, detect(render({ hits, seconds: 32, sr }), sr));
    console.log(`  ${sr} Hz`, r);
    assert.equal(r.missed, 0);
    assert.equal(r.extra, 0);
    assert.ok(r.sd < 0.003);
  }
});

test('colpi: con la banda intorno', () => {
  // Tuba 22 dB e 16 dB sotto la cassa. Conta il BPM: qualche colpo falso è ammesso se non lo sposta.
  for (const [band, maxExtra] of [[0.1, 1], [0.2, 8]]) {
    for (let seed = 1; seed <= 4; seed++) {
      const hits = march({ beats: 60, bpmAt: steady(116), seed });
      const found = afterFirst(hits, detect(render({ hits, seconds: 32, band, seed })));
      const r = compare(hits, found);
      const worst = Math.max(...track(found).slice(10).map((o) => Math.abs(o.bpm - 116)));
      console.log(`  banda ${band} seme ${seed}: mancati ${r.missed}, falsi ${r.extra}, errore massimo ${worst.toFixed(2)} BPM`);
      assert.equal(r.missed, 0);
      assert.ok(r.extra <= maxExtra);
      assert.ok(worst < 1.5);
    }
  }
});

test('colpi: microfono saturato dalla cassa', () => {
  const hits = march({ beats: 60, bpmAt: steady(120) });
  const r = compare(hits, afterFirst(hits, detect(render({ hits, seconds: 32, gain: 4, band: 0.2 }))));
  console.log('  saturo', r);
  assert.equal(r.missed, 0);
  assert.equal(r.extra, 0);
});

test('colpi: raddoppi vicini distinti (ottavi a 150 BPM)', () => {
  const hits = march({ beats: 60, bpmAt: steady(300), jitter: 0.004 });
  const r = compare(hits, detect(render({ hits, seconds: 13 })));
  console.log('  raddoppi', r);
  assert.equal(r.missed, 0);
  assert.equal(r.extra, 0);
});

test('colpi: dinamica, da forte a piano (un quarto) e ritorno', () => {
  const hits = march({ beats: 60, bpmAt: steady(120) });
  const gains = hits.map((_, i) => (i >= 20 && i < 40 ? 0.15 : 0.6));
  const r = compare(hits, detect(render({ hits, seconds: 32, gains })));
  console.log('  dinamica', r);
  assert.ok(r.missed <= 8);
  assert.equal(r.extra, 0);
});

test('colpi: solo banda e silenzio non fanno partire nulla', () => {
  assert.equal(detect(new Float32Array(48000 * 5)).length, 0);
  const tracker = new TempoTracker();
  const found = detect(render({ hits: [], seconds: 30, band: 0.02 }));
  found.forEach((t) => tracker.hit(t));
  console.log('  colpi da banda lontana:', found.length);
  assert.equal(tracker.locked, false);
});

// ---------- tempo ----------

test('tempo: ripiegamento in ottava', () => {
  assert.equal(foldPeriod(1.0), 0.5);
  assert.equal(foldPeriod(0.25), 0.5);
  assert.equal(foldPeriod(0.75), 0.75);
  assert.equal(foldPeriod(0.375), 0.75);
});

test('tempo: BPM corretto da 86 a 150', () => {
  let worst = 0;
  for (let bpm = 86; bpm <= 150; bpm += 4) {
    for (let seed = 1; seed <= 5; seed++) {
      const out = track(march({ beats: 80, bpmAt: steady(bpm), seed, jitter: 0.01 })).slice(10);
      worst = Math.max(worst, ...out.map((o) => Math.abs(o.bpm - bpm)));
    }
  }
  console.log('  errore massimo con jitter 10 ms:', worst.toFixed(2), 'BPM');
  assert.ok(worst < 2.5);
});

test('tempo: ai bordi del campo (80 e 160) si aggancia, al più in ottava', () => {
  for (const bpm of [80, 160]) {
    for (let seed = 1; seed <= 10; seed++) {
      const last = track(march({ beats: 60, bpmAt: steady(bpm), seed })).at(-1).bpm;
      assert.ok([bpm / 2, bpm, bpm * 2].some((b) => Math.abs(last - b) < 2.5), `${bpm}: ${last}`);
    }
  }
});

test('tempo: aggancio al quarto colpo', () => {
  const out = track(march({ beats: 6, bpmAt: steady(112), jitter: 0.005 }));
  assert.equal(out[2].bpm, null);
  assert.ok(Math.abs(out[3].bpm - 112) < 3);
});

test('tempo: colpo ogni due passi, a fine frase e fin dall\'inizio', () => {
  const phraseEnd = march({ beats: 96, bpmAt: steady(120), play: (i) => i % 16 < 8 || i % 2 === 0 });
  assert.ok(track(phraseEnd).slice(6).every((o) => o.ok && Math.abs(o.bpm - 120) < 3));
  const half = march({ beats: 40, bpmAt: steady(120), play: (i) => i % 2 === 0 });
  assert.ok(track(half).slice(5).every((o) => Math.abs(o.bpm - 120) < 3));
});

test('tempo: raddoppi, colpi saltati e colpi estranei ignorati', () => {
  const random = rng(3);
  const hits = march({ beats: 100, bpmAt: steady(118), play: () => random() > 0.12, seed: 4 });
  const noisy = [...hits, ...hits.filter((_, i) => i % 9 === 5).map((t) => t + 0.254), ...[20.13, 31.4]]
    .sort((a, b) => a - b);
  const out = track(noisy).slice(8);
  const worst = Math.max(...out.map((o) => Math.abs(o.bpm - 118)));
  console.log('  errore massimo:', worst.toFixed(2), 'BPM');
  assert.ok(worst < 4);
});

test('tempo: rallentando graduale 120 -> 108 seguito passo passo', () => {
  const bpmAt = (i) => (i < 20 ? 120 : Math.max(108, 120 - (i - 20) * 0.3));
  const hits = march({ beats: 100, bpmAt, jitter: 0.008 });
  const out = track(hits);
  const lag = Math.max(...out.slice(10).map((o, i) => Math.abs(o.bpm - bpmAt(i + 9))));
  console.log('  scarto massimo durante il rallentando:', lag.toFixed(2), 'BPM');
  assert.ok(out.slice(4).every((o) => o.ok));
  assert.ok(lag < 4);
});

test('tempo: cambio improvviso 120 -> 100 e 100 -> 120', () => {
  for (const [a, b] of [[120, 100], [100, 120], [96, 126]]) {
    const out = track(march({ beats: 60, bpmAt: (i) => (i < 30 ? a : b) }));
    const settled = out.findIndex((o, i) => i > 30 && out.slice(i).every((p) => Math.abs(p.bpm - b) < 2.5));
    console.log(`  ${a} -> ${b}: assestato dopo ${settled - 30} colpi`);
    assert.ok(settled > 0 && settled - 30 <= 12);
  }
});

test('tempo: colpi del tutto casuali non producono mai un BPM non valido', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const random = rng(seed);
    const tracker = new TempoTracker();
    let t = 0;
    for (let i = 0; i < 200; i++) {
      t += 0.12 + random() ** 2 * (random() < 0.05 ? 8 : 1);
      tracker.hit(t);
      if (!tracker.locked) continue;
      assert.ok(tracker.bpm > 55 && tracker.bpm < 230, `seme ${seed}: ${tracker.bpm}`);
      const next = tracker.nextBeat(t);
      assert.ok(next > t - 1e-9 && next < t + 1.1); // 1e-9: arrotondamento
    }
  }
});

test('tempo: dopo una pausa riparte dal nuovo tempo', () => {
  const first = march({ beats: 20, bpmAt: steady(120) });
  const second = march({ beats: 20, bpmAt: steady(104), start: 25 });
  const out = track([...first, ...second]);
  assert.equal(out[20].bpm, null);
  assert.ok(Math.abs(out.at(-1).bpm - 104) < 2.5);
});

test('catena completa: dall\'audio con la banda al BPM', () => {
  const hits = march({ beats: 100, bpmAt: steady(114), play: (i) => i % 16 < 12 || i % 2 === 0 });
  const out = track(detect(render({ hits, seconds: 55, band: 0.15 }))).slice(8);
  const worst = Math.max(...out.map((o) => Math.abs(o.bpm - 114)));
  console.log('  errore massimo:', worst.toFixed(2), 'BPM');
  assert.ok(worst < 3);
});

// ---------- doppio ascolto ----------

function hear(samples, sr = 48000) {
  const ear = new Ear(sr, 5);
  const out = [];
  for (let i = 0; i + 512 <= samples.length; i += 512) {
    for (const hit of ear.process(samples.subarray(i, i + 512), i / sr)) {
      out.push({ ...hit, bpm: ear.tracker.bpm, onDrum: ear.onDrum });
    }
  }
  return { ear, out };
}

test('ascolto: mani vicine e a un metro, stanza silenziosa e rumorosa', () => {
  for (const [gain, noise] of [[0.8, 0.002], [0.2, 0.002], [0.05, 0.002], [0.1, 0.01], [0.4, 0.02]]) {
    const hits = march({ beats: 50, bpmAt: steady(112), jitter: 0.015 });
    const { out } = hear(claps({ hits, seconds: 28, gain, noise }));
    const r = compare(hits, out.map((o) => o.t));
    const worst = Math.max(...out.slice(8).map((o) => Math.abs(o.bpm - 112)));
    console.log(`  forza ${gain}, rumore ${noise}: mancati ${r.missed}, falsi ${r.extra}, errore massimo ${worst.toFixed(2)} BPM`);
    assert.ok(r.missed <= 1 && r.extra <= 1);
    assert.ok(worst < 2.5);
  }
});

test('ascolto: con la cassa presente conta solo lei, anche col rullante', () => {
  for (let seed = 1; seed <= 4; seed++) {
    const hits = march({ beats: 80, bpmAt: steady(116), start: 6, seed });
    const { out, ear } = hear(render({ hits, seconds: 46, band: 0.15, seed }));
    const from = hits[10]; // la finestra di 8 passi contiene ancora la tuba che suonava prima
    const during = out.filter((o) => o.t > from);
    const worst = Math.max(...during.map((o) => Math.abs(o.bpm - 116)));
    console.log(`  seme ${seed}: errore massimo ${worst.toFixed(2)} BPM`);
    assert.ok(ear.onDrum && during.every((o) => o.onDrum));
    assert.ok(worst < 1.5);
  }
});

test('ascolto: dopo 8 secondi senza cassa tornano a valere le mani', () => {
  const drum = render({ hits: march({ beats: 16, bpmAt: steady(120) }), seconds: 40 });
  const clapped = march({ beats: 30, bpmAt: steady(100), start: 20 });
  const hands = claps({ hits: clapped, seconds: 40 });
  const { out, ear } = hear(drum.map((s, i) => s + hands[i]));
  assert.ok(out.some((o) => o.onDrum) && !ear.onDrum);
  assert.ok(Math.abs(out.at(-1).bpm - 100) < 2.5);
});

// ---------- guida ----------

// Chi suona corregge a ogni passo una parte dello scarto col click (sync) e, se lo segue, il tempo.
function rehearse({ from, goal, step = 2, every = 16, seconds, follows, drift = () => null, seed = 1 }) {
  const random = rng(seed);
  const tracker = new TempoTracker();
  let t = 0.5;
  let period = 60 / from;
  let guide = null;
  let clicks = [];
  const log = { realigned: 0, clicks: [], bpms: [] };
  while (t < seconds) {
    const hit = t + 0.008 * gauss(random);
    const ok = tracker.hit(hit);
    if (ok && guide && guide.hit(hit)) {
      log.realigned++;
      clicks = clicks.filter((c) => c <= hit + 0.3);
      guide.align(hit + 0.3);
    }
    if (!guide && t > 6) guide = new Guide({ tracker, goal, step, every, after: hit + 0.3 });
    if (guide) {
      const added = guide.advance(hit + 1);
      clicks.push(...added);
      log.clicks.push(...added);
      log.bpms.push({ t, bpm: guide.bpm, played: 60 / period });
    }
    const forced = drift(t);
    if (forced) period = 60 / forced;
    let next = t + period;
    if (follows && !forced && clicks.length > 1) {
      const target = clicks.reduce((a, b) => (Math.abs(b - next) < Math.abs(a - next) ? b : a));
      const error = target - next;
      if (Math.abs(error) < period / 2) {
        next += 0.4 * error;
        period += 0.15 * error;
      }
    }
    t = next;
  }
  return { ...log, guide };
}

test('guida: chi la segue arriva da 110 a 120 e ci resta', () => {
  const r = rehearse({ from: 110, goal: 120, seconds: 90, follows: true });
  const reached = r.bpms.find((b) => b.bpm === 120);
  console.log(`  120 raggiunti a ${reached?.t.toFixed(0)} s, riallineamenti: ${r.realigned}`);
  assert.ok(reached);
  assert.equal(r.realigned, 0);
  assert.ok(r.bpms.every((b, i) => i === 0 || b.bpm - r.bpms[i - 1].bpm <= 2.51));
  assert.ok(Math.abs(r.bpms.at(-1).played - 120) < 1.5);
  assert.equal(r.guide.bpm, 120);
});

test('guida: funziona anche in discesa, 120 -> 115', () => {
  const r = rehearse({ from: 120, goal: 115, seconds: 60, follows: true });
  assert.equal(r.guide.bpm, 115);
  assert.ok(Math.abs(r.bpms.at(-1).played - 115) < 1.5);
});

test('guida: tutte le combinazioni di passo e frequenza arrivano senza superare l\'obiettivo', () => {
  for (const step of [1, 2, 3, 4, 5]) {
    for (const every of [8, 16, 32]) {
      for (let seed = 1; seed <= 5; seed++) {
        const r = rehearse({ from: 108, goal: 120, step, every, seconds: 260, follows: true, seed });
        assert.equal(r.guide.bpm, 120, `passo ${step} ogni ${every}, seme ${seed}`);
        assert.ok(r.bpms.every((b) => b.bpm <= 120.5));
      }
    }
  }
});

test('guida: chi non la segue non viene trascinato', () => {
  const r = rehearse({ from: 110, goal: 125, seconds: 120, follows: false });
  const top = Math.max(...r.bpms.map((b) => b.bpm));
  console.log(`  chi suona resta a 110, la guida non supera ${top.toFixed(1)}; riallineamenti: ${r.realigned}`);
  assert.ok(top < 115);
  assert.ok(r.realigned > 0);
});

test('guida: se la banda rallenta, la guida la raggiunge', () => {
  const drift = (t) => (t > 40 && t < 60 ? 108 : null);
  const r = rehearse({ from: 118, goal: 120, seconds: 59, follows: true, drift });
  const last = r.bpms.at(-1);
  console.log(`  banda a 108, guida a ${last.bpm.toFixed(1)}`);
  assert.ok(r.realigned >= 1);
  assert.ok(Math.abs(last.bpm - 108) < 3);
});

test('guida: in silenzio tiene il tempo senza salire', () => {
  const tracker = new TempoTracker();
  march({ beats: 12, bpmAt: steady(110), jitter: 0 }).forEach((t) => tracker.hit(t));
  const guide = new Guide({ tracker, goal: 120, step: 2, every: 8, after: 8 });
  guide.advance(60);
  assert.ok(Math.abs(guide.bpm - 110) < 0.01);
});

test('guida: i click partono in fase coi colpi', () => {
  const tracker = new TempoTracker();
  const hits = march({ beats: 40, bpmAt: steady(115), jitter: 0 });
  hits.slice(0, 20).forEach((t) => tracker.hit(t));
  const guide = new Guide({ tracker, goal: 115, step: 2, every: 16, after: hits[19] + 0.3 });
  const clicks = guide.advance(hits[30]);
  clicks.forEach((c, i) => assert.ok(Math.abs(c - hits[20 + i]) < 0.001));
});

test('palla: fase zero su ogni passo, anche al cambio di tempo e prima del primo passo', () => {
  const tracker = new TempoTracker();
  march({ beats: 12, bpmAt: steady(110), jitter: 0 }).forEach((t) => tracker.hit(t));
  const guide = new Guide({ tracker, goal: 120, step: 5, every: 4, after: 8 });
  guide.followed = () => true;
  const start = guide.next;
  assert.ok(Math.abs(guide.phase(start - 30 / guide.bpm) - 0.5) < 1e-6); // già in volo prima del primo passo
  let now = start;
  for (let n = 0; n < 12; n++) {
    guide.advance(now + 0.25);
    const next = [...guide.beats, guide.next].find((b) => b > now + 1e-9);
    assert.ok(guide.phase(now + 1e-6) < 0.001);
    assert.ok(Math.abs(guide.phase((now + next) / 2) - 0.5) < 1e-6);
    assert.ok(guide.phase(next - 1e-4) > 0.999);
    now = next;
  }
  assert.equal(guide.bpm, 120);
});

test('precisione: scarto e dispersione noti vengono ritrovati', () => {
  const random = rng(4);
  const tracker = new TempoTracker();
  march({ beats: 12, bpmAt: steady(120), jitter: 0 }).forEach((t) => tracker.hit(t));
  const guide = new Guide({ tracker, goal: 120, step: 2, every: 16, after: 8 });
  assert.equal(guide.summary(), null);
  for (let i = 0; i < 200; i++) {
    const beat = guide.next;
    guide.advance(beat);
    guide.hit(beat + 0.03 + 0.02 * gauss(random));
  }
  const { hits, offset, spread, realigned } = guide.summary();
  assert.equal(hits, 200);
  assert.ok(Math.abs(offset - 0.03) < 0.005);
  assert.ok(Math.abs(spread - 0.0135) < 0.004); // metà dei colpi: 0,67 volte la deviazione standard
  assert.equal(realigned, 0);
});

// ---------- ritardo cuffie ----------

test('ritardo: misurato da 0 a 400 ms, rifiutato se i colpi sono a caso', () => {
  const random = rng(9);
  const clicks = Array.from({ length: 16 }, (_, i) => 2 + i * 0.6);
  for (const delay of [0, 0.05, 0.18, 0.4]) {
    const hits = clicks.map((c) => c + delay + 0.015 * gauss(random));
    const measured = measureDelay(clicks, hits, 0.6);
    console.log(`  vero ${delay * 1000} ms, misurato ${(measured * 1000).toFixed(0)} ms`);
    assert.ok(Math.abs(measured - delay) < 0.015);
  }
  assert.equal(measureDelay(clicks, clicks.slice(0, 5), 0.6), null);
  assert.equal(measureDelay(clicks, clicks.map((c) => c + random() * 0.6), 0.6), null);
});
