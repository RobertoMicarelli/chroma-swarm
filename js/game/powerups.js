// Capsule power-up: sorteggio pesato, deriva lenta con wrap, attrazione quando il
// magnete e' attivo, rombo neon rotante col glifo del tipo e bordo arcobaleno,
// scadenza con lampeggio. Su `pickup` ritira la capsula raccolta; su `kill:enemy` e
// `split:asteroid` rilascia nuove capsule.
// Dipende da: ../core/math.js, ../core/events.js, ../render/draw.js, ../render/palette.js, ./player.js.

import { TAU, clamp, wrapPosition } from '../core/math.js';
import { bus } from '../core/events.js';
import { neonPath, neonDot, neonText, wrapDraw } from '../render/draw.js';
import { col, cycle, hueOf } from '../render/palette.js';
import { setWeapon, addShield, attachWing } from './player.js';

export const POWERUP_KINDS = [
  'spread', 'laser', 'homing', 'wave', 'shield', 'rapid', 'life', 'bomb', 'wing', 'magnet',
];

/** Pesi del sorteggio: somma 110. */
const WEIGHTS = {
  spread: 18, laser: 14, homing: 12, wave: 10, shield: 14, rapid: 14,
  bomb: 10, magnet: 8, wing: 6, life: 4,
};

/** Token di palette per tipo: la tinta resta leggibile anche nelle varianti accessibili. */
const TOKENS = {
  spread: 'bulletP', laser: 'bulletLaser', homing: 'bulletHoming', wave: 'bulletP',
  shield: 'shield', rapid: 'thrust', life: 'gold', bomb: 'danger', wing: 'wing',
  magnet: 'captor',
};

/** Glifo dentro la capsula: e' il canale leggibile anche senza percepire la tinta. */
const GLYPHS = {
  spread: 'V', laser: 'L', homing: 'C', wave: 'O', shield: 'S', rapid: 'R',
  life: '+', bomb: 'B', wing: 'G', magnet: 'M',
};

const LABELS = {
  spread: 'VENTAGLIO', laser: 'LASER', homing: 'CERCATORI', wave: 'ONDA',
  shield: 'SCUDO', rapid: 'RAFFICA', life: 'VITA', bomb: 'BOMBA', wing: 'GREGARIO',
  magnet: 'CALAMITA',
};

/** Le cinque armi a tempo: le altre raccolte sono effetti istantanei o passivi. */
const WEAPON_KINDS = { spread: true, laser: true, homing: true, wave: true, rapid: true };

const LIFETIME = 14;
const BLINK_AT = 11;
const WEAPON_TIME = 18;
const SHIELD_TIME = 8;
const MAGNET_TIME = 10;
const MAGNET_RANGE = 260;
const MAGNET_PULL = 560;
const MAX_DRIFT = 240;
const RADIUS = 15;
const MAX_BOMBS = 3;
const MAX_LEVEL = 3;
const QUARTER = TAU / 4;
/** Raggio entro cui l'evento `pickup` ritira la capsula corrispondente. */
const CONSUME_R2 = 64 * 64;

let weightTotal = 0;
for (let i = 0; i < POWERUP_KINDS.length; i++) weightTotal += WEIGHTS[POWERUP_KINDS[i]];

/** Punti del rombo, riusati a ogni disegno. */
const DIAMOND = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
const EDGE_OPTS = { width: 2.2, glow: 16, close: true, fill: null, fillAlpha: 0.18 };
const INNER_OPTS = { width: 1.2, glow: 8, close: true, fill: null, fillAlpha: 0 };
const TEXT_OPTS = {
  size: 15, color: '', glow: 11, align: 'center', baseline: 'middle', weight: 900, alpha: 1,
};

// Mondo corrente: serve agli handler del bus, che non ricevono il world nel payload.
let activeWorld = null;

// Stato del disegno in corso, condiviso con la funzione passata a wrapDraw.
let dctx = null;
let curr = null;
let currSolid = '';
let currBody = '';
let currEdge = '';
let currGlyph = '';
let currAlpha = 1;
let currPulse = 1;

/** Componente piu' corta di uno spostamento su un asse ciclico (senza allocazioni). */
function span(d, size) {
  const half = size * 0.5;
  let r = d % size;
  if (r > half) r -= size;
  else if (r < -half) r += size;
  return r;
}

function playerHasWing(world) {
  const p = world.player;
  return !!(p && p.wing);
}

/**
 * Arma in corso sul giocatore. player.js puo' tenerla come stringa + livello oppure
 * come oggetto {type, level}: si leggono entrambe le forme senza imporne una.
 */
