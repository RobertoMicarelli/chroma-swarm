// Sfondo di CHROMA SWARM: nebulosa additiva su canvas offscreen, tre strati di
// stelle con parallasse opposta al moto della nave, griglia prospettica synthwave
// e onde radiali per le esplosioni grosse. Non conosce nulla della logica di gioco.
// Dipende da: ../core/math.js, ./palette.js, ./draw.js.

import { TAU, VIEW_W, VIEW_H, clamp, damp, lerp, wrapValue } from '../core/math.js';
import { col, cycle, hueOf, getPaletteName } from './palette.js';
import { neonLine, neonDot, neonCircle, withAdditive } from './draw.js';

/** La nebulosa vive a meta' risoluzione: si rigenera al massimo ogni NEB_REFRESH. */
const NEB_SCALE = 0.5;
const NEB_W = Math.round(VIEW_W * NEB_SCALE);
const NEB_H = Math.round(VIEW_H * NEB_SCALE);
const NEB_REFRESH = 0.5;
const NEB_BLOBS = 6;

/** Le stelle sono raggruppate in bucket di colore per disegnarle in pochi batch. */
const BUCKETS = 8;
const STAR_TOKENS = ['star', 'white', 'player', 'nebula', 'enemy2', 'enemy1', 'enemy3', 'uiAccent'];
const HERO_COUNT = 12;

const PULSE_SLOTS = 4;
const PULSE_TIME = 0.9;
const STREAK_T = 0.055;

const LAYER_DEFS = [
  { count: 170, parallax: 0.06, drift: 3, rMin: 0.45, rMax: 1.05, alpha: 0.40, streak: false },
  { count: 110, parallax: 0.19, drift: 7, rMin: 0.85, rMax: 1.65, alpha: 0.62, streak: false },
  { count: 60, parallax: 0.44, drift: 13, rMin: 1.35, rMax: 2.50, alpha: 0.92, streak: true },
];

const layers = [];
const heroes = [];
const blobs = [];
const pulses = [];
const bucketColors = new Array(BUCKETS).fill('hsl(0 0% 100%)');
/** Opzioni riusate: niente oggetti nuovi dentro il ciclo di disegno. */
const RING_OPTS = { width: 2, glow: 16 };

let ready = false;
let fieldSeed = 7;
let neb = null;
let nebCtx = null;
let nebReady = false;
let nebTimer = NEB_REFRESH;
let lastPalette = '';
let time = 0;
let smVx = 0;
let smVy = 0;
let intensity = 0.35;
let intensityTarget = 0.35;
let reduced = false;
let mqReduced = false;

// Appoggi per il batch additivo: evitano di allocare una closure per frame.
let batchCtx = null;

// --- utilita' interne -----------------------------------------------------

