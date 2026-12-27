import { Ear } from './core/ear.js';
import { MIN_BPM, MAX_BPM } from './core/tempo.js';
import { Guide, measureDelay } from './core/guide.js';

const $ = (id) => document.getElementById(id);

// ---------- impostazioni ----------

const STORE = 'metronomo-adattivo';
const settings = { goal: 120, step: 2, every: 16, click: true, delay: 180, calibrated: false, sensitivity: 5, input: '' };
try {
  Object.assign(settings, JSON.parse(localStorage.getItem(STORE)));
} catch { /* memoria non disponibile o illeggibile: valgono i valori iniziali */ }

function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify(settings));
  } catch { /* navigazione privata: le impostazioni durano quanto la pagina */ }
}

// ---------- stato ----------

let state = 'idle'; // idle | starting | listening | paused
let problem = '';   // testo dell'ultimo errore, mostrato da fermo
let ctx = null;
let mic = null;     // { stream, source, capture, label }
let ear = null;     // colpi e tempo; nuovo a ogni apertura del microfono
let lastSound = 0;  // ultimo istante con un segnale, anche minimo
let clickSound = null;
let wakeLock = null;
let guide = null;
let calibration = null; // { clicks, hits, start }
let scheduled = [];     // click in attesa: { source, at }

const delay = () => settings.delay / 1000;

// La palla tocca terra un po' prima del passo: compensa il ritardo dello schermo e quello del microfono.
// Stima, non misurata sul telefono: si corregge con lo scarto mostrato in «Ultima guida».
const SCREEN_LEAD = 0.04;
let lastRun = null; // { click, hits, offset, spread, realigned }

// ---------- audio ----------

const PROCESSING_OFF = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
const PHONE_MIC = /iphone|ipad|built-?in|integrat|incorporat|internal|interno|macbook/i;

async function openStream(deviceId) {
  const device = deviceId ? { deviceId: { exact: deviceId } } : {};
  for (const audio of [{ ...PROCESSING_OFF, ...device }, PROCESSING_OFF, true]) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio });
    } catch (error) {
      if (error.name !== 'OverconstrainedError' && error.name !== 'NotFoundError') throw error;
      if (audio === true) throw error;
    }
  }
}

const listInputs = async () =>
  (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId);

async function openMic() {
  closeMic();
  let stream = await openStream(settings.input);
  const inputs = await listInputs();
  // Con le AirPods collegate il sistema può scegliere il loro microfono: serve quello appoggiato alla cassa.
  const phone = inputs.find((d) => PHONE_MIC.test(d.label));
  if (!settings.input && phone && !PHONE_MIC.test(stream.getAudioTracks()[0].label)) {
    stream.getTracks().forEach((t) => t.stop());
    stream = await openStream(phone.deviceId);
  }
  const track = stream.getAudioTracks()[0];
  track.onended = () => pause();
  const source = ctx.createMediaStreamSource(stream);
  const capture = new AudioWorkletNode(ctx, 'capture');
  capture.port.onmessage = ({ data }) => listen(data);
  source.connect(capture).connect(ctx.destination); // uscita muta: serve solo a tenerlo in funzione
  ear = new Ear(ctx.sampleRate, settings.sensitivity);
  lastSound = ctx.currentTime;
  mic = { stream, source, capture, label: track.label || 'Microfono attivo' };
  showInputs(inputs);
}

// Cambio di microfono durante l'ascolto. Finché è in corso lo stato è 'starting': nessun comando si accavalla.
async function reopenMic() {
  stopGuide();
  endCalibration('Misura interrotta. Riprova.', true);
  state = 'starting';
  try {
    await openMic();
    state = 'listening';
  } catch {
    state = 'paused';
  }
}

function closeMic() {
  if (!mic) return;
  mic.capture.port.onmessage = null;
  mic.source.disconnect();
  mic.capture.disconnect();
  mic.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  mic = null;
}

