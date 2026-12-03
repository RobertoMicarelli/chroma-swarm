// Campo di asteroidi: sagome poligonali irregolari generate una sola volta alla nascita,
// deriva con wrap sul toro, rotazione propria, urti elastici fra rocce e frantumazione
// in due figli di taglia inferiore.
// Dipende da: ../core/math.js, ../core/events.js, ../render/draw.js, ../render/palette.js.

import { TAU, clamp, wrapPosition, wrappedDist, angleTo } from '../core/math.js';
import { bus } from '../core/events.js';
import { neonPath, neonLine, neonDot, wrapDraw } from '../render/draw.js';
import { col, shift, hueOf } from '../render/palette.js';

/** Raggio e punti vita per taglia: indice 1..3 (l'indice 0 non e' usato). */
const SIZE_RADIUS = [0, 15, 27, 46];
const SIZE_HP = [0, 1, 2, 3];

/** Distanza minima dal giocatore per una roccia che entra dal bordo. */
const MIN_PLAYER_DIST = 260;
/** Tetto di velocita': impedisce accumuli dopo molti rimbalzi e frantumazioni. */
const MAX_SPEED = 260;
const FLASH_TIME = 0.26;
const DEG = Math.PI / 180;
const MAX_VERTS = 16;

/** Punti riusati per costruire il poligono a ogni disegno: nessuna allocazione per frame. */
const PT_CACHE = [];
for (let i = 0; i < MAX_VERTS; i++) PT_CACHE.push({ x: 0, y: 0 });
const polyPts = [];

/** Opzioni di neonPath mutate di volta in volta invece di essere ricreate. */
const BODY_OPTS = { width: 2, glow: 14, close: true, fill: null, fillAlpha: 0.08 };

// Stato del disegno in corso: wrapDraw richiama sempre la stessa funzione, cosi' non
// si alloca una closure per ogni asteroide a ogni fotogramma.
let dctx = null;
let curr = null;
let currCos = 1;
let currSin = 0;
let currFlash = 0;
let currCrack = '';
let currHalo = '';

/** Componente piu' corta di uno spostamento su un asse ciclico (versione senza allocazioni). */
function span(d, size) {
  const half = size * 0.5;
  let r = d % size;
  if (r > half) r -= size;
  else if (r < -half) r += size;
  return r;
}

/** Normalizza lo scostamento di tinta in [-180, 180]; senza valore lo sorteggia. */
function normalizeHue(h, rng) {
  if (!Number.isFinite(h)) return Math.round(rng.range(-18, 18));
  let v = h % 360;
  if (v > 180) v -= 360;
  else if (v < -180) v += 360;
  return v;
}

/**
 * Scostamento di tinta dal token `asteroid`: i frammenti piccoli virano verso
 * `asteroidHot` prendendo la via angolare piu' breve fra le due tinte.
 */
function hueDeltaFor(size, jitter) {
  const base = hueOf('asteroid');
  const hot = hueOf('asteroidHot');
  const toHot = ((hot - base + 540) % 360) - 180;
  const t = (3 - size) * 0.5;
  return toHot * t * 0.85 + jitter;
}

/** Genera vertici e crepe una volta sola: al disegno restano solo rotazione e traslazione. */
function buildShape(a, rng) {
  const n = rng.int(9, 13);
  const step = TAU / n;
  const verts = new Array(n);
  for (let i = 0; i < n; i++) {
    const ang = i * step + rng.range(-0.3, 0.3) * step;
    const r = a.radius * (1 + rng.range(-0.28, 0.28));
    verts[i] = { x: Math.cos(ang) * r, y: Math.sin(ang) * r };
  }
  a.verts = verts;

  const k = rng.int(2, 3);
  const cracks = new Float32Array(k * 4);
  for (let c = 0; c < k; c++) {
    const i = rng.int(0, n - 1);
    const j = (i + rng.int(3, n - 3)) % n;
    const v1 = verts[i];
    const v2 = verts[j];
    const t1 = rng.range(0.55, 0.82);
    const t2 = rng.range(0.2, 0.5);
    const o = c * 4;
    cracks[o] = v1.x * t1;
    cracks[o + 1] = v1.y * t1;
    cracks[o + 2] = v2.x * t2;
    cracks[o + 3] = v2.y * t2;
  }
  a.cracks = cracks;
}

function removeFromList(list, item) {
  const i = list.indexOf(item);
  if (i < 0) return;
  const last = list.pop();
  if (i < list.length) list[i] = last;
}

function limitSpeed(a) {
  const s2 = a.vx * a.vx + a.vy * a.vy;
  if (s2 <= MAX_SPEED * MAX_SPEED) return;
  const k = MAX_SPEED / Math.sqrt(s2);
  a.vx *= k;
  a.vy *= k;
}