/** mulberry32: campo stellare riproducibile dallo stesso seme. */
function makeLocalRng(seed) {
  let a = (seed >>> 0) || 1;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function byBucket(a, b) {
  return a.bucket - b.bucket;
}

/** Il moto ridotto arriva dalle impostazioni; in mancanza vale la preferenza di sistema. */
function isReduced(world) {
  const settings = world && world.settings;
  if (settings && typeof settings.reducedMotion === 'boolean') return settings.reducedMotion;
  if (world && typeof world.reducedMotion === 'boolean') return world.reducedMotion;
  return mqReduced;
}

function refreshColors() {
  lastPalette = getPaletteName();
  for (let b = 0; b < BUCKETS; b++) bucketColors[b] = col(STAR_TOKENS[b], 1);
}

function ensureNebulaCanvas() {
  if (neb) return;
  if (typeof OffscreenCanvas === 'function') {
    neb = new OffscreenCanvas(NEB_W, NEB_H);
  } else if (typeof document !== 'undefined') {
    neb = document.createElement('canvas');
    neb.width = NEB_W;
    neb.height = NEB_H;
  }
  if (neb) nebCtx = neb.getContext('2d');
}

/** Ridisegna la nebulosa: gradienti radiali che ruotano lentamente di tinta. */
function buildNebula() {
  nebReady = true;
  if (!nebCtx) return;
  const g = nebCtx;
  const drift = reduced ? 0.25 : 1;
  const hueBase = hueOf('nebula');
  const hueT = time * (reduced ? 0.012 : 0.05);
  const boost = 0.6 + 0.4 * intensity;

  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, NEB_W, NEB_H);
  g.globalCompositeOperation = 'lighter';

  // Velatura verticale: da' profondita' senza coprire la zona di gioco.
  const wash = g.createLinearGradient(0, 0, 0, NEB_H);
  wash.addColorStop(0, col('bg2', 0.5 * boost));
  wash.addColorStop(0.55, col('bg1', 0.22 * boost));
  wash.addColorStop(1, col('bg0', 0));
  g.fillStyle = wash;
  g.fillRect(0, 0, NEB_W, NEB_H);

  for (let i = 0; i < blobs.length; i++) {
    const b = blobs[i];
    const cx = b.x + Math.cos(time * b.sp + b.ph) * b.dr * drift;
    const cy = b.y + Math.sin(time * b.sp * 0.72 + b.ph) * b.dr * 0.62 * drift;
    const grad = g.createRadialGradient(cx, cy, 0, cx, cy, b.r);
    const phase = hueT + i * 0.21;
    grad.addColorStop(0, cycle(hueBase + b.hue, phase, 54, b.a * boost));
    grad.addColorStop(0.55, cycle(hueBase + b.hue + 26, phase + 0.4, 54, b.a * 0.45 * boost));
    grad.addColorStop(1, cycle(hueBase + b.hue, phase, 54, 0));
    g.fillStyle = grad;
    g.fillRect(cx - b.r, cy - b.r, b.r * 2, b.r * 2);
  }
  g.globalCompositeOperation = 'source-over';
}

/** Griglia synthwave con orizzonte basso: tenue, pulsa con l'intensita'. */
function drawGrid(ctx, w, h) {
  const horizon = h * 0.775;
  const depth = h - horizon;
  const vp = w * 0.5;
  const pulse = reduced ? 0.5 : 0.5 + 0.5 * Math.sin(time * 1.5);
  const base = 0.05 + 0.1 * intensity + (reduced ? 0 : 0.035 * intensity * pulse);
  const lineColor = col('grid', base * 1.1);

  neonLine(ctx, 0, horizon, w, horizon, col('grid', Math.min(0.5, base * 2.4)), 1.4, 14);

  const COLS = 11;
  for (let i = 0; i <= COLS; i++) {
    const u = (i / COLS) * 2 - 1;
    neonLine(ctx, vp + u * 16, horizon, vp + u * w * 1.6, h, lineColor, 1, 5);
  }

  const ROWS = 9;
  const scroll = reduced ? 0 : (time * 0.22) % 1;
  for (let i = 0; i < ROWS; i++) {
    const k = ((i + scroll) % ROWS) / ROWS;
    const y = horizon + depth * Math.pow(k, 2.5);
    neonLine(ctx, 0, y, w, y, col('grid', base * (0.22 + 0.78 * k)), 1, 4);
  }
}

