// Audio completamente sintetizzato in WebAudio: grafo master/bus/riverbero, libreria di
// effetti generati a runtime e sequencer musicale a quattro strati. Nessun file audio.
// Si sottoscrive da solo agli eventi di gioco per suonare senza che i moduli lo chiamino.
// Dipende da: ./events.js (bus), ./math.js (clamp, VIEW_W).

import { bus } from './events.js';
import { clamp, VIEW_W } from './math.js';

/* ------------------------------------------------------------------ */
/* Costanti                                                            */
/* ------------------------------------------------------------------ */

const MAX_VOICES = 24;          // polifonia massima degli effetti
const RETRIGGER_GUARD = 0.025;  // anti machine-gun: stesso suono entro 25 ms viene scartato
const REVERB_SECONDS = 1.2;     // lunghezza dell'impulso generato
const NOISE_SECONDS = 3;        // buffer di rumore bianco riusato da tutte le voci
const SFX_WET = 0.22;           // livello della mandata di riverbero degli effetti
const MUSIC_WET = 0.3;          // livello della mandata di riverbero della musica
const LOOKAHEAD = 0.12;         // orizzonte di scheduling del sequencer, in secondi
const TICK_MS = 25;             // periodo del timer del sequencer
const STEPS_PER_BAR = 16;       // sedicesimi per battuta
const BPM_BASE = 128;
const BPM_BOSS = 140;
const RESYNC_DRIFT = 0.35;      // oltre questo ritardo il sequencer si riallinea invece di recuperare

/* ------------------------------------------------------------------ */
/* Stato del modulo                                                    */
/* ------------------------------------------------------------------ */

let ctx = null;
let panSupported = false;
let master = null;
let compressor = null;
let busSfx = null;
let busMusic = null;
let musicDuck = null;
let convolver = null;
let sfxSend = null;
let musicSend = null;
let reverbReturn = null;
let noiseBuf = null;

let activeVoices = 0;
const lastPlayed = new Map();
const subs = [];

const volumes = { master: 0.8, music: 0.6, sfx: 0.9 };

let musicOn = false;
let intensity = 0;      // livello richiesto dall'esterno
let activeLevel = 0;    // livello realmente in vigore (cambia solo a inizio battuta)
let stepIndex = 0;
let nextStepTime = 0;
let schedulerId = 0;

/* ------------------------------------------------------------------ */
/* Generatore pseudocasuale interno                                    */
/* Serve solo al rumore e alla micro-variazione di intonazione:        */
/* non tocca world.rng e non influenza la logica di gioco.             */
/* ------------------------------------------------------------------ */

let noiseSeed = 0x9e3779b9;

function rnd() {
  noiseSeed = (noiseSeed + 0x6d2b79f5) >>> 0;
  let x = noiseSeed;
  x = Math.imul(x ^ (x >>> 15), x | 1);
  x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
}

/* ------------------------------------------------------------------ */
/* Buffer generati                                                     */
/* ------------------------------------------------------------------ */

/** Rumore bianco riusato da tutte le voci percussive ed esplosive. */
function makeNoiseBuffer() {
  const len = Math.floor(ctx.sampleRate * NOISE_SECONDS);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = rnd() * 2 - 1;
  return buf;
}

/** Impulso di riverbero: rumore con decadimento esponenziale e attacco smussato. */
function makeImpulseBuffer() {
  const len = Math.max(1, Math.floor(ctx.sampleRate * REVERB_SECONDS));
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const x = i / len;
      data[i] = (rnd() * 2 - 1) * Math.exp(-4.6 * x) * (1 - Math.exp(-240 * x));
    }
  }
  return buf;
}

/* ------------------------------------------------------------------ */
/* Grafo audio                                                         */
/* ------------------------------------------------------------------ */

function buildGraph() {
  master = ctx.createGain();
  compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -14;
  compressor.knee.value = 18;
  compressor.ratio.value = 4;
  compressor.attack.value = 0.004;
  compressor.release.value = 0.18;
  master.connect(compressor);
  compressor.connect(ctx.destination);

  busSfx = ctx.createGain();
  busSfx.connect(master);

  busMusic = ctx.createGain();
  musicDuck = ctx.createGain();
  musicDuck.gain.value = 1;
  busMusic.connect(musicDuck);
  musicDuck.connect(master);

  convolver = ctx.createConvolver();
  convolver.buffer = makeImpulseBuffer();
  reverbReturn = ctx.createGain();
  reverbReturn.gain.value = 0.9;
  convolver.connect(reverbReturn);
  reverbReturn.connect(master);

  // Mandata degli effetti: alimentata voce per voce, cosi' i suoni di interfaccia restano asciutti.
  sfxSend = ctx.createGain();
  sfxSend.connect(convolver);

  // Mandata della musica: presa dopo il duck, quindi segue volume e abbassamenti.
  musicSend = ctx.createGain();
  musicSend.gain.value = MUSIC_WET;
  musicDuck.connect(musicSend);
  musicSend.connect(convolver);
}

function applyVolumes() {
  if (!ctx) return;
  const now = ctx.currentTime;
  master.gain.setTargetAtTime(volumes.master, now, 0.02);
  busSfx.gain.setTargetAtTime(volumes.sfx, now, 0.02);
  busMusic.gain.setTargetAtTime(volumes.music, now, 0.05);
  sfxSend.gain.setTargetAtTime(volumes.sfx * SFX_WET, now, 0.05);
}

/* ------------------------------------------------------------------ */
/* Gestione delle voci                                                 */
/* ------------------------------------------------------------------ */

/** Crea una voce per gli effetti; ritorna null se la polifonia e' satura. */
function sfxVoice(gain, pan, send) {
  if (!ctx || activeVoices >= MAX_VOICES) return null;
  const out = ctx.createGain();
  out.gain.value = gain;
  const nodes = [out];
  let tail = out;
  if (pan !== 0 && panSupported) {
    const pn = ctx.createStereoPanner();
    pn.pan.value = pan;
    out.connect(pn);
    nodes.push(pn);
    tail = pn;
  }
  tail.connect(busSfx);
  if (send > 0) {
    const sg = ctx.createGain();
    sg.gain.value = send;
    tail.connect(sg);
    sg.connect(sfxSend);
    nodes.push(sg);
  }
  activeVoices++;
  return { out, nodes, pending: 0, closed: false, counted: true };
}

/** Voce della musica: non consuma la polifonia degli effetti. */
function musicVoice(gain, pan) {
  if (!ctx) return null;
  const out = ctx.createGain();
  out.gain.value = gain;
  const nodes = [out];
  let tail = out;
  if (pan !== 0 && panSupported) {
    const pn = ctx.createStereoPanner();
    pn.pan.value = pan;
    out.connect(pn);
    nodes.push(pn);
    tail = pn;
  }
  tail.connect(busMusic);
  return { out, nodes, pending: 0, closed: false, counted: false };
}

