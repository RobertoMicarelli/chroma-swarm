// Particellare di CHROMA SWARM: un solo pool con campo 'kind' (spark, dot, ring, shock,
// debris, text, beam), fisica con drag/gravita'/wrap sul toro e generatori multicolore.
// Si iscrive da solo agli eventi di gioco: i moduli di gioco non chiamano i generatori.
// Dipende da: ./draw.js, ./palette.js, ../core/math.js, ../core/pool.js, ../core/events.js.

import { TAU, VIEW_W, VIEW_H, clamp, wrapPosition, angleTo, Ease } from '../core/math.js';
import { col, hsl, shift, cycle } from './palette.js';
import { neonLine, neonCircle, neonDot, neonText, wrapDraw, withAdditive } from './draw.js';
import { makePool } from '../core/pool.js';
import { bus } from '../core/events.js';

/** Priorita': quando il budget e' pieno si scartano prima le particelle di riempimento. */
const PRIO_FILLER = 0;
const PRIO_NORM = 1;
const PRIO_BIG = 2;
const PRIO_CRIT = 3;

const DEFAULT_BUDGET = 1400;
/** Margine oltre il budget riservato alle sole particelle critiche (testi, raggi). */
const OVERFLOW = 64;
const EMPTY = {};

/** Tinte usate per variare il colore base di un'esplosione: e' l'effetto multicolor. */
const EXPLOSION_TINTS = [-46, -22, -8, 0, 14, 30, 52, 74];
/** Tinta dei lampi alla bocca di fuoco, per tipo di proiettile. */
const MUZZLE_TOKENS = {
  plasma: 'bulletP', laser: 'bulletLaser', homing: 'bulletHoming', wave: 'bulletP',
  bolt: 'bulletE', spread: 'bulletE', mine: 'mine', beam: 'bulletE',
};