function makeClick() {
  const buffer = ctx.createBuffer(1, Math.round(ctx.sampleRate * 0.05), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    const t = i / ctx.sampleRate;
    data[i] = 0.9 * Math.sin(2 * Math.PI * 1600 * t) * Math.exp(-t / 0.009);
  }
  return buffer;
}

async function start() {
  state = 'starting';
  problem = '';
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
      throw new DOMException('', 'NotSupportedError');
    }
    if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
    if (!ctx) {
      const created = new AudioContext({ latencyHint: 'interactive' });
      created.resume(); // va chiamato dentro il tocco, prima di ogni attesa
      await created.audioWorklet.addModule('core/capture-worklet.js');
      ctx = created;
      ctx.onstatechange = () => { if (ctx.state !== 'running') pause(); };
      clickSound = makeClick();
    }
    ctx.resume();
    await openMic();
    await ctx.resume();
    state = 'listening';
    keepScreenOn();
    return true;
  } catch (error) {
    closeMic();
    state = 'idle';
    problem = {
      NotAllowedError: 'Il microfono è bloccato. Consentilo nelle impostazioni del browser, poi tocca per riprovare.',
      NotFoundError: 'Non trovo nessun microfono. Collegane uno e tocca per riprovare.',
      NotReadableError: 'Il microfono è occupato da un\'altra app. Chiudila e tocca per riprovare.',
      NotSupportedError: 'Questo browser non può ascoltare. Apri la pagina con Safari o Chrome aggiornati.',
    }[error.name] ?? 'L\'audio non è partito. Tocca per riprovare.';
    console.error(error);
    return false;
  }
}

function stop() {
  state = 'idle';
  problem = '';
  stopGuide();
  endCalibration('');
  closeMic();
  ctx.suspend();
  wakeLock?.release();
  wakeLock = null;
}

// Telefonata, blocco schermo, cuffie scollegate: si riparte con un tocco.
function pause() {
  if (state !== 'listening') return;
  state = 'paused';
  stopGuide();
  endCalibration('Misura interrotta. Riprova.', true);
}

async function keepScreenOn() {
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    wakeLock = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden || state !== 'listening') return;
  if (ctx.state !== 'running') pause();
  else keepScreenOn();
});

let knownInputs = '';
navigator.mediaDevices?.addEventListener('devicechange', async () => {
  const inputs = await listInputs();
  const signature = inputs.map((d) => d.deviceId).join();
  if (state === 'listening' && signature !== knownInputs) reopenMic();
});

// ---------- dai campioni ai colpi ----------

function listen({ samples, time }) {
  if (state !== 'listening') return;
  if (samples.some((s) => Math.abs(s) > 1e-5)) lastSound = time;
  const hits = ear.process(samples, time);
  if (guide) guide.tracker = ear.tracker;
  for (const { t, beat } of hits) {
    if (calibration) {
      calibration.hits.push(t);
    } else if (beat && guide?.hit(t)) {
      // Chi suona è andato altrove: via i click già in coda, si riparte dal suo tempo.
      cancelClicks();
      guide.align(ctx.currentTime + delay() + 0.1);
    }
  }
}

// ---------- click ----------

function playClick(at) {
  if (at < ctx.currentTime) return;
  const source = ctx.createBufferSource();
  source.buffer = clickSound;
  source.connect(ctx.destination);
  source.start(at);
  scheduled = scheduled.filter((c) => c.at > ctx.currentTime);
  scheduled.push({ source, at });
}

function cancelClicks() {
  scheduled.filter((c) => c.at > ctx.currentTime).forEach((c) => c.source.stop());
  scheduled = [];
}

setInterval(() => {
  if (!guide) return;
  // Il click parte in anticipo del ritardo delle cuffie, così si sente sul passo.
  for (const beat of guide.advance(ctx.currentTime + delay() + 0.25)) {
    if (settings.click) playClick(beat - delay());
  }
}, 50);