/** Smonta la voce quando l'ultima sorgente ha finito di suonare. */
function closeVoice(v) {
  if (v.closed) return;
  v.closed = true;
  for (let i = 0; i < v.nodes.length; i++) v.nodes[i].disconnect();
  if (v.counted) activeVoices--;
}

/** Registra una sorgente: l'onended tiene il conto e libera i nodi da solo. */
function registerSource(v, node) {
  v.pending++;
  node.onended = () => {
    v.pending--;
    if (v.pending <= 0) closeVoice(v);
  };
  v.nodes.push(node);
  return node;
}

/* ------------------------------------------------------------------ */
/* Mattoni di sintesi                                                  */
/* ------------------------------------------------------------------ */

function osc(v, type, freq, t) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  return registerSource(v, o);
}

function gn(v, value) {
  const g = ctx.createGain();
  g.gain.value = value;
  v.nodes.push(g);
  return g;
}

function bq(v, type, freq, q, t) {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.setValueAtTime(freq, t);
  f.Q.setValueAtTime(q, t);
  v.nodes.push(f);
  return f;
}

function noiseSrc(v, t, dur) {
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf;
  s.loop = true;
  registerSource(v, s);
  s.start(t, rnd() * (NOISE_SECONDS - 0.5));
  s.stop(t + Math.max(0.01, dur));
  return s;
}

/** Inviluppo esponenziale attacco / tenuta / rilascio su un AudioParam di guadagno. */
function env(param, t, peak, attack, hold, release) {
  const p = Math.max(peak, 0.0004);
  const a = Math.max(attack, 0.002);
  const h = Math.max(hold, 0);
  const r = Math.max(release, 0.01);
  param.setValueAtTime(0.0001, t);
  param.exponentialRampToValueAtTime(p, t + a);
  if (h > 0) param.setValueAtTime(p, t + a + h);
  param.exponentialRampToValueAtTime(0.0001, t + a + h + r);
}

function midiToFreq(m) {
  return 440 * Math.pow(2, (m - 69) / 12);
}

function panFromX(x) {
  if (typeof x !== 'number') return 0;
  return clamp((x / VIEW_W - 0.5) * 1.5, -1, 1);
}

/* ------------------------------------------------------------------ */
/* Voci ricorrenti condivise fra piu' effetti                          */
/* ------------------------------------------------------------------ */

/** Blip di arpeggio: va sia in uscita diretta sia nel delay corto. */
function arpBlip(v, t, f, dly, level, tail) {
  const o = osc(v, 'square', f, t);
  const g = gn(v, 0);
  env(g.gain, t, level, 0.004, 0.012, 0.16);
  o.connect(g);
  g.connect(v.out);
  g.connect(dly);
  o.start(t);
  o.stop(t + tail);
}

/** Campana vettoriale: fondamentale triangolare piu' parziale leggermente stonata. */
function bellNote(v, t, f, dur, level) {
  const o = osc(v, 'triangle', f, t);
  const g = gn(v, 0);
  env(g.gain, t, level, 0.006, 0.03, dur);
  o.connect(g);
  g.connect(v.out);
  o.start(t);
  o.stop(t + dur + 0.1);
  const h = osc(v, 'sine', f * 2.01, t);
  const hg = gn(v, 0);
  env(hg.gain, t, level * 0.35, 0.004, 0, dur * 0.6);
  h.connect(hg);
  hg.connect(v.out);
  h.start(t);
  h.stop(t + dur * 0.7 + 0.1);
}

/** Nota "ottoni": due seghe stonate dentro un passa-basso che si apre. */
function brassNote(v, t, f, dur, level) {
  const lp = bq(v, 'lowpass', 420, 4, t);
  lp.frequency.exponentialRampToValueAtTime(2600, t + dur * 0.4);
  lp.frequency.exponentialRampToValueAtTime(760, t + dur);
  const g = gn(v, 0);
  env(g.gain, t, level, 0.02, dur * 0.4, dur * 0.5);
  lp.connect(g);
  g.connect(v.out);
  const a = osc(v, 'sawtooth', f, t);
  a.detune.setValueAtTime(-8, t);
  a.connect(lp);
  a.start(t);
  a.stop(t + dur + 0.12);
  const b = osc(v, 'sawtooth', f, t);
  b.detune.setValueAtTime(9, t);
  b.connect(lp);
  b.start(t);
  b.stop(t + dur + 0.12);
}

/** Pulsazione grave con tremolo esterno: usata dall'allarme del boss. */
function lowPulse(v, t, f, dur, tremG) {
  const lp = bq(v, 'lowpass', 560, 3, t);
  const g = gn(v, 0);
  env(g.gain, t, 0.8, 0.02, dur * 0.4, dur * 0.55);
  tremG.connect(g.gain);
  lp.connect(g);
  g.connect(v.out);
  const a = osc(v, 'sawtooth', f, t);
  a.connect(lp);
  a.start(t);
  a.stop(t + dur + 0.12);
  const b = osc(v, 'square', f * 0.5, t);
  b.connect(lp);
  b.start(t);
  b.stop(t + dur + 0.12);
}

/** Bip puro, per mine e interfaccia. */
function beep(v, t, f, dur, level, type) {
  const o = osc(v, type, f, t);
  const g = gn(v, 0);
  env(g.gain, t, level, 0.003, dur * 0.3, dur * 0.7);
  o.connect(g);
  g.connect(v.out);
  o.start(t);
  o.stop(t + dur + 0.05);
}

/** Corpo comune delle esplosioni piccole e medie. */
function explodeBody(t, pitch, gain, pan, dur, level, send) {
  const v = sfxVoice(level * gain, pan, send);
  if (!v) return;
  const n = noiseSrc(v, t, dur + 0.06);
  const lp = bq(v, 'lowpass', 3400 * pitch, 1.2, t);
  lp.frequency.exponentialRampToValueAtTime(150, t + dur);
  const ng = gn(v, 0);
  env(ng.gain, t, 1, 0.006, 0, dur);
  n.connect(lp);
  lp.connect(ng);
  ng.connect(v.out);
  const sub = osc(v, 'sine', 150 * pitch, t);
  sub.frequency.exponentialRampToValueAtTime(38, t + dur * 0.8);
  const sg = gn(v, 0);
  env(sg.gain, t, 0.85, 0.008, 0, dur * 0.85);
  sub.connect(sg);
  sg.connect(v.out);
  sub.start(t);
  sub.stop(t + dur + 0.05);
}

const GAMEOVER_CHORD = [220, 261.63, 329.63];

/* ------------------------------------------------------------------ */
/* Libreria degli effetti                                              */
/* Ogni voce riceve (t, pitch, gain, pan) gia' normalizzati.           */
/* ------------------------------------------------------------------ */