const HSL_RE = /hsl\(\s*(-?[\d.]+)(?:deg)?\s*,?\s*([\d.]+)%\s*,?\s*([\d.]+)%/;
const WHITE_PARTS = [0, 0, 100];
const SCRATCH = [0, 0, 0];
const partsCache = new Map();

/** Opzioni riusate dai disegni: nessun oggetto nuovo dentro il ciclo di draw. */
const RING_OPTS = { width: 2, glow: 16 };
const TEXT_OPTS = {
  size: 18, color: '#fff', glow: 16, align: 'center', baseline: 'middle',
  weight: 800, letterSpacing: 1, alpha: 1,
};

let budget = DEFAULT_BUDGET;
let viewW = VIEW_W;
let viewH = VIEW_H;
let reduced = false;
let mqReduced = false;
let subs = null;

// Appoggi del disegno: evitano di allocare una closure per ogni particella.
let drawCtx = null;
let cur = null;
let curColor = '';
let curSize = 1;
let curWidth = 1;
let curGlow = 10;
let curAlpha = 1;

function makeParticle() {
  return {
    kind: 'dot',
    x: 0, y: 0, x2: 0, y2: 0,
    vx: 0, vy: 0,
    drag: 0, gravity: 0,
    age: 0, life: 1,
    h: 0, s: 100, l: 60, h2: 0, l2: 60,
    a0: 1, a1: 0, fade: 2,
    size0: 2, size1: 0,
    w0: 2, w1: 1,
    rot: 0, spin: 0,
    glow: 12,
    text: '',
    wrap: true,
    prio: PRIO_NORM,
  };
}

function resetParticle(p) {
  p.text = '';
  p.vx = 0;
  p.vy = 0;
  p.spin = 0;
  p.gravity = 0;
  p.age = 0;
}

const pool = makePool(makeParticle, resetParticle, 320);

// --- utilita' interne -----------------------------------------------------

function rnd(a, b) {
  return a + Math.random() * (b - a);
}

function rndSign() {
  return Math.random() < 0.5 ? -1 : 1;
}

/** Il moto ridotto arriva dalle impostazioni; in mancanza vale la preferenza di sistema. */
function isReduced(world) {
  const settings = world && world.settings;
  if (settings && typeof settings.reducedMotion === 'boolean') return settings.reducedMotion;
  if (world && typeof world.reducedMotion === 'boolean') return world.reducedMotion;
  return mqReduced;
}

/** Conteggio richiesto, tagliato del 60% quando il moto ridotto e' attivo. */
function scaled(n) {
  if (!reduced) return Math.max(1, Math.round(n));
  return Math.max(1, Math.round(n * 0.4));
}

/** Scompone un colore in [h, s, l]; un token di palette passa prima da col(). */
function partsOf(color) {
  if (typeof color !== 'string' || color.length === 0) return WHITE_PARTS;
  const css = color.indexOf('(') < 0 ? col(color, 1) : color;
  let p = partsCache.get(css);
  if (p === undefined) {
    const m = HSL_RE.exec(css);
    p = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : WHITE_PARTS;
    if (partsCache.size > 1024) partsCache.clear();
    partsCache.set(css, p);
  }
  return p;
}

/** Variante di tinta: sui token passa da shift() della palette, altrimenti ruota la h. */
function tintParts(color, deltaHue) {
  if (typeof color === 'string' && color.length > 0 && color.indexOf('(') < 0) {
    return partsOf(shift(color, deltaHue, 1));
  }
  const p = partsOf(color);
  SCRATCH[0] = p[0] + deltaHue;
  SCRATCH[1] = p[1];
  SCRATCH[2] = p[2];
  return SCRATCH;
}

/** Scrive sulla particella la tinta di partenza (e, per default, anche quella finale). */
function setTint(p, color, deltaHue) {
  const c = deltaHue === 0 ? partsOf(color) : tintParts(color, deltaHue);
  p.h = c[0];
  p.s = c[1];
  p.l = c[2];
  p.h2 = c[0];
  p.l2 = c[2];
}

/**
 * Prende una particella rispettando il budget: quando si e' pieni si rifiutano le nuove
 * meno importanti, senza mai uccidere quelle gia' vive.
 */
function take(prio) {
  const n = pool.active.length;
  if (n >= budget) {
    if (prio < PRIO_CRIT || n >= budget + OVERFLOW) return null;
  } else if (prio === PRIO_FILLER && n > budget * 0.8) {
    return null;
  }
  const p = pool.get();
  p.age = 0;
  p.prio = prio;
  p.wrap = true;
  p.drag = 0;
  p.gravity = 0;
  p.vx = 0;
  p.vy = 0;
  p.rot = 0;
  p.spin = 0;
  p.fade = 2;
  p.a0 = 1;
  p.a1 = 0;
  p.text = '';
  return p;
}

/** Spark singolo: il cuore di quasi tutti i generatori. */
function addSpark(x, y, angle, speed, color, o, prio) {
  const p = take(prio);
  if (!p) return;
  p.kind = 'spark';
  p.x = x;
  p.y = y;
  p.vx = Math.cos(angle) * speed;
  p.vy = Math.sin(angle) * speed;
  p.drag = o.drag ?? 2.4;
  p.gravity = o.gravity ?? 0;
  p.life = Math.max(0.02, o.life ?? rnd(0.3, 0.62));
  p.size0 = o.size ?? 16;
  p.size1 = o.size1 ?? 2;
  p.w0 = o.width ?? 2.2;
  p.w1 = o.width1 ?? 0.8;
  p.glow = o.glow ?? 14;
  p.a0 = o.alpha ?? 1;
  p.a1 = 0;
  p.fade = o.fade ?? 2;
  p.wrap = o.wrap !== false;
  setTint(p, color, o.hue ?? 0);
  if (o.endHue !== undefined) p.h2 = p.h + o.endHue;
  if (o.endLight !== undefined) p.l2 = clamp(p.l + o.endLight, 0, 100);
}

/** Blob additivo che svanisce: scintille, fiammate, puff di scia. */
function addDot(x, y, vx, vy, color, hue, size, life, prio, alpha) {
  const p = take(prio);
  if (!p) return;
  p.kind = 'dot';
  p.x = x;
  p.y = y;
  p.vx = vx;
  p.vy = vy;
  p.drag = 3.1;
  p.life = life;
  p.size0 = size;
  p.size1 = size * 0.25;
  p.a0 = alpha;
  p.a1 = 0;
  p.fade = 3;
  p.wrap = true;
  setTint(p, color, hue);
}

/** Anello generico: 'ring' sottile e netto, 'shock' largo e trasparente. */
function addRing(kind, x, y, color, r0, r1, duration, w0, w1, alpha, prio) {
  const p = take(prio);
  if (!p) return;
  p.kind = kind;
  p.x = x;
  p.y = y;
  p.life = Math.max(0.05, duration);
  p.size0 = r0;
  p.size1 = r1;
  p.w0 = w0;
  p.w1 = w1;
  p.glow = kind === 'shock' ? 26 : 18;
  p.a0 = alpha;
  p.a1 = 0;
  p.fade = kind === 'shock' ? 2 : 1;
  p.wrap = true;
  p.rot = Math.random() * TAU;
  setTint(p, color, 0);
}

// --- ciclo di vita --------------------------------------------------------

/** Iscrive gli eventi (una sola volta) e azzera il pool. */
export function initParticles() {
  if (subs) {
    for (let i = 0; i < subs.length; i++) subs[i]();
    subs = null;
  }
  if (typeof globalThis.matchMedia === 'function') {
    try {
      mqReduced = globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      mqReduced = false;
    }
  }
  reduced = mqReduced;
  pool.releaseAll();
  subs = [
    bus.on('kill:enemy', onKillEnemy),
    bus.on('hit:enemy', onHitEnemy),
    bus.on('hit:asteroid', onHitAsteroid),
    bus.on('split:asteroid', onSplitAsteroid),
    bus.on('hit:player', onHitPlayer),
    bus.on('death:player', onDeathPlayer),
    bus.on('hyperspace', onHyperspace),
    bus.on('pickup', onPickup),
    bus.on('shoot', onShoot),
    bus.on('rescue:player', onRescue),
  ];
}

export function updateParticles(dt, world) {
  viewW = world && world.w > 0 ? world.w : VIEW_W;
  viewH = world && world.h > 0 ? world.h : VIEW_H;
  reduced = isReduced(world);
  const list = pool.active;
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];
    p.age += dt;
    if (p.age >= p.life) {
      pool.release(p);
      continue;
    }
    if (p.drag > 0) {
      const k = Math.exp(-p.drag * dt);
      p.vx *= k;
      p.vy *= k;
    }
    if (p.gravity !== 0) p.vy += p.gravity * dt;
    if (p.vx !== 0 || p.vy !== 0) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    if (p.spin !== 0) p.rot += p.spin * dt;
    if (p.wrap) wrapPosition(p, viewW, viewH);
  }
}