function currentWeapon(player) {
  const w = player.weapon;
  if (w !== null && typeof w === 'object') {
    return { type: w.type, level: w.level > 0 ? w.level : 1 };
  }
  return { type: w, level: player.weaponLevel > 0 ? player.weaponLevel : 1 };
}

/** Sorteggio pesato; con la nave doppia gia' attiva il gregario diventa uno scudo. */
function rollKind(world) {
  let r = world.rng.next() * weightTotal;
  let kind = POWERUP_KINDS[POWERUP_KINDS.length - 1];
  for (let i = 0; i < POWERUP_KINDS.length; i++) {
    const k = POWERUP_KINDS[i];
    r -= WEIGHTS[k];
    if (r < 0) { kind = k; break; }
  }
  if (kind === 'wing' && playerHasWing(world)) return 'shield';
  return kind;
}

/** Lampeggio finale: la frequenza cresce avvicinandosi alla scadenza. */
function blinkAlpha(life) {
  const over = life - BLINK_AT;
  if (over <= 0) return 1;
  const k = 0.5 + 0.5 * Math.sin(over * (9 + over * 7));
  return 0.26 + 0.74 * k;
}

/** Toglie dal campo la capsula raccolta, se le collisioni non l'hanno gia' rimossa. */
function consume(world, kind, x, y) {
  const list = world.powerups;
  let best = null;
  let bestD = CONSUME_R2;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.dead || p.kind !== kind) continue;
    const dx = span(p.x - x, world.w);
    const dy = span(p.y - y, world.h);
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = p; }
  }
  if (best) best.dead = true;
}

bus.on('pickup', (payload) => {
  if (!payload || !activeWorld) return;
  consume(activeWorld, payload.kind, payload.x, payload.y);
});

/** Tipi di nemico piu' duri: vale la pena premiarne l'abbattimento con un rilascio piu' probabile. */
const RICH_ENEMIES = { bomber: true, shielded: true, captor: true };

const DROP_ENEMY = 0.14;
const DROP_RICH_ENEMY = 0.5;
const DROP_SPLIT = 0.06;

// Il rilascio sta qui e non in collisions.js cosi' da coprire anche le uccisioni da bomba.
bus.on('kill:enemy', (payload) => {
  if (!payload || !activeWorld) return;
  const type = payload.enemy ? payload.enemy.type : null;
  const chance = RICH_ENEMIES[type] === true ? DROP_RICH_ENEMY : DROP_ENEMY;
  maybeDropPowerup(activeWorld, payload.x, payload.y, chance);
});

bus.on('split:asteroid', (payload) => {
  if (!payload || !activeWorld) return;
  maybeDropPowerup(activeWorld, payload.x, payload.y, DROP_SPLIT);
});

/** Crea una capsula; con `kind` nullo il tipo viene sorteggiato coi pesi. */
export function spawnPowerup(world, x, y, kind = null) {
  activeWorld = world;
  const rng = world.rng;
  const chosen = WEIGHTS[kind] !== undefined ? kind : rollKind(world);
  const dir = rng.angle();
  const speed = rng.range(14, 34);
  const p = {
    x,
    y,
    vx: Math.cos(dir) * speed,
    vy: Math.sin(dir) * speed,
    kind: chosen,
    radius: RADIUS,
    life: 0,
    angle: rng.angle(),
    spin: rng.range(0.5, 0.95) * rng.sign(),
    phase: rng.range(0, TAU),
    dead: false,
  };
  wrapPosition(p, world.w, world.h);
  world.powerups.push(p);
  return p;
}

/** Rilascio probabilistico alla morte di un nemico o di una roccia. */
export function maybeDropPowerup(world, x, y, chance) {
  const c = clamp(chance, 0, 1);
  if (c <= 0 || !world.rng.chance(c)) return null;
  return spawnPowerup(world, x, y, null);
}