function startGuide() {
  guide = new Guide({
    tracker: ear.tracker,
    goal: settings.goal,
    step: settings.step,
    every: settings.every,
    after: ctx.currentTime + delay() + 0.1,
  });
}

function stopGuide() {
  if (!guide) return;
  const run = guide.summary();
  if (run) lastRun = { ...run, click: settings.click };
  guide = null;
  cancelClicks();
}

// ---------- misura del ritardo ----------

const CAL_PERIOD = 0.6;
const CAL_WARMUP = 10; // il tempo di entrare a tempo anche partendo fuori fase
const CAL_CLICKS = 16;

async function calibrate() {
  if (state === 'starting') return;
  if (calibration) {
    endCalibration('Misura annullata.');
    return;
  }
  if (state !== 'listening' && !(await start())) {
    say(problem, true);
    return;
  }
  stopGuide();
  const first = ctx.currentTime + 1;
  const clicks = Array.from({ length: CAL_WARMUP + CAL_CLICKS }, (_, i) => first + i * CAL_PERIOD);
  clicks.forEach(playClick);
  calibration = { clicks: clicks.slice(CAL_WARMUP), hits: [], start: first };
  $('calibrate').textContent = 'Annulla';
}

function endCalibration(text, isError = false) {
  if (!calibration) return;
  calibration = null;
  cancelClicks();
  $('calibrate').textContent = 'Misura il ritardo';
  say(text, isError);
}

function updateCalibration() {
  const { clicks, hits } = calibration;
  const now = ctx.currentTime;
  if (now < clicks.at(-1) + CAL_PERIOD + 0.1) {
    const done = clicks.filter((c) => c <= now).length;
    say(done ? `Continua a battere: ${done} di ${CAL_CLICKS}` : 'Con le cuffie, batti sulla cassa insieme ai click.');
    return;
  }
  const measured = measureDelay(clicks, hits, CAL_PERIOD);
  if (measured === null) {
    endCalibration('Non ho sentito abbastanza colpi a tempo. Riprova battendo più forte, un colpo per click.', true);
    return;
  }
  settings.delay = Math.min(500, Math.round(measured * 200) * 5);
  settings.calibrated = true;
  save();
  showSettings();
  endCalibration(`Fatto: ${settings.delay} ms.`);
}

function say(text, isError = false) {
  if ($('calibration').textContent !== text) $('calibration').textContent = text;
  $('calibration').classList.toggle('error', isError);
}

// ---------- schermo ----------

let shownBpm = null;
let cue = 'none';

// Il numero cambia solo quando la misura si è spostata davvero: niente sfarfallio fra due interi.
function displayBpm() {
  const { tracker } = ear;
  if (shownBpm === null || Math.abs(tracker.bpm - shownBpm) > 0.7) shownBpm = Math.round(tracker.bpm);
  return shownBpm;
}

function currentCue() {
  if (!guide || !ear.tracker.locked) return 'none';
  const gap = guide.bpm - ear.tracker.bpm;
  const limit = cue === 'up' || cue === 'down' ? 1 : 2; // si entra a 2 BPM, si esce a 1
  if (gap > limit) return 'up';
  if (gap < -limit) return 'down';
  return 'ok';
}