const SFX = {
  shoot(t, pitch, gain, pan) {
    const v = sfxVoice(0.4 * gain, pan, 0.1);
    if (!v) return;
    // leggera variazione casuale: raffiche lunghe non suonano meccaniche
    const p = pitch * (0.94 + rnd() * 0.12);
    const o = osc(v, 'square', 880 * p, t);
    o.frequency.exponentialRampToValueAtTime(220 * p, t + 0.08);
    const g = gn(v, 0);
    env(g.gain, t, 0.9, 0.004, 0, 0.082);
    o.connect(g);
    g.connect(v.out);
    o.start(t);
    o.stop(t + 0.12);
    const n = noiseSrc(v, t, 0.04);
    const hp = bq(v, 'highpass', 2200, 0.8, t);
    const ng = gn(v, 0);
    env(ng.gain, t, 0.45, 0.002, 0, 0.03);
    n.connect(hp);
    hp.connect(ng);
    ng.connect(v.out);
  },

  shootLaser(t, pitch, gain, pan) {
    const v = sfxVoice(0.34 * gain, pan, 0.16);
    if (!v) return;
    const lp = bq(v, 'lowpass', 520, 7, t);
    lp.frequency.exponentialRampToValueAtTime(5400, t + 0.09);
    lp.frequency.exponentialRampToValueAtTime(950, t + 0.2);
    const g = gn(v, 0);
    env(g.gain, t, 0.85, 0.008, 0.06, 0.11);
    lp.connect(g);
    g.connect(v.out);
    const a = osc(v, 'sawtooth', 660 * pitch, t);
    a.detune.setValueAtTime(-7, t);
    a.connect(lp);
    a.start(t);
    a.stop(t + 0.22);
    const b = osc(v, 'sawtooth', 660 * pitch, t);
    b.detune.setValueAtTime(8, t);
    b.connect(lp);
    b.start(t);
    b.stop(t + 0.22);
  },

  shootHoming(t, pitch, gain, pan) {
    const v = sfxVoice(0.32 * gain, pan, 0.18);
    if (!v) return;
    const o = osc(v, 'triangle', 420 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(780 * pitch, t + 0.12);
    const lfo = osc(v, 'sine', 28, t);
    const lfoG = gn(v, 55);
    lfo.connect(lfoG);
    lfoG.connect(o.frequency);
    lfo.start(t);
    lfo.stop(t + 0.22);
    const g = gn(v, 0);
    env(g.gain, t, 0.8, 0.006, 0.02, 0.12);
    o.connect(g);
    g.connect(v.out);
    o.start(t);
    o.stop(t + 0.22);
  },

  shootSpread(t, pitch, gain, pan) {
    const v = sfxVoice(0.3 * gain, pan, 0.12);
    if (!v) return;
    beep(v, t, 520 * pitch, 0.07, 0.75, 'square');
    beep(v, t + 0.014, 700 * pitch, 0.07, 0.65, 'square');
    beep(v, t + 0.028, 880 * pitch, 0.08, 0.55, 'square');
  },

  explodeSmall(t, pitch, gain, pan) {
    explodeBody(t, pitch, gain, pan, 0.25, 0.44, 0.12);
  },

  explodeMed(t, pitch, gain, pan) {
    explodeBody(t, pitch, gain, pan, 0.5, 0.54, 0.2);
  },

  explodeBig(t, pitch, gain, pan) {
    const v = sfxVoice(0.62 * gain, pan, 0.34);
    if (!v) return;
    const dur = 1.1;
    const n = noiseSrc(v, t, dur + 0.08);
    const lp = bq(v, 'lowpass', 4200 * pitch, 1.2, t);
    lp.frequency.exponentialRampToValueAtTime(110, t + dur);
    const ng = gn(v, 0);
    env(ng.gain, t, 1, 0.008, 0.05, dur);
    n.connect(lp);
    lp.connect(ng);
    ng.connect(v.out);
    const sub = osc(v, 'sine', 160 * pitch, t);
    sub.frequency.exponentialRampToValueAtTime(30, t + dur * 0.85);
    const sg = gn(v, 0);
    env(sg.gain, t, 0.95, 0.01, 0.06, dur * 0.9);
    sub.connect(sg);
    sg.connect(v.out);
    sub.start(t);
    sub.stop(t + dur + 0.06);
    // crepitio dei detriti, leggermente in ritardo
    const crack = noiseSrc(v, t + 0.05, 0.6);
    const bp = bq(v, 'bandpass', 2600, 5, t);
    bp.frequency.exponentialRampToValueAtTime(620, t + 0.65);
    const cg = gn(v, 0);
    env(cg.gain, t + 0.05, 0.4, 0.01, 0, 0.54);
    crack.connect(bp);
    bp.connect(cg);
    cg.connect(v.out);
  },

  asteroidBreak(t, pitch, gain, pan) {
    const v = sfxVoice(0.5 * gain, pan, 0.14);
    if (!v) return;
    const n = noiseSrc(v, t, 0.34);
    const bp = bq(v, 'bandpass', 1400 * pitch, 6, t);
    bp.frequency.exponentialRampToValueAtTime(260 * pitch, t + 0.3);
    const g = gn(v, 0);
    env(g.gain, t, 0.95, 0.004, 0, 0.3);
    n.connect(bp);
    bp.connect(g);
    g.connect(v.out);
    // secondo strato piu' secco: la roccia che si spezza
    const n2 = noiseSrc(v, t, 0.12);
    const hp = bq(v, 'highpass', 900, 1, t);
    const g2 = gn(v, 0);
    env(g2.gain, t, 0.42, 0.002, 0, 0.1);
    n2.connect(hp);
    hp.connect(g2);
    g2.connect(v.out);
  },

  metalHit(t, pitch, gain, pan) {
    const v = sfxVoice(0.32 * gain, pan, 0.12);
    if (!v) return;
    const bp = bq(v, 'bandpass', 2600 * pitch, 3, t);
    const g = gn(v, 0);
    env(g.gain, t, 0.8, 0.002, 0, 0.14);
    bp.connect(g);
    g.connect(v.out);
    // rapporto inarmonico: suona metallico, non intonato
    const a = osc(v, 'square', 1180 * pitch, t);
    a.connect(bp);
    a.start(t);
    a.stop(t + 0.17);
    const b = osc(v, 'square', 1180 * pitch * 1.414, t);
    b.connect(bp);
    b.start(t);
    b.stop(t + 0.17);
    const n = noiseSrc(v, t, 0.05);
    n.connect(bp);
  },

  shieldHit(t, pitch, gain, pan) {
    const v = sfxVoice(0.4 * gain, pan, 0.3);
    if (!v) return;
    const o = osc(v, 'sine', 920 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(1520 * pitch, t + 0.18);
    const g = gn(v, 0);
    env(g.gain, t, 0.75, 0.004, 0.02, 0.3);
    o.connect(g);
    g.connect(v.out);
    o.start(t);
    o.stop(t + 0.4);
    const h = osc(v, 'triangle', 1380 * pitch, t);
    const hg = gn(v, 0);
    env(hg.gain, t, 0.3, 0.003, 0, 0.22);
    h.connect(hg);
    hg.connect(v.out);
    h.start(t);
    h.stop(t + 0.3);
  },

  playerDeath(t, pitch, gain, pan) {
    const v = sfxVoice(0.7 * gain, pan, 0.4);
    if (!v) return;
    const o = osc(v, 'sawtooth', 520 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 1.1);
    const lp = bq(v, 'lowpass', 2600, 4, t);
    lp.frequency.exponentialRampToValueAtTime(220, t + 1.1);
    const g = gn(v, 0);
    env(g.gain, t, 0.7, 0.01, 0.1, 1.05);
    o.connect(lp);
    lp.connect(g);
    g.connect(v.out);
    o.start(t);
    o.stop(t + 1.3);
    const n = noiseSrc(v, t, 1);
    const nlp = bq(v, 'lowpass', 4200, 1, t);
    nlp.frequency.exponentialRampToValueAtTime(180, t + 0.9);
    const ng = gn(v, 0);
    env(ng.gain, t, 0.8, 0.005, 0, 0.94);
    n.connect(nlp);
    nlp.connect(ng);
    ng.connect(v.out);
  },

  respawn(t, pitch, gain, pan) {
    const v = sfxVoice(0.4 * gain, pan, 0.28);
    if (!v) return;
    const o = osc(v, 'triangle', 200 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(900 * pitch, t + 0.45);
    const g = gn(v, 0);
    env(g.gain, t, 0.6, 0.02, 0.08, 0.3);
    o.connect(g);
    g.connect(v.out);
    o.start(t);
    o.stop(t + 0.85);
    const h = osc(v, 'sine', 400 * pitch, t);
    h.frequency.exponentialRampToValueAtTime(1800 * pitch, t + 0.45);
    const hg = gn(v, 0);
    env(hg.gain, t, 0.24, 0.02, 0.05, 0.3);
    h.connect(hg);
    hg.connect(v.out);
    h.start(t);
    h.stop(t + 0.85);
  },

  powerup(t, pitch, gain, pan) {
    const v = sfxVoice(0.34 * gain, pan, 0.22);
    if (!v) return;
    const dly = ctx.createDelay(0.5);
    dly.delayTime.value = 0.085;
    v.nodes.push(dly);
    const fb = gn(v, 0.32);
    dly.connect(fb);
    fb.connect(dly);
    dly.connect(v.out);
    arpBlip(v, t, 523.25 * pitch, dly, 0.8, 0.22);
    arpBlip(v, t + 0.07, 659.25 * pitch, dly, 0.8, 0.22);
    arpBlip(v, t + 0.14, 783.99 * pitch, dly, 0.8, 0.22);
    // l'ultima nota tiene aperta la voce finche' l'eco non si spegne
    arpBlip(v, t + 0.21, 1046.5 * pitch, dly, 0.9, 0.8);
  },

  weaponUp(t, pitch, gain, pan) {
    const v = sfxVoice(0.36 * gain, pan, 0.26);
    if (!v) return;
    const dly = ctx.createDelay(0.5);
    dly.delayTime.value = 0.07;
    v.nodes.push(dly);
    const fb = gn(v, 0.28);
    dly.connect(fb);
    fb.connect(dly);
    dly.connect(v.out);
    arpBlip(v, t, 659.25 * pitch, dly, 0.75, 0.2);
    arpBlip(v, t + 0.06, 880 * pitch, dly, 0.8, 0.2);
    arpBlip(v, t + 0.12, 1108.73 * pitch, dly, 0.85, 0.2);
    arpBlip(v, t + 0.18, 1396.91 * pitch, dly, 0.95, 0.85);
    bellNote(v, t + 0.18, 1396.91 * pitch, 0.5, 0.4);
  },

  hyperspace(t, pitch, gain, pan) {
    const v = sfxVoice(0.45 * gain, pan, 0.55);
    if (!v) return;
    const o = osc(v, 'triangle', 120 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(2400 * pitch, t + 0.55);
    const lfo = osc(v, 'sine', 18, t);
    const lfoG = gn(v, 120);
    lfo.connect(lfoG);
    lfoG.connect(o.frequency);
    lfo.start(t);
    lfo.stop(t + 0.8);
    const g = gn(v, 0);
    env(g.gain, t, 0.7, 0.03, 0.1, 0.45);
    o.connect(g);
    g.connect(v.out);
    o.start(t);
    o.stop(t + 0.8);
  },

  waveStart(t, pitch, gain, pan) {
    const v = sfxVoice(0.4 * gain, pan, 0.3);
    if (!v) return;
    brassNote(v, t, 196 * pitch, 0.3, 0.75);
    brassNote(v, t + 0.19, 293.66 * pitch, 0.5, 0.85);
  },

  waveClear(t, pitch, gain, pan) {
    const v = sfxVoice(0.38 * gain, pan, 0.4);
    if (!v) return;
    bellNote(v, t, 880 * pitch, 0.22, 0.6);
    bellNote(v, t + 0.1, 1046.5 * pitch, 0.22, 0.65);
    bellNote(v, t + 0.2, 1318.51 * pitch, 0.26, 0.7);
    bellNote(v, t + 0.32, 1760 * pitch, 0.7, 0.8);
  },

  bossWarn(t, pitch, gain, pan) {
    const v = sfxVoice(0.5 * gain, pan, 0.35);
    if (!v) return;
    const trem = osc(v, 'sine', 9.5, t);
    const tremG = gn(v, 0.28);
    trem.connect(tremG);
    trem.start(t);
    trem.stop(t + 1.4);
    lowPulse(v, t, 73.42 * pitch, 0.55, tremG);
    lowPulse(v, t + 0.62, 69.3 * pitch, 0.62, tremG);
  },

  bossHit(t, pitch, gain, pan) {
    const v = sfxVoice(0.42 * gain, pan, 0.2);
    if (!v) return;
    const n = noiseSrc(v, t, 0.16);
    const bp = bq(v, 'bandpass', 1600 * pitch, 2.5, t);
    bp.frequency.exponentialRampToValueAtTime(500, t + 0.14);
    const ng = gn(v, 0);
    env(ng.gain, t, 0.7, 0.003, 0, 0.14);
    n.connect(bp);
    bp.connect(ng);
    ng.connect(v.out);
    const o = osc(v, 'sine', 180 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(70, t + 0.16);
    const g = gn(v, 0);
    env(g.gain, t, 0.75, 0.004, 0, 0.17);
    o.connect(g);
    g.connect(v.out);
    o.start(t);
    o.stop(t + 0.22);
  },

  bossPhase(t, pitch, gain, pan) {
    const v = sfxVoice(0.52 * gain, pan, 0.45);
    if (!v) return;
    const lp = bq(v, 'lowpass', 600, 6, t);
    lp.frequency.exponentialRampToValueAtTime(3400, t + 0.6);
    const g = gn(v, 0);
    env(g.gain, t, 0.8, 0.08, 0.2, 0.5);
    lp.connect(g);
    g.connect(v.out);
    // due seghe a distanza di tritono: tensione, non trionfo
    const a = osc(v, 'sawtooth', 110 * pitch, t);
    a.frequency.exponentialRampToValueAtTime(220 * pitch, t + 0.6);
    a.connect(lp);
    a.start(t);
    a.stop(t + 0.9);
    const b = osc(v, 'sawtooth', 155.56 * pitch, t);
    b.frequency.exponentialRampToValueAtTime(311.13 * pitch, t + 0.6);
    b.connect(lp);
    b.start(t);
    b.stop(t + 0.9);
    const n = noiseSrc(v, t, 0.6);
    const hp = bq(v, 'highpass', 400, 0.8, t);
    hp.frequency.exponentialRampToValueAtTime(4000, t + 0.55);
    const ng = gn(v, 0);
    env(ng.gain, t, 0.3, 0.3, 0, 0.26);
    n.connect(hp);
    hp.connect(ng);
    ng.connect(v.out);
  },

  bossDeath(t, pitch, gain, pan) {
    const v = sfxVoice(0.7 * gain, pan, 0.5);
    if (!v) return;
    // catena di scoppi sempre piu' grossi
    for (let i = 0; i < 5; i++) {
      const bt = t + i * 0.26;
      const n = noiseSrc(v, bt, 0.42);
      const lp = bq(v, 'lowpass', (3000 - i * 420) * pitch, 1.4, bt);
      lp.frequency.exponentialRampToValueAtTime(140, bt + 0.4);
      const g = gn(v, 0);
      env(g.gain, bt, 0.5 + i * 0.1, 0.006, 0, 0.36);
      n.connect(lp);
      lp.connect(g);
      g.connect(v.out);
    }
    const sweep = osc(v, 'sawtooth', 420 * pitch, t);
    sweep.frequency.exponentialRampToValueAtTime(26, t + 1.7);
    const slp = bq(v, 'lowpass', 1800, 7, t);
    slp.frequency.exponentialRampToValueAtTime(140, t + 1.7);
    const sg = gn(v, 0);
    env(sg.gain, t, 0.6, 0.05, 0.4, 1.25);
    sweep.connect(slp);
    slp.connect(sg);
    sg.connect(v.out);
    sweep.start(t);
    sweep.stop(t + 1.95);
  },

  comboUp(t, pitch, gain, pan) {
    const v = sfxVoice(0.3 * gain, pan, 0.2);
    if (!v) return;
    // pitch arriva da scoring: un semitono in piu' a ogni combo
    const f = 523.25 * pitch;
    const o = osc(v, 'square', f, t);
    const g = gn(v, 0);
    env(g.gain, t, 0.7, 0.003, 0.02, 0.13);
    o.connect(g);
    g.connect(v.out);
    o.start(t);
    o.stop(t + 0.2);
    const h = osc(v, 'triangle', f * 2, t);
    const hg = gn(v, 0);
    env(hg.gain, t, 0.3, 0.003, 0, 0.1);
    h.connect(hg);
    hg.connect(v.out);
    h.start(t);
    h.stop(t + 0.16);
  },

  extraLife(t, pitch, gain, pan) {
    const v = sfxVoice(0.42 * gain, pan, 0.45);
    if (!v) return;
    bellNote(v, t, 523.25 * pitch, 0.2, 0.6);
    bellNote(v, t + 0.11, 659.25 * pitch, 0.2, 0.65);
    bellNote(v, t + 0.22, 783.99 * pitch, 0.2, 0.7);
    bellNote(v, t + 0.33, 1046.5 * pitch, 0.9, 0.85);
  },

  captureBeam(t, pitch, gain, pan) {
    const v = sfxVoice(0.45 * gain, pan, 0.4);
    if (!v) return;
    const carrier = osc(v, 'sawtooth', 180 * pitch, t);
    carrier.frequency.exponentialRampToValueAtTime(90 * pitch, t + 0.8);
    const bp = bq(v, 'bandpass', 700, 4, t);
    bp.frequency.exponentialRampToValueAtTime(260, t + 0.8);
    const amp = gn(v, 0);
    env(amp.gain, t, 0.7, 0.08, 0.3, 0.45);
    const trem = osc(v, 'square', 14, t);
    const tremG = gn(v, 0.3);
    trem.connect(tremG);
    tremG.connect(amp.gain);
    trem.start(t);
    trem.stop(t + 0.95);
    carrier.connect(bp);
    bp.connect(amp);
    amp.connect(v.out);
    carrier.start(t);
    carrier.stop(t + 0.95);
  },

  rescue(t, pitch, gain, pan) {
    const v = sfxVoice(0.44 * gain, pan, 0.42);
    if (!v) return;
    const o = osc(v, 'triangle', 260 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(1300 * pitch, t + 0.4);
    const g = gn(v, 0);
    env(g.gain, t, 0.6, 0.02, 0.08, 0.32);
    o.connect(g);
    g.connect(v.out);
    o.start(t);
    o.stop(t + 0.8);
    bellNote(v, t + 0.22, 1318.51 * pitch, 0.3, 0.45);
    bellNote(v, t + 0.34, 1760 * pitch, 0.5, 0.5);
  },

  enemyDive(t, pitch, gain, pan) {
    const v = sfxVoice(0.26 * gain, pan, 0.2);
    if (!v) return;
    const o = osc(v, 'sawtooth', 900 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(180 * pitch, t + 0.34);
    const lp = bq(v, 'lowpass', 2200, 6, t);
    lp.frequency.exponentialRampToValueAtTime(400, t + 0.34);
    const g = gn(v, 0);
    env(g.gain, t, 0.55, 0.02, 0.04, 0.26);
    o.connect(lp);
    lp.connect(g);
    g.connect(v.out);
    o.start(t);
    o.stop(t + 0.42);
  },

  mineBeep(t, pitch, gain, pan) {
    const v = sfxVoice(0.28 * gain, pan, 0.12);
    if (!v) return;
    beep(v, t, 1500 * pitch, 0.05, 0.7, 'sine');
    beep(v, t + 0.1, 1500 * pitch, 0.05, 0.5, 'sine');
  },

  uiMove(t, pitch, gain, pan) {
    const v = sfxVoice(0.26 * gain, pan, 0);
    if (!v) return;
    const o = osc(v, 'triangle', 1180 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(880 * pitch, t + 0.035);
    const g = gn(v, 0);
    env(g.gain, t, 0.7, 0.002, 0, 0.035);
    o.connect(g);
    g.connect(v.out);
    o.start(t);
    o.stop(t + 0.07);
  },

  uiConfirm(t, pitch, gain, pan) {
    const v = sfxVoice(0.3 * gain, pan, 0);
    if (!v) return;
    beep(v, t, 660 * pitch, 0.05, 0.7, 'square');
    beep(v, t + 0.055, 990 * pitch, 0.08, 0.7, 'square');
  },

  uiBack(t, pitch, gain, pan) {
    const v = sfxVoice(0.3 * gain, pan, 0);
    if (!v) return;
    beep(v, t, 760 * pitch, 0.05, 0.65, 'triangle');
    beep(v, t + 0.055, 480 * pitch, 0.08, 0.65, 'triangle');
  },

  gameover(t, pitch, gain, pan) {
    const v = sfxVoice(0.55 * gain, pan, 0.5);
    if (!v) return;
    const lp = bq(v, 'lowpass', 1400, 2, t);
    lp.frequency.exponentialRampToValueAtTime(260, t + 2);
    const g = gn(v, 0);
    env(g.gain, t, 0.85, 0.06, 0.6, 1.5);
    lp.connect(g);
    g.connect(v.out);
    // accordo minore che scivola verso il basso
    for (let i = 0; i < GAMEOVER_CHORD.length; i++) {
      const f = GAMEOVER_CHORD[i] * pitch;
      const o = osc(v, 'sawtooth', f, t);
      o.frequency.exponentialRampToValueAtTime(f * 0.72, t + 2.1);
      o.detune.setValueAtTime((i - 1) * 7, t);
      o.connect(lp);
      o.start(t);
      o.stop(t + 2.35);
    }
  },

  tick(t, pitch, gain, pan) {
    const v = sfxVoice(0.2 * gain, pan, 0);
    if (!v) return;
    const o = osc(v, 'sine', 2200 * pitch, t);
    const g = gn(v, 0);
    env(g.gain, t, 0.6, 0.001, 0, 0.022);
    o.connect(g);
    g.connect(v.out);
    o.start(t);
    o.stop(t + 0.05);
    const n = noiseSrc(v, t, 0.015);
    const hp = bq(v, 'highpass', 5000, 0.7, t);
    const ng = gn(v, 0);
    env(ng.gain, t, 0.25, 0.001, 0, 0.012);
    n.connect(hp);
    hp.connect(ng);
    ng.connect(v.out);
  },
};

/* ------------------------------------------------------------------ */
/* Musica: la minore armonica, 128 BPM (140 sul boss), quattro strati  */
/* ------------------------------------------------------------------ */

// Giro base: Am - F - Dm - E (dominante maggiore della minore armonica).
const PROG_MINOR = [
  { bass: 45, notes: [57, 60, 64] },
  { bass: 41, notes: [53, 57, 60] },
  { bass: 38, notes: [50, 53, 57] },
  { bass: 40, notes: [52, 56, 59] },
];

// Giro del boss: accordi diminuiti, nessuna risoluzione.
const PROG_DIM = [
  { bass: 44, notes: [56, 59, 62] },
  { bass: 47, notes: [59, 62, 65] },
  { bass: 38, notes: [50, 53, 56] },
  { bass: 41, notes: [53, 56, 59] },
];

// La minore armonica su due ottave: A B C D E F G# A B C
const SCALE = [57, 59, 60, 62, 64, 65, 68, 69, 71, 72];

const ARP_SPARSE = [0, 6, 11];
const ARP_DENSE = [0, 3, 6, 9, 12, 14];

const LEAD_CALM = [
  [7, -1, -1, -1, -1, -1, 4, -1, -1, -1, 5, -1, -1, -1, -1, -1],
  [6, -1, -1, -1, -1, -1, 3, -1, -1, -1, 4, -1, -1, -1, -1, -1],
];

const LEAD_HARD = [
  [7, -1, 6, -1, 7, -1, 9, -1, 8, -1, 7, -1, 5, -1, 6, -1],
  [6, -1, 5, -1, 6, -1, 8, -1, 7, -1, 6, -1, 4, -1, 5, -1],
];

const KICK = [1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0];
const SNARE = [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0];

function tempoBpm() {
  return activeLevel >= 3 ? BPM_BOSS : BPM_BASE;
}

/** Pad: accordo tenuto per tutta la battuta, filtro che respira. */
function padChord(t, notes, dur, lvl) {
  const v = musicVoice(lvl >= 3 ? 0.085 : 0.07, 0);
  if (!v) return;
  const lp = bq(v, 'lowpass', 520, 0.9, t);
  lp.frequency.linearRampToValueAtTime(lvl >= 2 ? 1600 : 1000, t + dur * 0.6);
  lp.frequency.linearRampToValueAtTime(620, t + dur);
  const g = gn(v, 0);
  env(g.gain, t, 1, dur * 0.35, dur * 0.2, dur * 0.45);
  lp.connect(g);
  g.connect(v.out);
  for (let i = 0; i < notes.length; i++) {
    const f = midiToFreq(notes[i]);
    const a = osc(v, 'sawtooth', f, t);
    a.detune.setValueAtTime(-6, t);
    a.connect(lp);
    a.start(t);
    a.stop(t + dur + 0.12);
    const b = osc(v, 'triangle', f, t);
    b.detune.setValueAtTime(7, t);
    b.connect(lp);
    b.start(t);
    b.stop(t + dur + 0.12);
  }
}

/** Arpeggio: pizzicato breve una ottava sopra l'accordo. */
function arpNote(t, midi, dur, level) {
  const v = musicVoice(level, 0.2);
  if (!v) return;
  const o = osc(v, 'triangle', midiToFreq(midi), t);
  const lp = bq(v, 'lowpass', 2600, 1, t);
  const g = gn(v, 0);
  env(g.gain, t, 1, 0.006, 0.02, dur);
  o.connect(lp);
  lp.connect(g);
  g.connect(v.out);
  o.start(t);
  o.stop(t + dur + 0.08);
}

/** Basso pulsante in sedicesimi: sega filtrata piu' sub sinusoidale. */
function bassNote(t, midi, dur, level) {
  const v = musicVoice(level, 0);
  if (!v) return;
  const f = midiToFreq(midi);
  const lp = bq(v, 'lowpass', 440, 6, t);
  lp.frequency.exponentialRampToValueAtTime(180, t + dur);
  const g = gn(v, 0);
  env(g.gain, t, 1, 0.004, dur * 0.3, dur * 0.7);
  lp.connect(g);
  g.connect(v.out);
  const a = osc(v, 'sawtooth', f, t);
  a.connect(lp);
  a.start(t);
  a.stop(t + dur + 0.06);
  const sub = osc(v, 'sine', f / 2, t);
  const subG = gn(v, 0.5);
  sub.connect(subG);
  subG.connect(g);
  sub.start(t);
  sub.stop(t + dur + 0.06);
}

function kickDrum(t) {
  const v = musicVoice(0.5, 0);
  if (!v) return;
  const o = osc(v, 'sine', 150, t);
  o.frequency.exponentialRampToValueAtTime(44, t + 0.09);
  const g = gn(v, 0);
  env(g.gain, t, 1, 0.003, 0.01, 0.2);
  o.connect(g);
  g.connect(v.out);
  o.start(t);
  o.stop(t + 0.28);
  const n = noiseSrc(v, t, 0.02);
  const hp = bq(v, 'highpass', 1400, 0.7, t);
  const ng = gn(v, 0);
  env(ng.gain, t, 0.3, 0.001, 0, 0.016);
  n.connect(hp);
  hp.connect(ng);
  ng.connect(v.out);
}

function snareDrum(t) {
  const v = musicVoice(0.34, 0);
  if (!v) return;
  const n = noiseSrc(v, t, 0.19);
  const bp = bq(v, 'bandpass', 1900, 1.1, t);
  const ng = gn(v, 0);
  env(ng.gain, t, 1, 0.002, 0.01, 0.13);
  n.connect(bp);
  bp.connect(ng);
  ng.connect(v.out);
  const o = osc(v, 'triangle', 190, t);
  const g = gn(v, 0);
  env(g.gain, t, 0.5, 0.002, 0, 0.08);
  o.connect(g);
  g.connect(v.out);
  o.start(t);
  o.stop(t + 0.14);
}

function hatDrum(t, level) {
  const v = musicVoice(level, -0.25);
  if (!v) return;
  const n = noiseSrc(v, t, 0.06);
  const hp = bq(v, 'highpass', 7200, 0.8, t);
  const g = gn(v, 0);
  env(g.gain, t, 1, 0.001, 0, 0.045);
  n.connect(hp);
  hp.connect(g);
  g.connect(v.out);
}

/** Lead: due voci stonate con vibrato e filtro risonante che si apre. */
function leadNote(t, midi, dur, hard) {
  const v = musicVoice(hard ? 0.12 : 0.085, hard ? 0.15 : -0.12);
  if (!v) return;
  const f = midiToFreq(midi) * 2;
  const lp = bq(v, 'lowpass', hard ? 900 : 1100, hard ? 9 : 4, t);
  lp.frequency.exponentialRampToValueAtTime(hard ? 4200 : 2400, t + dur * 0.5);
  lp.frequency.exponentialRampToValueAtTime(720, t + dur);
  const g = gn(v, 0);
  env(g.gain, t, 1, 0.012, dur * 0.35, dur * 0.6);
  lp.connect(g);
  g.connect(v.out);
  const a = osc(v, hard ? 'sawtooth' : 'square', f, t);
  a.detune.setValueAtTime(-5, t);
  a.connect(lp);
  a.start(t);
  a.stop(t + dur + 0.12);
  const b = osc(v, hard ? 'sawtooth' : 'triangle', f, t);
  b.detune.setValueAtTime(6, t);
  b.connect(lp);
  b.start(t);
  b.stop(t + dur + 0.12);
  const lfo = osc(v, 'sine', 5.4, t);
  const lg = gn(v, 4);
  lfo.connect(lg);
  lg.connect(a.detune);
  lg.connect(b.detune);
  lfo.start(t);
  lfo.stop(t + dur + 0.12);
}

/** Programma un singolo sedicesimo: decide chi suona in base allo strato attivo. */
function scheduleStep(step, bar, t) {
  const lvl = activeLevel;
  const prog = lvl >= 3 ? PROG_DIM : PROG_MINOR;
  const chord = prog[bar];
  const spb = 15 / tempoBpm();
  const barDur = spb * STEPS_PER_BAR;

  if (step === 0) padChord(t, chord.notes, barDur * 0.98, lvl);

  const arp = lvl >= 2 ? ARP_DENSE : ARP_SPARSE;
  const ai = arp.indexOf(step);
  if (ai >= 0) {
    arpNote(t, chord.notes[ai % chord.notes.length] + 12, spb * 2.2, lvl >= 2 ? 0.26 : 0.2);
  }

  if (lvl >= 1) {
    const accent = step % 4 === 0;
    const octave = step === 6 || step === 14 ? 12 : 0;
    bassNote(t, chord.bass + octave, spb * 0.9, accent ? 0.34 : 0.2);
  }

  if (lvl >= 2) {
    if (KICK[step]) kickDrum(t);
    if (SNARE[step]) snareDrum(t);
    if (step % 2 === 0 || lvl >= 3) hatDrum(t, step % 4 === 0 ? 0.16 : 0.1);
    const pattern = (lvl >= 3 ? LEAD_HARD : LEAD_CALM)[bar % 2];
    const degree = pattern[step];
    if (degree >= 0) leadNote(t, SCALE[degree], lvl >= 3 ? spb * 1.6 : spb * 3.4, lvl >= 3);
  }
}

/** Timer a 25 ms: programma tutto cio' che cade entro l'orizzonte di lookahead. */
function musicScheduler() {
  if (!ctx || !musicOn) return;
  const now = ctx.currentTime;
  // dopo una sospensione lunga si riallinea invece di recuperare gli step arretrati
  if (nextStepTime < now - RESYNC_DRIFT) {
    nextStepTime = now + 0.02;
    stepIndex = 0;
    activeLevel = intensity;
  }
  const horizon = now + LOOKAHEAD;
  while (nextStepTime < horizon) {
    const step = stepIndex % STEPS_PER_BAR;
    const bar = Math.floor(stepIndex / STEPS_PER_BAR) % 4;
    // il cambio di strato avviene sempre sulla battuta successiva, mai di colpo
    if (step === 0) activeLevel = intensity;
    scheduleStep(step, bar, nextStepTime);
    nextStepTime += 15 / tempoBpm();
    stepIndex++;
  }
}

/* ------------------------------------------------------------------ */
/* Collegamento agli eventi di gioco                                   */
/* ------------------------------------------------------------------ */

const SHOOT_BY_KIND = {
  plasma: 'shoot',
  laser: 'shootLaser',
  homing: 'shootHoming',
  wave: 'shootSpread',
};

function subscribeEvents() {
  subs.push(bus.on('sfx', (p) => {
    if (p && p.name) playSfx(p.name, p.opts);
  }));
  subs.push(bus.on('music:intensity', (p) => {
    if (p) setMusicIntensity(p.level);
  }));
  subs.push(bus.on('shoot', (p) => {
    if (!p) return;
    playSfx(SHOOT_BY_KIND[p.kind] || 'shoot', { gain: 0.8, pan: panFromX(p.x) });
  }));
  subs.push(bus.on('hit:enemy', (p) => {
    if (!p) return;
    playSfx('metalHit', { gain: 0.7, pan: panFromX(p.x) });
  }));
  subs.push(bus.on('kill:enemy', (p) => {
    if (!p) return;
    const heavy = typeof p.points === 'number' && p.points >= 400;
    playSfx(heavy ? 'explodeMed' : 'explodeSmall', { pan: panFromX(p.x) });
  }));
  subs.push(bus.on('hit:asteroid', (p) => {
    if (!p) return;
    playSfx('asteroidBreak', { gain: 0.4, pitch: 1.35, pan: panFromX(p.x) });
  }));
  subs.push(bus.on('split:asteroid', (p) => {
    if (!p) return;
    const pan = panFromX(p.x);
    playSfx('asteroidBreak', { pan });
    playSfx('explodeSmall', { gain: 0.6, pan });
  }));
  subs.push(bus.on('hit:player', (p) => {
    if (!p) return;
    const pan = panFromX(p.x);
    if (p.shielded) {
      playSfx('shieldHit', { pan });
    } else {
      playSfx('explodeMed', { pan });
      duckMusic(0.35, 0.4);
    }
  }));
  subs.push(bus.on('death:player', (p) => {
    playSfx('playerDeath', { pan: p ? panFromX(p.x) : 0 });
    duckMusic(1.2, 0.6);
  }));
  subs.push(bus.on('respawn:player', (p) => {
    playSfx('respawn', { pan: p ? panFromX(p.x) : 0 });
  }));
  subs.push(bus.on('hyperspace', (p) => {
    playSfx('hyperspace', { pan: p ? panFromX(p.fromX) : 0 });
  }));
  subs.push(bus.on('pickup', (p) => {
    playSfx('powerup', { pan: p ? panFromX(p.x) : 0 });
  }));
  subs.push(bus.on('weapon:change', (p) => {
    if (p && p.level > 0) playSfx('weaponUp');
  }));
  subs.push(bus.on('capture:player', (p) => {
    playSfx('captureBeam', { pan: p ? panFromX(p.x) : 0 });
    duckMusic(0.8, 0.45);
  }));
  subs.push(bus.on('rescue:player', (p) => {
    playSfx('rescue', { pan: p ? panFromX(p.x) : 0 });
  }));
  subs.push(bus.on('combo:up', (p) => {
    if (!p) return;
    // un semitono in piu' a ogni combo, fino a un'ottava
    const steps = clamp(p.combo || 0, 0, 12);
    playSfx('comboUp', { pitch: Math.pow(2, steps / 12) });
  }));
  subs.push(bus.on('wave:start', (p) => {
    playSfx(p && p.kind === 'boss' ? 'bossWarn' : 'waveStart');
  }));
  subs.push(bus.on('wave:clear', () => {
    playSfx('waveClear');
  }));
  subs.push(bus.on('boss:spawn', () => {
    playSfx('bossWarn');
    duckMusic(1, 0.35);
  }));
  subs.push(bus.on('boss:phase', () => {
    playSfx('bossPhase');
  }));
  subs.push(bus.on('boss:dead', (p) => {
    playSfx('bossDeath', { pan: p ? panFromX(p.x) : 0 });
    duckMusic(1.8, 0.65);
  }));
  subs.push(bus.on('lives:change', () => {
    playSfx('tick', { gain: 0.5 });
  }));
  subs.push(bus.on('extra:life', () => {
    playSfx('extraLife');
  }));
  subs.push(bus.on('gameover', () => {
    playSfx('gameover');
    setMusicIntensity(0);
    duckMusic(2.5, 0.5);
  }));
}

/* ------------------------------------------------------------------ */
/* API pubblica                                                        */
/* ------------------------------------------------------------------ */

/** Crea il contesto (sospeso) e tutto il grafo. Senza WebAudio resta tutto un no-op. */
export function initAudio() {
  if (ctx) return;
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AC) return;
  try {
    ctx = new AC({ latencyHint: 'interactive' });
  } catch {
    ctx = null;
    return;
  }
  panSupported = typeof ctx.createStereoPanner === 'function';
  noiseBuf = makeNoiseBuffer();
  buildGraph();
  applyVolumes();
  subscribeEvents();
}

/** Da chiamare al primo gesto utente: i browser non suonano prima. */
export function resumeAudio() {
  if (!ctx || ctx.state === 'running') return;
  const p = ctx.resume();
  if (p && typeof p.catch === 'function') p.catch(() => {});
}

export function isAudioReady() {
  return !!ctx && ctx.state === 'running';
}

export function setVolumes(v) {
  if (v) {
    if (typeof v.master === 'number') volumes.master = clamp(v.master, 0, 1);
    if (typeof v.music === 'number') volumes.music = clamp(v.music, 0, 1);
    if (typeof v.sfx === 'number') volumes.sfx = clamp(v.sfx, 0, 1);
  }
  applyVolumes();
}

export function getVolumes() {
  return { master: volumes.master, music: volumes.music, sfx: volumes.sfx };
}

/** Suona un effetto per nome. Scarta i doppioni troppo ravvicinati, tranne 'shoot'. */
export function playSfx(name, opts) {
  if (!ctx || ctx.state !== 'running') return;
  const build = SFX[name];
  if (!build) return;
  const now = ctx.currentTime;
  if (name !== 'shoot') {
    const last = lastPlayed.get(name);
    if (last !== undefined && now - last < RETRIGGER_GUARD) return;
  }
  lastPlayed.set(name, now);
  const pitch = opts && typeof opts.pitch === 'number' ? clamp(opts.pitch, 0.25, 4) : 1;
  const gain = opts && typeof opts.gain === 'number' ? clamp(opts.gain, 0, 2) : 1;
  const pan = opts && typeof opts.pan === 'number' ? clamp(opts.pan, -1, 1) : 0;
  build(now + 0.002, pitch, gain, pan);
}

export function startMusic() {
  if (!ctx || musicOn) return;
  musicOn = true;
  stepIndex = 0;
  activeLevel = intensity;
  nextStepTime = ctx.currentTime + 0.08;
  schedulerId = setInterval(musicScheduler, TICK_MS);
}

export function stopMusic() {
  if (!musicOn) return;
  musicOn = false;
  clearInterval(schedulerId);
  schedulerId = 0;
}

/** 0 menu, 1 calmo, 2 azione, 3 boss. Il cambio si sente dalla battuta successiva. */
export function setMusicIntensity(level) {
  if (typeof level !== 'number') return;
  intensity = clamp(Math.round(level), 0, 3);
}

/** Abbassa la musica per lasciar passare un colpo grosso, poi la riporta su. */
export function duckMusic(seconds, amount) {
  if (!ctx) return;
  const a = clamp(typeof amount === 'number' ? amount : 0.5, 0, 0.95);
  const s = Math.max(0.05, typeof seconds === 'number' ? seconds : 0.4);
  const now = ctx.currentTime;
  musicDuck.gain.cancelScheduledValues(now);
  musicDuck.gain.setTargetAtTime(1 - a, now, 0.02);
  musicDuck.gain.setTargetAtTime(1, now + s, 0.18);
}

/** Stacca tutto: timer, sottoscrizioni, contesto. */
export function disposeAudio() {
  stopMusic();
  for (let i = 0; i < subs.length; i++) subs[i]();
  subs.length = 0;
  lastPlayed.clear();
  activeVoices = 0;
  intensity = 0;
  activeLevel = 0;
  if (!ctx) return;
  const closing = ctx;
  ctx = null;
  master = null;
  compressor = null;
  busSfx = null;
  busMusic = null;
  musicDuck = null;
  convolver = null;
  sfxSend = null;
  musicSend = null;
  reverbReturn = null;
  noiseBuf = null;
  const p = closing.close();
  if (p && typeof p.catch === 'function') p.catch(() => {});
}