export function updatePowerups(world, dt) {
  activeWorld = world;
  const list = world.powerups;
  const player = world.player;
  const magnet = !!(player && player.magnet > 0);
  if (magnet) player.magnet = Math.max(0, player.magnet - dt);
  if (list.length === 0) return;

  const w = world.w;
  const h = world.h;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    p.life += dt;
    if (p.life >= LIFETIME) {
      p.dead = true;
      continue;
    }

    if (magnet) {
      const dx = span(player.x - p.x, w);
      const dy = span(player.y - p.y, h);
      const d2 = dx * dx + dy * dy;
      if (d2 > 1 && d2 < MAGNET_RANGE * MAGNET_RANGE) {
        const d = Math.sqrt(d2);
        const pull = (MAGNET_PULL * (0.35 + 0.65 * (1 - d / MAGNET_RANGE)) * dt) / d;
        p.vx += dx * pull;
        p.vy += dy * pull;
      }
    }

    const s2 = p.vx * p.vx + p.vy * p.vy;
    if (s2 > MAX_DRIFT * MAX_DRIFT) {
      const k = MAX_DRIFT / Math.sqrt(s2);
      p.vx *= k;
      p.vy *= k;
    }

    p.x += p.vx * dt;
    p.y += p.vy * dt;
    wrapPosition(p, w, h);
    p.angle += p.spin * dt;
    if (p.angle > TAU || p.angle < -TAU) p.angle %= TAU;
  }

  for (let i = list.length - 1; i >= 0; i--) {
    if (!list[i].dead) continue;
    const last = list.pop();
    if (i < list.length) list[i] = last;
  }
}

/** Costruisce i quattro vertici del rombo attorno al centro indicato. */
function setDiamond(cx, cy, ang, r) {
  for (let i = 0; i < 4; i++) {
    const a = ang + i * QUARTER;
    const pt = DIAMOND[i];
    pt.x = cx + Math.cos(a) * r;
    pt.y = cy + Math.sin(a) * r * 1.15;
  }
}

/** Disegna una sola replica della capsula: la richiama wrapDraw per ogni specchiatura. */
function drawPowerupAt(px, py) {
  const p = curr;
  const sp = Math.hypot(p.vx, p.vy);
  if (sp > 6) {
    const ux = p.vx / sp;
    const uy = p.vy / sp;
    for (let k = 1; k <= 3; k++) {
      neonDot(dctx, px - ux * k * 9, py - uy * k * 9, 7, currSolid, (0.3 * currAlpha) / k);
    }
  }

  neonDot(dctx, px, py, 24, currSolid, 0.5 * currPulse * currAlpha);

  setDiamond(px, py, p.angle, RADIUS * (0.94 + currPulse * 0.1));
  EDGE_OPTS.fill = currBody;
  neonPath(dctx, DIAMOND, currEdge, EDGE_OPTS);

  setDiamond(px, py, -p.angle * 0.6, RADIUS * 0.54);
  neonPath(dctx, DIAMOND, currBody, INNER_OPTS);

  TEXT_OPTS.color = currSolid;
  TEXT_OPTS.alpha = currAlpha;
  neonText(dctx, currGlyph, px, py + 1, TEXT_OPTS);
}

export function drawPowerups(ctx, world) {
  const list = world.powerups;
  if (list.length === 0) return;
  dctx = ctx;
  const t = world.t;

  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const token = TOKENS[p.kind] || 'powerup';
    const alpha = blinkAlpha(p.life);
    curr = p;
    currAlpha = alpha;
    currPulse = 0.78 + Math.sin(t * 4 + p.phase) * 0.22;
    currSolid = col(token, 1);
    currBody = col(token, alpha);
    currEdge = cycle(hueOf(token), t * 2.4 + p.phase, 70, alpha);
    currGlyph = GLYPHS[p.kind] || '?';
    wrapDraw(ctx, p.x, p.y, RADIUS + 26, drawPowerupAt);
  }

  curr = null;
  dctx = null;
}

/** Applica l'effetto di una raccolta: armi a tempo, scudo, gregario, magnete, bomba, vita. */
export function applyPowerup(world, kind) {
  if (!world) return;
  activeWorld = world;
  const player = world.player;

  if (WEAPON_KINDS[kind] === true) {
    if (!player) return;
    const cur = currentWeapon(player);
    const level = cur.type === kind ? Math.min(MAX_LEVEL, cur.level + 1) : 1;
    setWeapon(world, kind, level, WEAPON_TIME);
    return;
  }

  if (kind === 'shield') {
    if (player) addShield(world, SHIELD_TIME);
    return;
  }
  if (kind === 'wing') {
    if (player) attachWing(world);
    return;
  }
  if (kind === 'magnet') {
    if (player) player.magnet = MAGNET_TIME;
    return;
  }
  if (kind === 'bomb') {
    world.bombs = Math.min(MAX_BOMBS, world.bombs + 1);
    return;
  }
  if (kind === 'life') {
    world.lives += 1;
    bus.emit('extra:life', { lives: world.lives });
    bus.emit('lives:change', { lives: world.lives });
  }
}

export function clearPowerups(world) {
  activeWorld = world;
  world.powerups.length = 0;
}

/** Etichetta italiana breve per l'HUD. */
export function powerupLabel(kind) {
  return LABELS[kind] || '';
}