function view() {
  if (state === 'idle' && problem) return { number: 'Riprova', message: 'Non sto ascoltando', hint: problem };
  if (state === 'idle') {
    return { number: 'Inizia', message: 'Appoggia il telefono sulla cassa', hint: 'Uso il microfono. L\'audio resta sul telefono.' };
  }
  if (state === 'starting') return { number: '– –', message: 'Accendo il microfono', hint: '' };
  if (state === 'paused') return { number: 'Riprendi', message: 'Ascolto interrotto', hint: 'Tocca per ricominciare.' };

  const { tracker } = ear;
  const silence = tracker.locked ? (ctx.currentTime - tracker.lastBeat.t) / tracker.period : Infinity;
  if (silence > 9 && !guide) {
    shownBpm = null;
    if (ctx.currentTime - lastSound > 3) {
      return { number: '– –', message: 'Il microfono è muto', hint: 'Spegnilo e riaccendilo, o scegli un altro ingresso nelle impostazioni.' };
    }
    if (ctx.currentTime - ear.lastOnset < 3) {
      return { number: '– –', message: 'Ti sento', hint: 'Continua con colpi regolari: ne servono 4 di fila.' };
    }
    return { number: '– –', message: 'Suona', hint: 'Mi bastano 4 colpi regolari, sulla cassa o con le mani.' };
  }
  const number = tracker.locked ? displayBpm() : '– –';
  const stale = silence > 5;
  if (guide) {
    const target = Math.round(guide.bpm) === settings.goal
      ? `Guida a ${settings.goal}, l'obiettivo.`
      : `Guida a ${Math.round(guide.bpm)}, obiettivo ${settings.goal}.`;
    const message = stale ? 'Non ti sento' : { up: 'Accelera', down: 'Rallenta', ok: 'A tempo', none: 'Suona' }[cue];
    return { number, stale, message, hint: `${target} Tocca per fermare.` };
  }
  const gap = number - settings.goal;
  const message = stale ? 'Non ti sento'
    : gap === 0 ? 'Sei all\'obiettivo'
      : `${Math.abs(gap)} ${gap < 0 ? 'sotto' : 'sopra'} l'obiettivo`;
  return { number, stale, message, hint: 'Tocca per farti guidare.' };
}

const set = (id, text) => {
  if ($(id).textContent !== String(text)) $(id).textContent = text;
};

// L'orologio dell'audio avanza a scatti: per un moto fluido si usa quello della pagina, agganciato al primo.
let clockGap = 0;
function smoothTime() {
  const wall = performance.now() / 1000;
  const gap = ctx.currentTime - wall;
  clockGap = Math.abs(gap - clockGap) > 0.1 ? gap : Math.max(gap, clockGap - 2e-5);
  return wall + clockGap;
}

// La palla cade come un oggetto vero e tocca terra esattamente sul passo: la caduta fa prevedere il colpo.
function drawBall() {
  document.body.toggleAttribute('data-guide', guide !== null);
  if (!guide) return;
  const phase = guide.phase(smoothTime() + SCREEN_LEAD);
  $('rail').style.transform = `translateY(${-400 * phase * (1 - phase)}%)`;
  $('floor').classList.toggle('hit', phase < 0.2);
}

function draw() {
  requestAnimationFrame(draw);
  if (calibration) updateCalibration();
  cue = currentCue();
  const { number, message, hint, stale = false } = view();
  set('number', number);
  set('message-text', message);
  set('hint', hint);
  document.body.dataset.state = state;
  document.body.dataset.cue = stale ? 'none' : cue;
  document.body.toggleAttribute('data-stale', stale);

  drawBall();

  const active = state === 'listening';
  $('mic').setAttribute('aria-pressed', active);
  $('level').style.setProperty('--level', active ? Math.min(1, Math.sqrt(ear.level * 2)) : 0);
  set('status', active ? mic.label + (wakeLock ? '' : ' · lo schermo può spegnersi') : 'Microfono spento');
}

// ---------- comandi ----------

$('stage').addEventListener('click', () => {
  if (state === 'idle' || state === 'paused') start();
  else if (state !== 'listening') return;
  else if (guide) stopGuide();
  else if (ear.tracker.locked && ctx.currentTime - ear.tracker.lastBeat.t < 5 * ear.tracker.period) startGuide();
});

$('mic').addEventListener('click', () => {
  if (state === 'listening') stop();
  else if (state !== 'starting') start();
});

function changeGoal(by) {
  settings.goal = Math.max(MIN_BPM, Math.min(MAX_BPM, settings.goal + by));
  if (guide) guide.goal = settings.goal;
  save();
  showSettings();
}