export function clearParticles() {
  pool.releaseAll();
}

export function particleCount() {
  return pool.active.length;
}

/** Tetto di particelle vive: il renderer lo abbassa in modalita' prestazioni. */
export function setParticleBudget(max) {
  budget = Math.round(clamp(max, 64, 6000));
}

// --- disegno --------------------------------------------------------------

function alphaOf(p, t) {
  const k = 1 - t;
  let e;
  if (p.fade <= 1) e = k;
  else if (p.fade <= 2) e = k * k;
  else e = k * k * k;
  return p.a1 + (p.a0 - p.a1) * e;
}

/** Colore interpolato lungo la vita, con alpha quantizzata per sfruttare la cache. */
function colorAt(p, t, alpha) {
  const h = p.h2 === p.h ? p.h : p.h + (p.h2 - p.h) * t;
  const l = p.l2 === p.l ? p.l : p.l + (p.l2 - p.l) * t;
  return hsl(h, p.s, l, Math.round(alpha * 32) / 32);
}

function paintSpark(px, py) {
  const p = cur;
  const sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
  if (sp > 4) {
    const k = curSize / sp;
    neonLine(drawCtx, px, py, px - p.vx * k, py - p.vy * k, curColor, curWidth, curGlow);
  } else {
    neonDot(drawCtx, px, py, Math.max(1, curWidth), curColor, curAlpha);
  }
}

