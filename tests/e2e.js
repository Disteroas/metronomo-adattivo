// Prova dell'app intera in Chrome vero, senza dipendenze (protocollo DevTools via WebSocket).
//   node tests/e2e.js            prova la copia locale
//   node tests/e2e.js <url>      prova il sito pubblicato
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './server.js';
import { claps, march, render, wav } from './synth.js';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const shots = fileURLToPath(new URL('./shots', import.meta.url));
const remote = process.argv[2];
const PORT = 8137;
const URL_ = remote ?? `http://localhost:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `  [${detail}]`}`);
}

// ---------- Chrome ----------

async function launch({ audioFile, allowMic = true } = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'metronomo-'));
  const args = ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run',
    '--mute-audio', '--use-fake-device-for-media-stream', 'about:blank'];
  if (allowMic) args.push('--use-fake-ui-for-media-stream');
  // Il servizio audio di Chrome gira isolato e non leggerebbe il file: qui si apre solo per il profilo di prova.
  if (audioFile) args.push(`--use-file-for-fake-audio-capture=${audioFile}%noloop`, '--disable-features=AudioServiceSandbox');
  const chrome = spawn(CHROME, args, { stdio: 'ignore' });
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').then((s) => s.split('\n')[0], () => null);
  }
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => { socket.onopen = r; });
  let id = 0;
  const waiting = new Map();
  const errors = [];
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const { resolve, reject } = waiting.get(m.id);
      if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject });
    setTimeout(() => reject(new Error(`Chrome non risponde: ${method}`)), 20000).unref();
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
    return r.result.value;
  };
  await send('Runtime.enable');
  await send('Page.enable');
  const page = {
    send, run, errors,
    inject: (source) => send('Page.addScriptToEvaluateOnNewDocument', { source }),
    size: (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true }),
    open: async () => { await send('Page.navigate', { url: URL_ }); await sleep(900); },
    center: (selector) => run(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2]; })()`),
    press: async (selector, hold = 0) => {
      const [x, y] = await page.center(selector);
      const mouse = (type) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      await mouse('mousePressed');
      await sleep(hold);
      await mouse('mouseReleased');
      await sleep(60);
    },
    text: (selector) => run(`document.querySelector('${selector}').innerText.trim()`),
    data: (key) => run(`document.body.dataset.${key} ?? null`),
    until: async (expression, ms) => {
      const end = Date.now() + ms;
      while (Date.now() < end) { if (await run(expression)) return true; await sleep(50); }
      return false;
    },
    shot: async (name) => {
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(shots, `${name}.png`), Buffer.from(data, 'base64'));
    },
    close: async () => { socket.close(); chrome.kill(); await sleep(400); await rm(profile, { recursive: true, force: true, maxRetries: 5 }); },
  };
  return page;
}

// ---------- spie e suonatore simulato, iniettati prima dell'app ----------

// Annota ogni click (istante di partenza) e, sul microfono grezzo, i colpi veri:
// oracolo indipendente dall'app, primo campione sopra soglia.
const SPY = `(() => {
  window.spy = { clicks: [], seen: [], real: [], heardUntil: 0, ctx: null, tracks: [] };
  const Native = window.AudioContext;
  window.AudioContext = class extends Native { constructor(o) { super(o); spy.ctx = this; } };
  const start = AudioBufferSourceNode.prototype.start;
  const stop = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.start = function (at) {
    if (!this.drum) { this.at = at; spy.clicks.push({ at, node: this }); }
    return start.call(this, at);
  };
  AudioBufferSourceNode.prototype.stop = function () {
    spy.clicks = spy.clicks.filter((c) => c.node !== this);
    return stop.call(this);
  };
  // Occhio: istante in cui la palla, vista da fuori, smette di scendere e risale.
  let height = null, falling = false, before = 0;
  (function look() {
    requestAnimationFrame(look);
    const rail = document.getElementById('rail');
    if (!rail || !spy.ctx || !document.body.hasAttribute('data-guide')) { height = null; return; }
    const h = -new DOMMatrix(getComputedStyle(rail).transform).f;
    const now = spy.ctx.currentTime;
    if (height !== null) {
      if (h > height && falling) spy.seen.push(h < height + 1 ? now : before);
      falling = h < height;
    }
    height = h; before = now;
  })();
  const create = Native.prototype.createMediaStreamSource;
  Native.prototype.createMediaStreamSource = function (stream) {
    const node = create.call(this, stream);
    spy.tracks.push(stream.getAudioTracks()[0]);
    if (window.RECORD) {
      const tap = this.createScriptProcessor(1024, 1, 1);
      tap.onaudioprocess = (e) => {
        const d = e.inputBuffer.getChannelData(0);
        const from = e.playbackTime - 2 * 1024 / this.sampleRate;
        for (let i = 0; i < d.length; i++) {
          const t = from + i / this.sampleRate;
          if (Math.abs(d[i]) > 0.15 && !(t - spy.real.at(-1) < 0.3)) spy.real.push(t);
        }
        spy.heardUntil = from + d.length / this.sampleRate;
      };
      node.connect(tap).connect(this.destination);
    }
    return node;
  };
})();`;

// Suonatore: sente ogni click HEAR secondi dopo la partenza; senza click tiene BPM.
// Causale, come una persona: confronta il colpo già dato col click sentito e corregge il prossimo.
const DRUMMER = (bpm, hear, follows = true) => `(() => {
  window.drummer = { bpm: ${bpm}, hear: ${hear}, follows: ${follows}, hits: [], playing: true };
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = spy.ctx, sr = ctx.sampleRate, out = ctx.createMediaStreamDestination();
    const drum = ctx.createBuffer(1, sr * 0.6, sr), d = drum.getChannelData(0);
    for (let i = 0; i < d.length; i++) { const t = i / sr; d[i] = 0.7 * Math.min(1, t / 0.003) * Math.exp(-t / 0.14) * Math.sin(390 * t); }
    const hiss = ctx.createBuffer(1, sr, sr), h = hiss.getChannelData(0); // un microfono vero non è mai a zero
    for (let i = 0; i < sr; i++) h[i] = 0.0005 * (2 * Math.random() - 1);
    const noise = ctx.createBufferSource(); noise.drum = true; noise.buffer = hiss; noise.loop = true; noise.connect(out); noise.start(0);
    let next = ctx.currentTime + 0.5;
    clearInterval(window.drumTimer);
    window.drumTimer = setInterval(() => {
      while (next < ctx.currentTime + 0.1) {
        const p = 60 / drummer.bpm;
        if (drummer.playing) {
          const s = ctx.createBufferSource(); s.drum = true; s.buffer = drum; s.connect(out);
          const at = next + (Math.random() - 0.5) * 0.02; s.start(at); drummer.hits.push(at);
        }
        let after = next + p;
        const last = drummer.last;
        const heard = (drummer.eyes ? spy.seen : spy.clicks.map((c) => c.at + drummer.hear)).filter((t) => t <= next + 0.1);
        if (drummer.follows && heard.length && last) {
          const e = heard.reduce((a, b) => Math.abs(b - last) < Math.abs(a - last) ? b : a) - last;
          if (Math.abs(e) < p / 2) { after += 0.5 * e; drummer.bpm = 60 / (p + 0.08 * e); }
        }
        drummer.last = next;
        next = after;
      }
    }, 20);
    return out.stream;
  };
})();`;

const FAKE_DEVICES = `(() => {
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  window.asked = [];
  navigator.mediaDevices.enumerateDevices = async () => [
    { kind: 'audioinput', deviceId: 'pods', label: 'AirPods Pro' },
    { kind: 'audioinput', deviceId: 'phone', label: 'Microfono iPhone' }];
  navigator.mediaDevices.getUserMedia = async (c) => {
    const id = c.audio.deviceId?.exact ?? 'pods';
    asked.push(id);
    const s = await real({ audio: true });
    Object.defineProperty(s.getAudioTracks()[0], 'label', { value: id === 'phone' ? 'Microfono iPhone' : 'AirPods Pro' });
    return s;
  };
})();`;

const median = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
const gapsOf = (v) => v.slice(1).map((t, i) => t - v[i]);

// ---------- prove ----------

async function withPage(options, scripts, body) {
  const page = await launch(options);
  try {
    await page.size(390, 844);
    for (const s of scripts) await page.inject(s);
    await page.open();
    await body(page);
    check('nessuna eccezione nella pagina', page.errors.length === 0, page.errors.join(' | '));
  } finally {
    await page.close();
  }
}

await mkdir(shots, { recursive: true });
let server = remote ? null : await serve(PORT);

console.log('\n# Microfono vero di Chrome, file audio a 112 BPM');
const hits = march({ beats: 110, bpmAt: () => 112, start: 1, jitter: 0.006 });
const file = join(tmpdir(), 'metronomo-112.wav');
await writeFile(file, wav(render({ hits, seconds: 60 })));
await withPage({ audioFile: file }, ['window.RECORD = true;', SPY], async (page) => {
  check('da fermo invita a iniziare', (await page.text('#number')) === 'Inizia');
  await page.shot('01-inizio');
  await page.press('#stage');
  check('si aggancia', await page.until(`/^\\d+$/.test(document.getElementById('number').textContent)`, 9000));
  await sleep(5000);
  const seen = [];
  for (let i = 0; i < 30; i++) { seen.push(Number(await page.text('#number'))); await sleep(100); }
  check('mostra 112 (±1)', seen.every((n) => Math.abs(n - 112) <= 1), [...new Set(seen)].join(','));
  check('distanza dall\'obiettivo', /^[789] sotto l'obiettivo$/.test(await page.text('#message-text')), await page.text('#message-text'));
  check('senza guida niente palla e niente barre', await page.run(`document.getElementById('lane').offsetHeight === 0 && !document.getElementById('steps')`));
  await page.shot('02-misura');
  const from = await page.run('spy.ctx.currentTime');
  await page.press('#stage');
  check('il tocco avvia la guida', (await page.text('#hint')).startsWith('Guida a 112, obiettivo 120'), await page.text('#hint'));
  await sleep(6500);
  const { clicks, seen: lands, real, until } = await page.run('({ seen: spy.seen, clicks: spy.clicks.map((c) => c.at), real: spy.real, until: spy.heardUntil })');
  const offsets = clicks.filter((c) => c + 0.18 < until - 0.1).map((c) => {
    const heard = c + 0.18;
    return heard - real.reduce((a, b) => (Math.abs(b - heard) < Math.abs(a - heard) ? b : a));
  });
  const landings = lands.filter((t) => t < until - 0.2).map((t) => t + 0.04)
    .map((t) => t - real.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a)));
  check('la palla tocca terra sui colpi veri', landings.length >= 8 && landings.every((o) => Math.abs(o) < 0.05),
    `${landings.length} rimbalzi, mediana ${(median(landings) * 1000).toFixed(0)} ms, massimo ${(Math.max(...landings.map(Math.abs)) * 1000).toFixed(0)} ms`);
  check('il primo click arriva subito', clicks[0] - from < 1, `${(clicks[0] - from).toFixed(2)} s`);
  check('click (più ritardo cuffie) sui colpi veri', offsets.length >= 8 && offsets.every((o) => Math.abs(o) < 0.04),
    `${offsets.length} click, mediana ${(median(offsets) * 1000).toFixed(0)} ms, massimo ${(Math.max(...offsets.map(Math.abs)) * 1000).toFixed(0)} ms`);
  await page.press('#stage');
  const n = await page.run('spy.clicks.filter((c) => c.at > spy.ctx.currentTime).length');
  check('il secondo tocco ferma la guida e toglie i click in coda', n === 0 && (await page.data('cue')) === 'none');
  await page.press('#mic');
  check('il tasto microfono lo spegne davvero', (await page.run('spy.tracks.every((t) => t.readyState === "ended")'))
    && (await page.text('#status')) === 'Microfono spento' && (await page.text('#number')) === 'Inizia');
});

console.log('\n# Battito di mani a 104 BPM');
const handsFile = join(tmpdir(), 'metronomo-mani.wav');
const clapped = march({ beats: 24, bpmAt: () => 104, start: 5, jitter: 0.015 });
await writeFile(handsFile, wav(claps({ hits: clapped, seconds: 40, gain: 0.15 })));
await withPage({ audioFile: handsFile }, [SPY], async (page) => {
  await page.press('#stage');
  check('prima dei colpi: «Suona»', await page.until(`document.getElementById('message-text').textContent === 'Suona'`, 3000));
  check('primi colpi: «Ti sento»', await page.until(`document.getElementById('message-text').textContent === 'Ti sento'`, 9000));
  check('mani: compare il BPM', await page.until(`/^\\d+$/.test(document.getElementById('number').textContent)`, 6000));
  await sleep(6000);
  check('mani: 104 (±2)', Math.abs(Number(await page.text('#number')) - 104) <= 2, await page.text('#number'));
  await page.press('#stage');
  await sleep(2500);
  check('mani: la guida parte', (await page.run('spy.clicks.length')) >= 3 && (await page.text('#hint')).startsWith('Guida a 10'), await page.text('#hint'));
});
await rm(handsFile);

console.log('\n# Microfono muto (come può capitare con le cuffie Bluetooth)');
await withPage({}, [SPY, `navigator.mediaDevices.getUserMedia = async () => spy.ctx.createMediaStreamDestination().stream;`], async (page) => {
  await page.press('#stage');
  check('lo dice', await page.until(`document.getElementById('message-text').textContent === 'Il microfono è muto'`, 6000), await page.text('#hint'));
  await page.shot('12-muto');
});

console.log('\n# Suonatore che segue il click: 110 -> 116, 2 BPM ogni 8 passi');
await withPage({}, [`localStorage.setItem('metronomo-adattivo', JSON.stringify({ goal: 116, step: 2, every: 8, delay: 200 }));`, SPY, DRUMMER(110, 0.2)], async (page) => {
  await page.press('#stage');
  await sleep(200);
  await page.press('#stage');
  check('senza ancora un tempo la guida non parte', (await page.run('spy.clicks.length')) === 0);
  await page.until(`/^\\d+$/.test(document.getElementById('number').textContent)`, 6000);
  await sleep(3000);
  await page.press('#stage');
  check('arriva a 116', await page.until(`document.getElementById('hint').textContent.startsWith("Guida a 116, l'obiettivo")`, 45000), await page.text('#hint'));
  await sleep(6000);
  const clicks = await page.run('spy.clicks.map((c) => c.at)');
  const bpms = gapsOf(clicks).map((g) => Math.round(60 / g));
  check('i click salgono a gradini, senza salti', bpms.every((b, i) => i === 0 || (b - bpms[i - 1] >= 0 && b - bpms[i - 1] <= 3)), [...new Set(bpms)].join(' '));
  check('il suonatore è arrivato lì', Math.abs((await page.run('drummer.bpm')) - 116) < 1.5, (await page.run('drummer.bpm')).toFixed(1));
  check('segnale verde «A tempo»', (await page.data('cue')) === 'ok' && (await page.text('#message-text')) === 'A tempo', await page.text('#message-text'));
  await page.shot('03-a-tempo');

  for (const [w, h] of [[390, 844], [320, 568], [844, 390], [667, 375], [1280, 800]]) {
    await page.size(w, h);
    await sleep(250);
    const bad = await page.run(`(() => { const out = [];
      if (!/^1\\d\\d$/.test(document.getElementById('number').textContent)) out.push('manca il numero');
      for (const s of ['#number', '#message', '#hint', '#goal', '#goal-up', '#goal-down', '#mic', '#open-settings', '#ball', '#floor']) {
        const r = document.querySelector(s).getBoundingClientRect();
        if (r.left < 0 || r.top < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) out.push(s + ' fuori');
      }
      const box = (s) => document.querySelector(s).getBoundingClientRect();
      const lane = box('#lane'), text = box('#reading'); // la corsa della palla non deve coprire il testo
      if (lane.top < text.bottom && lane.left < text.right) out.push('palla sul testo');
      const travel = document.getElementById('rail').offsetHeight;
      if (travel < 80) out.push('corsa troppo corta: ' + travel);
      if (box('#hint').bottom > box('#stage').bottom + 0.5) out.push('testo oltre la zona centrale');
      return out.join(', '); })()`);
    check(`impaginazione ${w}x${h}`, bad === '', bad);
    await page.shot(`09-${w}x${h}`);
  }
  await page.size(390, 844);
  await page.run('drummer.follows = false; drummer.bpm = 106; 0');
  check('la banda rallenta: compare «Accelera»', await page.until(`document.body.dataset.cue === 'up'`, 6000));
  await sleep(350);
  await page.shot('04-accelera');
  check('la guida la raggiunge', await page.until(`/^Guida a 10[5678],/.test(document.getElementById('hint').textContent)`, 9000), await page.text('#hint'));
  await sleep(4000);
  const after = await page.run('({ c: spy.clicks.map((c) => c.at), h: drummer.hits })');
  const off = after.c.filter((c) => c + 0.2 < after.h.at(-1)).slice(-4).map((c) => { const e = c + 0.2; return Math.min(...after.h.map((h) => Math.abs(h - e))); });
  check('di nuovo in fase coi colpi', off.every((o) => o < 0.09), off.map((o) => (o * 1000).toFixed(0)).join(' ') + ' ms');
  check('nessun doppio click nel riallineamento', gapsOf(after.c).every((g) => g > 0.25), Math.min(...gapsOf(after.c)).toFixed(2) + ' s');
  await page.run('drummer.bpm = 114; 0');
  check('la banda accelera: compare «Rallenta»', await page.until(`document.body.dataset.cue === 'down'`, 6000));
  await sleep(350);
  await page.shot('05-rallenta');
  await page.run('drummer.playing = false; 0');
  check('silenzio: «Non ti sento»', await page.until(`document.getElementById('message-text').textContent === 'Non ti sento'`, 6000));
  await page.press('#stage');
  check('silenzio lungo: torna in attesa', await page.until(`document.getElementById('message-text').textContent === 'Suona'`, 6000));
});

console.log('\n# Solo con gli occhi: click spento, il suonatore vede la palla e basta, 110 -> 116');
await withPage({}, [`localStorage.setItem('metronomo-adattivo', JSON.stringify({ goal: 116, step: 2, every: 8, click: false }));`, SPY, DRUMMER(110, 0)], async (page) => {
  await page.run('drummer.eyes = true; 0');
  await page.press('#stage');
  await page.until(`/^\\d+$/.test(document.getElementById('number').textContent)`, 6000);
  await sleep(3000);
  await page.press('#stage');
  check('arriva a 116 guardando', await page.until(`document.getElementById('hint').textContent.startsWith("Guida a 116, l'obiettivo")`, 45000), await page.text('#hint'));
  await sleep(6000);
  check('il suonatore è arrivato lì', Math.abs((await page.run('drummer.bpm')) - 116) < 1.5, (await page.run('drummer.bpm')).toFixed(1));
  check('nessun click emesso', (await page.run('spy.clicks.length')) === 0);
  await page.press('#stage');
  await page.press('#open-settings');
  check('la precisione è riportata', /^Ultima guida, solo schermo: \d+ colpi, metà entro ±\d+ ms/.test(await page.text('#last-run')), await page.text('#last-run'));
  await page.shot('13-precisione');
});

console.log('\n# Interruzione, ripresa, misura del ritardo');
await withPage({}, [SPY, DRUMMER(100, 0.23)], async (page) => {
  await page.press('#stage');
  await page.until(`/^\\d+$/.test(document.getElementById('number').textContent)`, 6000);
  await page.run('spy.ctx.suspend()');
  check('audio interrotto: propone di riprendere', await page.until(`document.getElementById('number').textContent === 'Riprendi'`, 1000));
  await page.shot('06-riprendi');
  await page.press('#stage');
  check('un tocco e torna a misurare', await page.until(`/^\\d+$/.test(document.getElementById('number').textContent)`, 7000));
  await page.press('#open-settings');
  await page.shot('07-impostazioni');
  await page.press('#calibrate');
  await page.shot('08-calibrazione');
  check('la misura finisce', await page.until(`document.getElementById('calibration').textContent.startsWith('Fatto')`, 22000), await page.text('#calibration'));
  const { c, h } = await page.run('({ c: spy.clicks.map((c) => c.at), h: drummer.hits })');
  const truth = median(c.slice(10, 26).map((k) => h.reduce((a, b) => (Math.abs(b - k - 0.23) < Math.abs(a - k - 0.23) ? b : a)) - k));
  const got = Number(await page.run(`document.getElementById('delay').value`)) / 1000;
  check('ritardo misurato corretto', got - truth > -0.01 && got - truth < 0.05, `vero ${(truth * 1000).toFixed(0)} ms, misurato ${got * 1000} ms (compreso il microfono)`);
  await page.press('#calibrate');
  await sleep(300);
  await page.press('#calibrate');
  check('si può annullare', (await page.text('#calibration')) === 'Misura annullata.');
  await page.run('drummer.playing = false; 0');
  await page.press('#calibrate');
  check('senza colpi la misura è rifiutata', await page.until(`document.getElementById('calibration').classList.contains('error')`, 22000));
  check('e il valore precedente resta', Number(await page.run(`document.getElementById('delay').value`)) / 1000 === got);
});

console.log('\n# Comandi, memoria, impaginazione, uso senza rete');
await withPage({}, [SPY], async (page) => {
  const goal = async () => Number(await page.text('#goal'));
  await page.press('#goal-down');
  check('meno: 120 -> 119', (await goal()) === 119);
  await page.press('#goal-up');
  await page.press('#goal-up');
  check('più: -> 121', (await goal()) === 121);
  await page.press('#goal-up', 1000);
  const held = await goal();
  check('tenendo premuto continua', held > 124 && held < 131, held);
  await page.press('#goal-up', 5000);
  check('si ferma a 160', (await goal()) === 160 && await page.run(`document.getElementById('goal-up').disabled`));
  await page.press('#goal-down', 9000);
  check('si ferma a 80', (await goal()) === 80);
  await page.press('#open-settings');
  await page.run(`(() => { for (const [id, v] of [['step', 3], ['every', 32], ['delay', 145], ['sensitivity', 8]]) {
    const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input')); } })()`);
  await page.run(`document.querySelector('.primary').scrollIntoView()`);
  await page.press('.primary');
  check('«Fatto» chiude le impostazioni', !(await page.run(`document.getElementById('settings').open`)));
  await page.open();
  check('le impostazioni restano dopo la ricarica', (await page.run(`['step','every','delay','sensitivity'].map((i) => document.getElementById(i).value).join()`)) === '3,32,145,8' && (await goal()) === 80);

  await page.press('#stage');
  await sleep(600);
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await sleep(300);
  await page.shot('10-scuro');

  await page.run('navigator.serviceWorker.ready.then(() => 0)');
  await sleep(800);
  if (server) { server.closeAllConnections(); await new Promise((r) => server.close(r)); server = null; }
  else await page.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await page.open();
  check('senza rete si apre lo stesso', (await page.text('#number')) === 'Inizia');
  await page.press('#stage');
  check('senza rete ascolta', await page.until(`document.body.dataset.state === 'listening'`, 4000));
});
if (!remote) server = await serve(PORT);

console.log('\n# Scelta del microfono con le AirPods collegate');
await withPage({}, [SPY, FAKE_DEVICES], async (page) => {
  await page.press('#stage');
  await page.until(`document.body.dataset.state === 'listening'`, 4000);
  check('passa da solo al microfono del telefono', (await page.run('asked.join()')) === 'pods,phone' && (await page.text('#status')).startsWith('Microfono iPhone'), await page.text('#status'));
  await page.run(`(() => { const e = document.getElementById('input'); e.value = 'pods'; e.dispatchEvent(new Event('change')); })()`);
  await sleep(500);
  check('la scelta manuale vince', (await page.text('#status')).startsWith('AirPods Pro'));
  await page.run(`(() => { const e = document.getElementById('input'); e.value = 'phone'; e.dispatchEvent(new Event('change'));
    document.getElementById('mic').click(); })()`);
  await sleep(500);
  check('comandi durante il cambio: un solo microfono aperto', (await page.run('spy.tracks.filter((t) => t.readyState === "live").length')) === 1);
  await page.press('#mic');
  check('e si spegne', await page.run('spy.tracks.every((t) => t.readyState === "ended")'));
});

console.log('\n# Microfono negato');
await withPage({ allowMic: false }, [`navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('no', 'NotAllowedError'); };`], async (page) => {
  await page.press('#stage');
  await sleep(500);
  check('lo dice e spiega come rimediare', (await page.text('#number')) === 'Riprova' && (await page.text('#hint')).includes('Consentilo'), await page.text('#hint'));
  await page.shot('11-negato');
});

server?.close();
await rm(file);
console.log(failures ? `\n${failures} prove fallite` : '\nTutte le prove superate');
process.exit(failures ? 1 : 0);