// Un tocco cambia di 1; tenendo premuto continua.
for (const [id, by] of [['goal-down', -1], ['goal-up', 1]]) {
  let timer = null;
  let repeated = false;
  const release = () => clearInterval(timer);
  $(id).addEventListener('pointerdown', () => {
    repeated = false;
    clearInterval(timer);
    const from = performance.now();
    timer = setInterval(() => {
      if (performance.now() - from < 400) return;
      repeated = true;
      changeGoal(by);
    }, 90);
  });
  for (const event of ['pointerup', 'pointercancel', 'pointerleave']) $(id).addEventListener(event, release);
  $(id).addEventListener('click', () => {
    if (!repeated) changeGoal(by);
    repeated = false;
  });
  $(id).addEventListener('contextmenu', (event) => event.preventDefault());
}

function showSettings() {
  set('goal', settings.goal);
  $('goal-down').disabled = settings.goal === MIN_BPM;
  $('goal-up').disabled = settings.goal === MAX_BPM;
  $('step').value = settings.step;
  $('every').value = settings.every;
  $('click').checked = settings.click;
  $('delay').value = settings.delay;
  set('delay-value', `${settings.delay} ms`);
  $('sensitivity').value = settings.sensitivity;
  set('sensitivity-value', settings.sensitivity);
}

function showInputs(inputs) {
  knownInputs = inputs.map((d) => d.deviceId).join();
  $('input').length = 1;
  for (const { deviceId, label } of inputs) $('input').add(new Option(label || 'Microfono', deviceId));
  $('input').value = inputs.some((d) => d.deviceId === settings.input) ? settings.input : '';
}

function describeRun() {
  const run = guide?.summary() ? { ...guide.summary(), click: settings.click } : lastRun;
  if (!run) return 'Dopo almeno 16 colpi con la guida, qui leggi quanto eri preciso.';
  const ms = Math.round(run.offset * 1000);
  const lost = run.realigned ? ` Hai perso la guida ${run.realigned === 1 ? 'una volta' : `${run.realigned} volte`}.` : '';
  return `Ultima guida, ${run.click ? 'col click' : 'solo schermo'}: ${run.hits} colpi, metà entro ±${Math.round(run.spread * 1000)} ms, `
    + `di solito ${Math.abs(ms)} ms ${ms < 0 ? 'prima' : 'dopo'}.${lost}`;
}

$('open-settings').addEventListener('click', () => {
  set('last-run', describeRun());
  showSettings();
  say(settings.calibrated ? 'Misurato con le tue cuffie.' : 'È una stima per le AirPods: misuralo prima di usare la guida.');
  $('settings').showModal();
});
$('settings').addEventListener('close', () => endCalibration(''));
$('settings').addEventListener('click', (event) => {
  if (event.target === $('settings')) $('settings').close(); // tocco fuori dal riquadro
});

for (const id of ['step', 'every', 'delay', 'sensitivity']) {
  $(id).addEventListener('input', () => {
    settings[id] = Number($(id).value);
    if (guide && (id === 'step' || id === 'every')) guide[id] = settings[id];
    if (id === 'sensitivity') ear?.setSensitivity(settings.sensitivity);
    save();
    showSettings();
  });
}

$('click').addEventListener('change', () => {
  settings.click = $('click').checked;
  if (!settings.click && !calibration) cancelClicks();
  if (guide) { guide.log = []; guide.realigned = 0; } // la precisione si misura in un modo per volta
  save();
});

$('input').addEventListener('change', () => {
  settings.input = $('input').value;
  save();
  if (state === 'listening') reopenMic();
});

$('calibrate').addEventListener('click', calibrate);

showSettings();
draw();
if ('serviceWorker' in navigator) {
  // Versione nuova appena installata: si ricarica, ma mai durante l'ascolto. Alla prima visita non serve.
  const updating = navigator.serviceWorker.controller !== null;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updating && state === 'idle') location.reload();
  });
  navigator.serviceWorker.register('sw.js');
}