function paintDot(px, py) {
  neonDot(drawCtx, px, py, curSize, curColor, curAlpha);
}

function paintRing(px, py) {
  RING_OPTS.width = curWidth;
  RING_OPTS.glow = curGlow;
  neonCircle(drawCtx, px, py, curSize, curColor, RING_OPTS);
}

function paintDebris(px, py) {
  const p = cur;
  const half = curSize * 0.5;
  const cx = Math.cos(p.rot) * half;
  const cy = Math.sin(p.rot) * half;
  neonLine(drawCtx, px - cx, py - cy, px + cx, py + cy, curColor, curWidth, curGlow);
}

/** Prima passata: solo i 'dot' e i 'beam', tutti in additivo, senza cambi di stato. */
function additivePass(ctx) {
  const list = pool.active;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.kind !== 'dot' && p.kind !== 'beam') continue;
    const t = p.age / p.life;
    const a = alphaOf(p, t);
    if (a <= 0.01) continue;
    cur = p;
    curAlpha = a > 1 ? 1 : a;
    curSize = p.size0 + (p.size1 - p.size0) * t;
    curColor = colorAt(p, t, 1);
    if (p.kind === 'dot') {
      wrapDraw(ctx, p.x, p.y, curSize, paintDot);
    } else {
      curWidth = p.w0 + (p.w1 - p.w0) * t;
      ctx.globalAlpha = curAlpha;
      neonLine(ctx, p.x, p.y, p.x2, p.y2, curColor, curWidth, p.glow);
      neonDot(ctx, p.x2, p.y2, curWidth * 1.6, curColor, curAlpha);
      ctx.globalAlpha = 1;
    }
  }
}

export function drawParticles(ctx, world) {
  const list = pool.active;
  if (list.length === 0) return;
  const time = world && Number.isFinite(world.t) ? world.t : 0;
  const prevAlpha = ctx.globalAlpha;
  drawCtx = ctx;

  ctx.globalAlpha = 1;
  withAdditive(ctx, additivePass);

  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const kind = p.kind;
    if (kind === 'dot' || kind === 'beam') continue;
    const t = p.age / p.life;
    const a = alphaOf(p, t);
    if (a <= 0.01) continue;
    cur = p;
    curAlpha = a > 1 ? 1 : a;
    curWidth = Math.max(0.4, p.w0 + (p.w1 - p.w0) * t);
    curGlow = p.glow;
    ctx.globalAlpha = curAlpha;

    if (kind === 'spark') {
      curSize = p.size0 + (p.size1 - p.size0) * t;
      curColor = colorAt(p, t, 1);
      wrapDraw(ctx, p.x, p.y, curSize + curWidth, paintSpark);
    } else if (kind === 'debris') {
      curSize = p.size0 + (p.size1 - p.size0) * t;
      curColor = colorAt(p, t, 1);
      wrapDraw(ctx, p.x, p.y, curSize, paintDebris);
    } else if (kind === 'ring' || kind === 'shock') {
      const et = Ease.outCubic(t);
      curSize = Math.max(0.5, p.size0 + (p.size1 - p.size0) * et);
      // L'onda d'urto cambia tinta mentre si espande: e' il tocco arcobaleno.
      curColor = kind === 'shock' ? cycle(p.h, time * 1.8 + p.rot, 44, 1) : colorAt(p, t, 1);
      wrapDraw(ctx, p.x, p.y, curSize + curWidth, paintRing);
    } else if (kind === 'text') {
      TEXT_OPTS.size = Math.max(9, p.size0 + (p.size1 - p.size0) * Ease.outCubic(t));
      TEXT_OPTS.color = colorAt(p, t, 1);
      TEXT_OPTS.glow = p.glow;
      TEXT_OPTS.alpha = 1;
      neonText(ctx, p.text, p.x, p.y, TEXT_OPTS);
    }
  }

  ctx.globalAlpha = prevAlpha;
  drawCtx = null;
  cur = null;
}