/** Disegno delle stelle, un batch per bucket di colore (chiamata da withAdditive). */
function drawStarLayers() {
  const ctx = batchCtx;
  if (!ctx) return;
  const bright = 0.82 + 0.26 * intensity;

  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li];
    const def = layer.def;
    const stars = layer.stars;
    const starts = layer.starts;
    ctx.globalAlpha = clamp(def.alpha * bright, 0, 1);

    // Le stelle vicine si allungano nella direzione del moto.
    if (def.streak) {
      const ex = layer.vx * STREAK_T;
      const ey = layer.vy * STREAK_T;
      if (ex * ex + ey * ey > 4) {
        ctx.lineCap = 'round';
        ctx.lineWidth = def.rMin;
        for (let b = 0; b < BUCKETS; b++) {
          const s0 = starts[b];
          const s1 = starts[b + 1];
          if (s1 <= s0) continue;
          ctx.strokeStyle = bucketColors[b];
          ctx.beginPath();
          for (let i = s0; i < s1; i++) {
            const s = stars[i];
            ctx.moveTo(s.x, s.y);
            ctx.lineTo(s.x - ex, s.y - ey);
          }
          ctx.stroke();
        }
      }
    }

    for (let b = 0; b < BUCKETS; b++) {
      const s0 = starts[b];
      const s1 = starts[b + 1];
      if (s1 <= s0) continue;
      ctx.fillStyle = bucketColors[b];
      ctx.beginPath();
      for (let i = s0; i < s1; i++) {
        const s = stars[i];
        if (s.r < 1.1) {
          ctx.rect(s.x - s.r, s.y - s.r, s.r * 2, s.r * 2);
        } else {
          ctx.moveTo(s.x + s.r, s.y);
          ctx.arc(s.x, s.y, s.r, 0, TAU);
        }
      }
      ctx.fill();
    }
  }

  ctx.globalAlpha = 1;
  // Poche stelle "eroe" con il blob neon condiviso, per agganciare lo sfondo al resto.
  for (let i = 0; i < heroes.length; i++) {
    const s = heroes[i];
    const tw = reduced ? 0.85 : 0.68 + 0.32 * Math.sin(time * s.tws + s.phase);
    neonDot(ctx, s.x, s.y, s.r * 2.6, bucketColors[s.bucket], tw * (0.55 + 0.45 * intensity));
  }
}

function drawPulses(ctx, w, h) {
  if (reduced) return;
  const maxR = Math.sqrt(w * w + h * h) * 0.62;
  const cx = w * 0.5;
  const cy = h * 0.5;
  for (let i = 0; i < pulses.length; i++) {
    const p = pulses[i];
    if (!p.active) continue;
    const k = clamp(p.t / PULSE_TIME, 0, 1);
    const inv = 1 - k;
    const a = inv * inv * p.strength;
    if (a <= 0.004) continue;
    const r = lerp(46, maxR, 1 - inv * inv * inv);
    RING_OPTS.width = 1 + 2.6 * inv;
    RING_OPTS.glow = 10 + 20 * inv;
    neonCircle(ctx, cx, cy, r, col('nebula', a * 0.55), RING_OPTS);
    RING_OPTS.width = 1;
    RING_OPTS.glow = 8;
    neonCircle(ctx, cx, cy, r * 0.84, col('star', a * 0.3), RING_OPTS);
  }
}

// --- API ------------------------------------------------------------------

export function initStarfield(seed = 7) {
  fieldSeed = (seed >>> 0) || 7;
  const rnd = makeLocalRng(fieldSeed);

  layers.length = 0;
  heroes.length = 0;
  for (let li = 0; li < LAYER_DEFS.length; li++) {
    const def = LAYER_DEFS[li];
    const stars = new Array(def.count);
    for (let i = 0; i < def.count; i++) {
      stars[i] = {
        x: rnd() * VIEW_W,
        y: rnd() * VIEW_H,
        r: def.rMin + rnd() * (def.rMax - def.rMin),
        bucket: Math.min(BUCKETS - 1, Math.floor(rnd() * BUCKETS)),
        phase: rnd() * TAU,
        tws: 1.2 + rnd() * 2.4,
      };
    }
    stars.sort(byBucket);
    // Offset dei bucket: ogni gruppo di colore e' un tratto contiguo dell'array.
    const starts = new Int32Array(BUCKETS + 1);
    for (let i = 0; i < stars.length; i++) starts[stars[i].bucket + 1]++;
    for (let b = 0; b < BUCKETS; b++) starts[b + 1] += starts[b];
    layers.push({ def, stars, starts, vx: 0, vy: 0 });
  }

  const near = layers[layers.length - 1].stars;
  for (let i = 0; i < HERO_COUNT && i < near.length; i++) {
    heroes.push(near[Math.floor((i + 0.5) * near.length / HERO_COUNT)]);
  }

  blobs.length = 0;
  for (let i = 0; i < NEB_BLOBS; i++) {
    blobs.push({
      x: (0.12 + rnd() * 0.76) * NEB_W,
      y: (0.08 + rnd() * 0.72) * NEB_H,
      r: (0.22 + rnd() * 0.3) * NEB_W,
      hue: -70 + rnd() * 140,
      ph: rnd() * TAU,
      sp: 0.05 + rnd() * 0.09,
      dr: 8 + rnd() * 18,
      a: 0.055 + rnd() * 0.05,
    });
  }

  pulses.length = 0;
  for (let i = 0; i < PULSE_SLOTS; i++) pulses.push({ t: 0, strength: 0, active: false });

  if (typeof globalThis.matchMedia === 'function') {
    try {
      mqReduced = globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      mqReduced = false;
    }
  }

  ensureNebulaCanvas();
  refreshColors();
  time = 0;
  smVx = 0;
  smVy = 0;
  nebReady = false;
  nebTimer = NEB_REFRESH;
  ready = true;
}