/** Urto elastico fra due rocce lungo la normale, piu' separazione pesata sulle masse. */
function bounce(a, b, nx, ny, dist, overlap) {
  const rvn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
  const ma = a.mass;
  const mb = b.mass;
  const total = ma + mb;
  if (rvn < 0) {
    const j = (-2 * rvn) / (1 / ma + 1 / mb);
    a.vx -= (j * nx) / ma;
    a.vy -= (j * ny) / ma;
    b.vx += (j * nx) / mb;
    b.vy += (j * ny) / mb;
    limitSpeed(a);
    limitSpeed(b);
  }
  if (overlap > 0 && dist > 0.001) {
    const sa = (overlap * mb) / total;
    const sb = (overlap * ma) / total;
    a.x -= nx * sa;
    a.y -= ny * sa;
    b.x += nx * sb;
    b.y += ny * sb;
  }
}

function resolveRockCollisions(list, w, h) {
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a.dead) continue;
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j];
      if (b.dead) continue;
      const dx = span(b.x - a.x, w);
      const dy = span(b.y - a.y, h);
      const rr = a.radius + b.radius;
      const d2 = dx * dx + dy * dy;
      if (d2 >= rr * rr) continue;
      let dist = Math.sqrt(d2);
      let nx;
      let ny;
      if (dist < 0.001) {
        // Rocce perfettamente sovrapposte: si sceglie una normale arbitraria stabile.
        dist = 0.001;
        nx = 1;
        ny = 0;
      } else {
        nx = dx / dist;
        ny = dy / dist;
      }
      bounce(a, b, nx, ny, dist, rr - dist);
      wrapPosition(a, w, h);
      wrapPosition(b, w, h);
    }
  }
}

/** Alza il lampo di impatto quando le collisioni segnalano un colpo sulla roccia. */
bus.on('hit:asteroid', (payload) => {
  const a = payload && payload.asteroid;
  if (a) a.flashTimer = FLASH_TIME;
});

/**
 * Crea una roccia. opts: {x, y, size:1|2|3, vx, vy, hue}.
 * `hue` e' lo scostamento di tinta in gradi rispetto al token `asteroid`.
 */
export function spawnAsteroid(world, opts = {}) {
  const rng = world.rng;
  const size = clamp(Math.round(opts.size ?? 3), 1, 3);
  const radius = SIZE_RADIUS[size];
  const a = {
    x: Number.isFinite(opts.x) ? opts.x : rng.range(0, world.w),
    y: Number.isFinite(opts.y) ? opts.y : rng.range(0, world.h),
    vx: Number.isFinite(opts.vx) ? opts.vx : 0,
    vy: Number.isFinite(opts.vy) ? opts.vy : 0,
    size,
    radius,
    mass: radius * radius,
    hp: SIZE_HP[size],
    maxHp: SIZE_HP[size],
    angle: rng.angle(),
    spin: rng.range(0.22, 0.62) * rng.sign() * (1 + (3 - size) * 0.4),
    jitter: normalizeHue(opts.hue, rng),
    flashTimer: 0,
    dead: false,
    // Colore risolto a ogni disegno: cosi' segue i cambi di palette a runtime.
    color: '',
    verts: null,
    cracks: null,
  };
  buildShape(a, rng);
  limitSpeed(a);
  wrapPosition(a, world.w, world.h);
  world.asteroids.push(a);
  return a;
}

/** Fa entrare `count` rocce dai bordi, mai addosso al giocatore. */
export function spawnAsteroidField(world, count) {
  const n = Math.max(0, Math.floor(count));
  const rng = world.rng;
  const w = world.w;
  const h = world.h;
  const player = world.player;
  for (let k = 0; k < n; k++) {
    let x = 0;
    let y = 0;
    let bestD = -1;
    for (let attempt = 0; attempt < 14; attempt++) {
      const side = rng.int(0, 3);
      let cx;
      let cy;
      if (side === 0) { cx = rng.range(0, w); cy = 8; }
      else if (side === 1) { cx = w - 8; cy = rng.range(0, h); }
      else if (side === 2) { cx = rng.range(0, w); cy = h - 8; }
      else { cx = 8; cy = rng.range(0, h); }
      const d = player ? wrappedDist(player.x, player.y, cx, cy, w, h) : Infinity;
      if (d > bestD) { bestD = d; x = cx; y = cy; }
      if (d >= MIN_PLAYER_DIST) break;
    }
    const ang = angleTo(x, y, w * 0.5, h * 0.5) + rng.range(-0.7, 0.7);
    const speed = rng.range(30, 90);
    spawnAsteroid(world, {
      x,
      y,
      vx: Math.cos(ang) * speed,
      vy: Math.sin(ang) * speed,
      size: rng.chance(0.25) ? 2 : 3,
    });
  }
}