// --- generatori -----------------------------------------------------------

export function spark(x, y, angle, speed, color, opts) {
  const o = opts || EMPTY;
  addSpark(x, y, angle, speed, color, o, o.prio ?? PRIO_NORM);
}

export function burst(x, y, count, color, opts) {
  const o = opts || EMPTY;
  const n = scaled(count);
  const base = o.angle ?? 0;
  const spread = o.spread ?? TAU;
  const speed = o.speed ?? 220;
  const prio = o.prio ?? PRIO_NORM;
  for (let i = 0; i < n; i++) {
    const a = base + (spread >= TAU ? Math.random() * TAU : (Math.random() - 0.5) * spread);
    addSpark(x, y, a, speed * rnd(0.45, 1.25), color, o, prio);
  }
}

export function explosion(x, y, color, power = 1) {
  const pw = clamp(power, 0.35, 3.2);
  const k = clamp((pw - 0.5) / 2.1, 0, 1);
  const n = scaled(14 + Math.round(26 * k));

  for (let i = 0; i < n; i++) {
    const a = Math.random() * TAU;
    const tint = EXPLOSION_TINTS[(Math.random() * EXPLOSION_TINTS.length) | 0];
    const p = take(i < 6 ? PRIO_NORM : PRIO_FILLER);
    if (!p) continue;
    const speed = rnd(70, 190 + 230 * pw);
    p.kind = 'spark';
    p.x = x;
    p.y = y;
    p.vx = Math.cos(a) * speed;
    p.vy = Math.sin(a) * speed;
    p.drag = rnd(1.8, 3.4);
    p.life = rnd(0.28, 0.42 + 0.5 * pw);
    p.size0 = rnd(10, 16 + 16 * pw);
    p.size1 = 1.5;
    p.w0 = rnd(1.6, 2.2 + pw);
    p.w1 = 0.7;
    p.glow = 16;
    p.fade = 2;
    setTint(p, color, tint);
    // La coda vira verso una tinta vicina mentre si spegne: il fronte resta multicolore.
    p.h2 = p.h + rnd(-34, 34);
    p.l2 = clamp(p.l - 16, 10, 100);
  }

  ring(x, y, color, 4 + 6 * pw, 34 + 52 * pw, 0.3 + 0.16 * pw, 2 + 2.2 * pw);

  const dn = scaled(3 + Math.round(3 * k));
  for (let i = 0; i < dn; i++) {
    const a = Math.random() * TAU;
    const p = take(PRIO_FILLER);
    if (!p) continue;
    const speed = rnd(60, 150 + 120 * pw);
    p.kind = 'debris';
    p.x = x;
    p.y = y;
    p.vx = Math.cos(a) * speed;
    p.vy = Math.sin(a) * speed;
    p.drag = 1.1;
    p.life = rnd(0.5, 0.9 + 0.4 * pw);
    p.size0 = rnd(7, 13 + 8 * pw);
    p.size1 = p.size0 * 0.55;
    p.w0 = 2;
    p.w1 = 0.9;
    p.glow = 12;
    p.spin = rnd(3, 9) * rndSign();
    p.rot = Math.random() * TAU;
    p.fade = 1;
    setTint(p, color, EXPLOSION_TINTS[(Math.random() * EXPLOSION_TINTS.length) | 0]);
  }

  if (pw >= 1.5) {
    shockwave(x, y, color, 90 + 120 * pw, 0.42 + 0.16 * pw);
    // Nucleo incandescente: e' il lampo piu' violento, via con il moto ridotto.
    if (!reduced) addDot(x, y, 0, 0, 'white', 0, 16 + 20 * pw, 0.18, PRIO_BIG, 0.95);
  }
}