export function updateStarfield(dt, world) {
  if (!ready) initStarfield(fieldSeed);
  const w = world && world.w ? world.w : VIEW_W;
  const h = world && world.h ? world.h : VIEW_H;

  reduced = isReduced(world);
  time = world && Number.isFinite(world.t) ? world.t : time + dt;
  intensity = damp(intensity, intensityTarget, 3.2, dt);

  // Parallasse: le stelle scorrono al contrario della nave, con smorzamento.
  const player = world && world.player;
  const pvx = player && Number.isFinite(player.vx) ? player.vx : 0;
  const pvy = player && Number.isFinite(player.vy) ? player.vy : 0;
  const scale = reduced ? 0.3 : 1;
  smVx = damp(smVx, -pvx * scale, 2.6, dt);
  smVy = damp(smVy, -pvy * scale, 2.6, dt);

  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li];
    const def = layer.def;
    const stars = layer.stars;
    layer.vx = smVx * def.parallax;
    layer.vy = smVy * def.parallax + def.drift * (reduced ? 0.3 : 1);
    const dx = layer.vx * dt;
    const dy = layer.vy * dt;
    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      s.x = wrapValue(s.x + dx, 0, w);
      s.y = wrapValue(s.y + dy, 0, h);
    }
  }

  for (let i = 0; i < pulses.length; i++) {
    const p = pulses[i];
    if (!p.active) continue;
    p.t += dt;
    if (p.t >= PULSE_TIME) {
      p.active = false;
      p.t = 0;
      p.strength = 0;
    }
  }

  if (getPaletteName() !== lastPalette) {
    refreshColors();
    nebReady = false;
  }
  nebTimer += dt;
  if (!nebReady || nebTimer >= NEB_REFRESH) {
    buildNebula();
    nebTimer = 0;
  }
}

export function drawStarfield(ctx, world) {
  if (!ready) initStarfield(fieldSeed);
  const w = world && world.w ? world.w : VIEW_W;
  const h = world && world.h ? world.h : VIEW_H;

  if (neb && nebReady) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.34 + 0.12 * intensity;
    ctx.drawImage(neb, 0, 0, w, h);
    ctx.restore();
  }

  drawGrid(ctx, w, h);

  batchCtx = ctx;
  withAdditive(ctx, drawStarLayers);
  batchCtx = null;

  drawPulses(ctx, w, h);
}

export function setStarfieldIntensity(v) {
  intensityTarget = clamp(Number.isFinite(v) ? v : 0, 0, 1);
}

export function pulseStarfield(strength) {
  if (!ready) initStarfield(fieldSeed);
  const s = clamp(Number.isFinite(strength) ? strength : 1, 0, 1);
  if (s <= 0) return;
  let slot = null;
  for (let i = 0; i < pulses.length; i++) {
    if (!pulses[i].active) {
      slot = pulses[i];
      break;
    }
  }
  if (!slot) {
    // Tutti gli slot occupati: si ricicla l'onda piu' avanzata.
    slot = pulses[0];
    for (let i = 1; i < pulses.length; i++) {
      if (pulses[i].t > slot.t) slot = pulses[i];
    }
  }
  slot.active = true;
  slot.t = 0;
  slot.strength = s;
}