export function updateAsteroids(world, dt) {
  const list = world.asteroids;
  if (list.length === 0) return;
  const w = world.w;
  const h = world.h;

  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    a.x += a.vx * dt;
    a.y += a.vy * dt;
    wrapPosition(a, w, h);
    a.angle += a.spin * dt;
    if (a.angle > TAU || a.angle < -TAU) a.angle %= TAU;
    if (a.flashTimer > 0) a.flashTimer -= dt;
  }

  resolveRockCollisions(list, w, h);

  for (let i = list.length - 1; i >= 0; i--) {
    if (!list[i].dead) continue;
    const last = list.pop();
    if (i < list.length) list[i] = last;
  }
}

/** Disegna una sola replica della roccia: la chiama wrapDraw per ogni specchiatura. */
function drawAsteroidAt(px, py) {
  const a = curr;
  const verts = a.verts;
  const n = verts.length;
  polyPts.length = n;
  for (let i = 0; i < n; i++) {
    const v = verts[i];
    const p = PT_CACHE[i];
    p.x = px + v.x * currCos - v.y * currSin;
    p.y = py + v.x * currSin + v.y * currCos;
    polyPts[i] = p;
  }
  neonPath(dctx, polyPts, a.color, BODY_OPTS);

  const cracks = a.cracks;
  for (let o = 0; o < cracks.length; o += 4) {
    const x1 = px + cracks[o] * currCos - cracks[o + 1] * currSin;
    const y1 = py + cracks[o] * currSin + cracks[o + 1] * currCos;
    const x2 = px + cracks[o + 2] * currCos - cracks[o + 3] * currSin;
    const y2 = py + cracks[o + 2] * currSin + cracks[o + 3] * currCos;
    neonLine(dctx, x1, y1, x2, y2, currCrack, 1, 6);
  }

  if (currFlash > 0) neonDot(dctx, px, py, Math.round(a.radius * 1.2), currHalo, currFlash * 0.9);
}

export function drawAsteroids(ctx, world) {
  const list = world.asteroids;
  if (list.length === 0) return;
  dctx = ctx;
  currCrack = shift('asteroid', 14, 0.4);
  currHalo = col('asteroidHot', 1);

  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    const delta = hueDeltaFor(a.size, a.jitter);
    const flash = a.flashTimer > 0 ? a.flashTimer / FLASH_TIME : 0;
    a.color = shift('asteroid', delta, 1);
    curr = a;
    currCos = Math.cos(a.angle);
    currSin = Math.sin(a.angle);
    currFlash = flash;
    BODY_OPTS.fill = a.color;
    BODY_OPTS.fillAlpha = 0.07 + flash * 0.22;
    BODY_OPTS.width = a.size === 3 ? 2.4 : (a.size === 2 ? 2 : 1.6);
    BODY_OPTS.glow = 10 + a.size * 3 + flash * 16;
    wrapDraw(ctx, a.x, a.y, a.radius + 10, drawAsteroidAt);
  }

  curr = null;
  dctx = null;
}

/**
 * Frantuma la roccia: due figli di taglia inferiore, deviati di 25-55 gradi rispetto
 * all'angolo d'impatto e piu' veloci del 35%. La taglia 1 non si divide.
 * Emette sempre `split:asteroid` e ritorna l'elenco dei figli.
 */
export function splitAsteroid(world, asteroid, impactAngle) {
  const children = [];
  if (!asteroid || asteroid.dead) return children;
  asteroid.dead = true;
  asteroid.hp = 0;
  removeFromList(world.asteroids, asteroid);

  if (asteroid.size > 1) {
    const rng = world.rng;
    const base = Number.isFinite(impactAngle) ? impactAngle : Math.atan2(asteroid.vy, asteroid.vx);
    const speed = Math.max(Math.hypot(asteroid.vx, asteroid.vy), 46) * 1.35;
    const childSize = asteroid.size - 1;
    const r = SIZE_RADIUS[childSize];
    for (let k = 0; k < 2; k++) {
      const ang = base + rng.range(25, 55) * DEG * (k === 0 ? 1 : -1);
      children.push(spawnAsteroid(world, {
        x: asteroid.x + Math.cos(ang) * r * 0.7,
        y: asteroid.y + Math.sin(ang) * r * 0.7,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed,
        size: childSize,
        hue: asteroid.jitter,
      }));
    }
  }

  bus.emit('split:asteroid', { asteroid, children, x: asteroid.x, y: asteroid.y });
  return children;
}

export function clearAsteroids(world) {
  world.asteroids.length = 0;
}