export function ring(x, y, color, r0, r1, duration, width = 3) {
  addRing('ring', x, y, color, r0, r1, duration, width, Math.max(0.6, width * 0.3), reduced ? 0.6 : 0.9, PRIO_BIG);
}

export function shockwave(x, y, color, maxR, duration) {
  addRing('shock', x, y, color, maxR * 0.1, maxR, duration, 16, 1.5, reduced ? 0.18 : 0.34, PRIO_BIG);
}

export function debris(x, y, color, count, opts) {
  const o = opts || EMPTY;
  const n = scaled(count);
  const base = o.angle ?? 0;
  const spread = o.spread ?? TAU;
  const speed = o.speed ?? 150;
  for (let i = 0; i < n; i++) {
    const p = take(o.prio ?? PRIO_NORM);
    if (!p) continue;
    const a = base + (spread >= TAU ? Math.random() * TAU : (Math.random() - 0.5) * spread);
    const sp = speed * rnd(0.5, 1.3);
    p.kind = 'debris';
    p.x = x;
    p.y = y;
    p.vx = Math.cos(a) * sp;
    p.vy = Math.sin(a) * sp;
    p.drag = o.drag ?? 1.2;
    p.gravity = o.gravity ?? 0;
    p.life = Math.max(0.02, o.life ?? rnd(0.5, 1.05));
    p.size0 = o.size ?? rnd(8, 16);
    p.size1 = p.size0 * 0.5;
    p.w0 = o.width ?? 2;
    p.w1 = 0.9;
    p.glow = o.glow ?? 12;
    p.spin = (o.spin ?? rnd(2.5, 8)) * rndSign();
    p.rot = Math.random() * TAU;
    p.fade = 1;
    setTint(p, color, o.hue ?? EXPLOSION_TINTS[(Math.random() * EXPLOSION_TINTS.length) | 0]);
  }
}

export function trailPuff(x, y, angle, color, strength) {
  const s = clamp(strength, 0, 1);
  if (s <= 0.02) return;
  const n = reduced ? 1 : (s > 0.6 ? 2 : 1);
  for (let i = 0; i < n; i++) {
    const a = angle + rnd(-0.35, 0.35);
    const sp = rnd(30, 70 + 90 * s);
    addDot(
      x + rnd(-2, 2), y + rnd(-2, 2),
      Math.cos(a) * sp, Math.sin(a) * sp,
      color, rnd(-18, 18),
      3 + 6 * s, rnd(0.16, 0.3), PRIO_FILLER, 0.55 + 0.4 * s,
    );
  }
}

export function floatText(x, y, text, color, opts) {
  const o = opts || EMPTY;
  const p = take(PRIO_CRIT);
  if (!p) return;
  const size = o.size ?? 18;
  p.kind = 'text';
  p.x = x;
  p.y = y;
  p.vy = -(o.rise ?? 54);
  p.drag = 1.4;
  p.life = Math.max(0.05, o.life ?? 0.95);
  p.size0 = size * 1.22;
  p.size1 = size * 0.92;
  p.glow = o.glow ?? 16;
  p.a0 = 1;
  p.a1 = 0;
  p.fade = 2;
  p.wrap = false;
  p.text = String(text);
  setTint(p, color, 0);
}

export function beam(x1, y1, x2, y2, color, duration, width) {
  const p = take(PRIO_CRIT);
  if (!p) return;
  p.kind = 'beam';
  p.x = x1;
  p.y = y1;
  p.x2 = x2;
  p.y2 = y2;
  p.life = Math.max(0.05, duration);
  p.w0 = width;
  p.w1 = Math.max(0.6, width * 0.15);
  p.glow = 22;
  p.a0 = reduced ? 0.6 : 0.95;
  p.a1 = 0;
  p.fade = 2;
  p.wrap = false;
  setTint(p, color, 0);
}

export function sparkle(x, y, color, count) {
  const n = scaled(count);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * TAU;
    const sp = rnd(25, 120);
    addDot(
      x + Math.cos(a) * rnd(0, 10), y + Math.sin(a) * rnd(0, 10),
      Math.cos(a) * sp, Math.sin(a) * sp,
      color, rnd(-40, 40),
      rnd(2.5, 6), rnd(0.3, 0.7), PRIO_NORM, 1,
    );
  }
}

// --- reazioni agli eventi -------------------------------------------------

/** Colore di un nemico: token o stringa css dal tipo, altrimenti la tinta grezza. */
function enemyColor(enemy) {
  if (enemy) {
    if (typeof enemy.color === 'string' && enemy.color.length > 0) return enemy.color;
    if (Number.isFinite(enemy.hue)) return hsl(enemy.hue, 100, 62, 1);
  }
  return col('enemy1');
}

function radiusOf(entity, fallback) {
  return entity && Number.isFinite(entity.radius) ? entity.radius : fallback;
}

function onKillEnemy(e) {
  if (!e) return;
  const c = enemyColor(e.enemy);
  const r = radiusOf(e.enemy, 14);
  explosion(e.x, e.y, c, clamp(0.8 + r / 22, 0.8, 2.4));
  if (e.points) {
    floatText(e.x, e.y - 12, '+' + e.points, col('combo'), { size: 16 + clamp(e.points / 120, 0, 10) });
  }
}

function onHitEnemy(e) {
  if (!e) return;
  const c = enemyColor(e.enemy);
  const base = e.enemy ? angleTo(e.enemy.x, e.enemy.y, e.x, e.y) : Math.random() * TAU;
  const n = scaled(e.damage > 1 ? 6 : 4);
  for (let i = 0; i < n; i++) {
    addSpark(e.x, e.y, base + rnd(-0.75, 0.75), rnd(110, 300), c, EMPTY, PRIO_FILLER);
  }
  addDot(e.x, e.y, 0, 0, c, 0, 7, 0.14, PRIO_FILLER, 0.8);
}

function onHitAsteroid(e) {
  if (!e) return;
  const c = e.asteroid && typeof e.asteroid.color === 'string' ? e.asteroid.color : col('asteroid');
  debris(e.x, e.y, c, 4, { speed: 120, life: 0.6, size: 9, spin: 5, prio: PRIO_FILLER });
  const n = scaled(4);
  for (let i = 0; i < n; i++) {
    addSpark(e.x, e.y, Math.random() * TAU, rnd(90, 240), col('asteroidHot'), EMPTY, PRIO_FILLER);
  }
}

function onSplitAsteroid(e) {
  if (!e) return;
  const c = e.asteroid && typeof e.asteroid.color === 'string' ? e.asteroid.color : col('asteroid');
  const r = radiusOf(e.asteroid, 27);
  debris(e.x, e.y, c, 7, { speed: 170, life: 0.85, size: 11 + r * 0.2, spin: 6 });
  ring(e.x, e.y, col('asteroidHot'), 6, 26 + r, 0.34, 3);
  const n = scaled(8);
  for (let i = 0; i < n; i++) {
    addSpark(e.x, e.y, Math.random() * TAU, rnd(120, 320), col('asteroidHot'), EMPTY, PRIO_FILLER);
  }
}

function onHitPlayer(e) {
  if (!e) return;
  if (e.shielded) {
    ring(e.x, e.y, col('shield'), 12, 56, 0.42, 4);
    sparkle(e.x, e.y, col('shield'), 10);
    return;
  }
  const n = scaled(16);
  for (let i = 0; i < n; i++) {
    addSpark(e.x, e.y, Math.random() * TAU, rnd(130, 380), col('danger'), EMPTY, PRIO_NORM);
  }
  ring(e.x, e.y, col('bulletE'), 6, 44, 0.3, 3);
}

function onDeathPlayer(e) {
  if (!e) return;
  explosion(e.x, e.y, col('player'), 2.6);
  // Tre scoppi sfalsati su tinte diverse: la morte e' il momento piu' multicolore.
  explosion(e.x + rnd(-24, 24), e.y + rnd(-24, 24), col('thrust'), 1.5);
  explosion(e.x + rnd(-24, 24), e.y + rnd(-24, 24), col('uiAccent'), 1.4);
  if (!reduced) shockwave(e.x, e.y, col('white'), 300, 0.72);
  ring(e.x, e.y, col('shield'), 10, 150, 0.5, 4);
}

function onHyperspace(e) {
  if (!e) return;
  // Implosione: le scintille nascono su un anello e convergono sul punto di partenza.
  const n = scaled(20);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * TAU;
    const dist = rnd(55, 115);
    const life = rnd(0.2, 0.32);
    const p = take(PRIO_NORM);
    if (!p) continue;
    const sp = dist / life;
    p.kind = 'spark';
    p.x = e.fromX + Math.cos(a) * dist;
    p.y = e.fromY + Math.sin(a) * dist;
    p.vx = -Math.cos(a) * sp;
    p.vy = -Math.sin(a) * sp;
    p.drag = 0;
    p.life = life;
    p.size0 = 20;
    p.size1 = 5;
    p.w0 = 2;
    p.w1 = 1;
    p.glow = 16;
    p.fade = 1;
    setTint(p, 'player', rnd(-50, 50));
  }
  ring(e.fromX, e.fromY, col('player'), 100, 4, 0.26, 3);
  // Arrivo: ventaglio di scintille piu' anello di uscita.
  const m = scaled(22);
  for (let i = 0; i < m; i++) {
    addSpark(e.toX, e.toY, Math.random() * TAU, rnd(150, 420), 'playerGlow',
      EMPTY, i < 8 ? PRIO_NORM : PRIO_FILLER);
  }
  sparkle(e.toX, e.toY, col('player'), 10);
  ring(e.toX, e.toY, col('playerGlow'), 4, 70, 0.3, 3);
}

function onPickup(e) {
  if (!e) return;
  sparkle(e.x, e.y, col('gold'), 14);
  ring(e.x, e.y, col('gold'), 6, 46, 0.4, 3);
  if (e.kind) floatText(e.x, e.y - 18, String(e.kind).toUpperCase(), col('gold'), { size: 16 });
}

function onShoot(e) {
  if (!e) return;
  const token = MUZZLE_TOKENS[e.kind] || 'bulletP';
  addDot(e.x, e.y, 0, 0, token, 0, 7, 0.1, PRIO_FILLER, 0.85);
  if (reduced) return;
  for (let i = 0; i < 2; i++) {
    addDot(e.x, e.y, rnd(-50, 50), rnd(-50, 50), token, rnd(-25, 25), rnd(2, 4), 0.14, PRIO_FILLER, 0.6);
  }
}

function onRescue(e) {
  if (!e) return;
  beam(e.x, e.y - 170, e.x, e.y, col('wing'), 0.34, 11);
  sparkle(e.x, e.y, col('wing'), 16);
  ring(e.x, e.y, col('shield'), 8, 64, 0.42, 3);
  const n = scaled(10);
  for (let i = 0; i < n; i++) {
    addSpark(e.x, e.y, -Math.PI * 0.5 + rnd(-1.1, 1.1), rnd(120, 300), col('wing'), EMPTY, PRIO_NORM);
  }
}
