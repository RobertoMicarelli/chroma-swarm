// Proiettili di CHROMA SWARM: due pool distinti (giocatore e nemici), movimento con wrap sul
// toro, scia circolare di 6 posizioni riusata e disegno neon diverso per ogni tipo.
// ATTENZIONE: initBullets() aggancia world.bullets / world.ebullets agli array `active` dei pool.
// Dipende da: ../core/pool.js, ../core/math.js, ../core/events.js, ../render/draw.js, ../render/palette.js.

import { makePool } from '../core/pool.js';
import { TAU, VIEW_W, VIEW_H, wrapValue, wrapPosition, approachAngle } from '../core/math.js';
import { emit } from '../core/events.js';
import {
  neonLine, neonPath, neonPoly, neonCircle, neonArc, neonDot, wrapDraw, withAdditive,
} from '../render/draw.js';
import { col, hsl, getPaletteName } from '../render/palette.js';

/** Posizioni memorizzate nella scia di ogni proiettile (array circolare, mai riallocato). */
const TRAIL_LEN = 6;
/** Intervallo fra due campioni di scia: indipendente dal frame-rate. */
const TRAIL_STEP = 0.022;
/** Nodi di collisione in cui viene spezzato un raggio nemico. */
const BEAM_NODES = 11;
/** Durata della crescita del raggio prima dei 0.4 s di permanenza. */
const BEAM_GROW = 0.14;
/** Schegge generate da una mina che esplode. */
const MINE_SHARDS = 8;

/**
 * Parametri di base dei proiettili del giocatore (tinte fredde: ciano/bianco/magenta chiaro).
 * Il laser nasce con danno 2: collisions.js lo lascia proseguire oltre il primo bersaglio
 * scalandogli il danno a ogni passaggio, quindi qui non va ne' consumato ne' indebolito.
 */
const PLAYER_SPECS = {
  plasma: { token: 'bulletP', speed: 620, damage: 1, radius: 5, life: 1.35, len: 14 },
  laser: { token: 'bulletLaser', speed: 1180, damage: 2, radius: 4, life: 0.8, len: 58 },
  homing: { token: 'bulletHoming', speed: 430, damage: 1, radius: 6, life: 2.6, len: 13 },
  wave: { token: 'bulletP', speed: 470, damage: 1, radius: 8, life: 1.7, len: 16 },
};

/** Parametri di base dei proiettili nemici (tinte calde: rosso/ambra, forme piene). */
const ENEMY_SPECS = {
  bolt: { token: 'bulletE', speed: 215, damage: 1, radius: 6, life: 6.5, len: 18 },
  spread: { token: 'bulletE', speed: 300, damage: 1, radius: 5, life: 5, len: 13 },
  mine: { token: 'mine', speed: 0, damage: 1, radius: 12, life: 7.25, len: 12 },
  beam: { token: 'bulletE', speed: 0, damage: 1, radius: 7, life: BEAM_GROW + 0.4, len: 300 },
};

let playerPool = null;
let enemyPool = null;

// Stato di appoggio del disegno: evita di allocare una closure per proiettile dentro wrapDraw.
let dctx = null;
let dworld = null;
let db = null;
let dca = 1;
let dsa = 0;
let dcolor = '#fff';
let hc = false;
let freeHue = true;

/** Opzioni riusate per le primitive di draw.js: mai un oggetto letterale nel ciclo di disegno. */
const SO = { width: 2, glow: 12, close: false, fill: null, fillAlpha: 0.2, dash: null };

/** Punti riusati per le forme (losanga, dardo, scheggia) e per la scia. */
const P4 = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
const P3 = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
const TRAIL_POINTS = [];
for (let i = 0; i <= TRAIL_LEN; i++) TRAIL_POINTS.push({ x: 0, y: 0 });
const TRAIL_BUF = [];

/** Componente piu' corta di uno spostamento su un asse ciclico: versione senza allocazioni. */
function span(d, size) {
  const half = size * 0.5;
  let r = d % size;
  if (r > half) r -= size;
  else if (r < -half) r += size;
  return r;
}

function makeBullet() {
  return {
    side: 0, kind: 'plasma', token: 'bulletP', hue: -1,
    x: 0, y: 0, vx: 0, vy: 0, angle: 0, speed: 0,
    radius: 0, damage: 0, pierce: 0, len: 0,
    life: 0, maxLife: 0, age: 0, dead: false, owner: null,
    baseX: 0, baseY: 0, amp: 0, freq: 0, phase: 0,
    turnRate: 0, seekTimer: 0, tx: 0, ty: 0, hasTarget: false,
    fuse: 0, beepTimer: 0,
    sx: 0, sy: 0, delay: 0,
    trail: new Float64Array(TRAIL_LEN * 2),
    trailHead: 0, trailCount: 0, trailTimer: 0,
  };
}

function resetBullet(b) {
  b.side = 0; b.kind = 'plasma'; b.token = 'bulletP'; b.hue = -1;
  b.x = 0; b.y = 0; b.vx = 0; b.vy = 0; b.angle = 0; b.speed = 0;
  b.radius = 0; b.damage = 0; b.pierce = 0; b.len = 0;
  b.life = 0; b.maxLife = 0; b.age = 0; b.dead = false; b.owner = null;
  b.baseX = 0; b.baseY = 0; b.amp = 0; b.freq = 0; b.phase = 0;
  b.turnRate = 0; b.seekTimer = 0; b.tx = 0; b.ty = 0; b.hasTarget = false;
  b.fuse = 0; b.beepTimer = 0;
  b.sx = 0; b.sy = 0; b.delay = 0;
  b.trailHead = 0; b.trailCount = 0; b.trailTimer = 0;
}

/**
 * Crea i due pool (una sola volta) e li svuota, poi aggancia world.bullets e world.ebullets
 * agli array `active`. Da richiamare dopo ogni createWorld()/resetWorld(): quelle funzioni
 * rimettono due array nuovi nel mondo, e solo qui i riferimenti tornano quelli dei pool.
 */
export function initBullets(world) {
  if (!playerPool) playerPool = makePool(makeBullet, resetBullet, 96);
  if (!enemyPool) enemyPool = makePool(makeBullet, resetBullet, 128);
  playerPool.releaseAll();
  enemyPool.releaseAll();
  world.bullets = playerPool.active;
  world.ebullets = enemyPool.active;
}

/** Numero di proiettili da generare: opts.spread vince sul valore di default del tipo. */
function spreadCount(opts, fallback) {
  const n = opts.spread > 1 ? Math.round(opts.spread) : fallback;
  if (!(n > 1)) return 1;
  return n > 9 ? 9 : n;
}

/** Campi comuni a tutti i proiettili appena presi dal pool. */
function initBase(b, side, kind, spec, opts, angle) {
  b.side = side;
  b.kind = kind;
  b.token = spec.token;
  b.hue = typeof opts.hue === 'number' ? ((opts.hue % 360) + 360) % 360 : -1;
  b.x = opts.x || 0;
  b.y = opts.y || 0;
  b.angle = angle;
  b.speed = opts.speed > 0 ? opts.speed : spec.speed;
  b.damage = opts.damage > 0 ? opts.damage : spec.damage;
  b.radius = spec.radius;
  b.len = spec.len;
  // Contatore dei bersagli gia' attraversati: lo incrementa collisions.js, parte sempre da zero.
  b.pierce = 0;
  b.life = spec.life;
  b.maxLife = spec.life;
  b.age = 0;
  b.dead = false;
  b.vx = Math.cos(angle) * b.speed;
  b.vy = Math.sin(angle) * b.speed;
  b.trailHead = 0;
  b.trailCount = 0;
  b.trailTimer = 0;
}

/**
 * Spara uno o piu' proiettili del giocatore. opts: {x, y, angle, speed, kind, damage, hue, spread}.
 * Con spread > 1 i proiettili escono a ventaglio in una sola chiamata. Ritorna il primo creato.
 */
export function firePlayerBullet(world, opts) {
  if (!playerPool || !opts) return null;
  const kind = PLAYER_SPECS[opts.kind] ? opts.kind : 'plasma';
  const spec = PLAYER_SPECS[kind];
  const count = spreadCount(opts, 1);
  const base = typeof opts.angle === 'number' ? opts.angle : -Math.PI * 0.5;
  const arc = count > 1 ? Math.min(1.15, 0.17 * (count - 1)) : 0;
  const stepA = count > 1 ? arc / (count - 1) : 0;
  let first = null;
  for (let i = 0; i < count; i++) {
    const b = playerPool.get();
    initBase(b, 0, kind, spec, opts, base - arc * 0.5 + stepA * i);
    if (kind === 'homing') {
      b.turnRate = 3.4;
      b.seekTimer = 0;
    } else if (kind === 'wave') {
      b.baseX = b.x;
      b.baseY = b.y;
      b.amp = 26;
      b.freq = 9.5;
      // Proiettili consecutivi partono in controfase: l'onda si intreccia invece di sovrapporsi.
      b.phase = i * Math.PI;
    }
    if (!first) first = b;
  }
  // L'evento `shoot` lo emette chi preme il grilletto (player.js, un evento per salva):
  // emetterlo anche qui sdoppierebbe suono e particelle a ogni proiettile del ventaglio.
  return first;
}

/**
 * Spara un proiettile nemico. opts: {x, y, angle, speed, kind, damage, hue, owner}.
 * 'spread' genera un ventaglio, 'beam' un segmento spezzato in nodi, 'mine' resta fermo.
 */
export function fireEnemyBullet(world, opts) {
  if (!enemyPool || !opts) return null;
  const kind = ENEMY_SPECS[opts.kind] ? opts.kind : 'bolt';
  const spec = ENEMY_SPECS[kind];
  const base = typeof opts.angle === 'number' ? opts.angle : Math.PI * 0.5;
  if (kind === 'beam') return spawnBeam(spec, opts, base);
  const count = spreadCount(opts, kind === 'spread' ? 3 : 1);
  const arc = count > 1 ? Math.min(1.5, 0.26 * (count - 1)) : 0;
  const stepA = count > 1 ? arc / (count - 1) : 0;
  let first = null;
  for (let i = 0; i < count; i++) {
    const b = enemyPool.get();
    initBase(b, 1, kind, spec, opts, base - arc * 0.5 + stepA * i);
    b.owner = opts.owner || null;
    if (kind === 'mine') {
      b.vx = 0;
      b.vy = 0;
      b.speed = 0;
      b.fuse = 7;
      b.beepTimer = 0;
    }
    if (!first) first = b;
  }
  return first;
}

/**
 * Il raggio e' un segmento spezzato in nodi: ognuno e' un proiettile con il proprio ritardo di
 * accensione, cosi' il raggio cresce dal nemico verso l'esterno e resta collidabile a cerchi.
 */
function spawnBeam(spec, opts, angle) {
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const step = spec.len / BEAM_NODES;
  const ox = opts.x || 0;
  const oy = opts.y || 0;
  let first = null;
  for (let i = 0; i < BEAM_NODES; i++) {
    const b = enemyPool.get();
    initBase(b, 1, 'beam', spec, opts, angle);
    b.owner = opts.owner || null;
    b.vx = 0;
    b.vy = 0;
    b.speed = 0;
    b.len = step;
    b.radius = 0;
    b.delay = (i * BEAM_GROW) / BEAM_NODES;
    b.sx = ca * step * 0.5;
    b.sy = sa * step * 0.5;
    // Centro del tratto, gia' riportato dentro il toro: x,y resta sulla bocca di fuoco
    // finche' il nodo non si accende, cosi' il raggio non colpisce prima di esistere.
    b.tx = wrapValue(ox + ca * (i + 0.5) * step, 0, VIEW_W);
    b.ty = wrapValue(oy + sa * (i + 0.5) * step, 0, VIEW_H);
    if (b.delay <= 0) litBeamNode(b);
    if (!first) first = b;
  }
  return first;
}

/** Il nodo del raggio si accende: salta al centro del proprio tratto e diventa collidabile. */
function litBeamNode(b) {
  b.delay = 0;
  b.x = b.tx;
  b.y = b.ty;
  b.radius = b.len * 0.5;
}

/** Aggiunge la posizione corrente alla scia circolare, a cadenza fissa. */
function pushTrail(b, dt) {
  b.trailTimer -= dt;
  if (b.trailTimer > 0) return;
  b.trailTimer = TRAIL_STEP;
  const h = (b.trailHead + 1) % TRAIL_LEN;
  b.trailHead = h;
  b.trail[h * 2] = b.x;
  b.trail[h * 2 + 1] = b.y;
  if (b.trailCount < TRAIL_LEN) b.trailCount++;
}

/** Bersaglio piu' vicino sul toro fra nemici e boss; memorizza la posizione, non il riferimento. */
function acquireTarget(world, b) {
  let best = 540 * 540;
  let fx = 0;
  let fy = 0;
  let found = false;
  const list = world.enemies;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const dx = span(e.x - b.x, world.w);
    const dy = span(e.y - b.y, world.h);
    const d = dx * dx + dy * dy;
    if (d < best) { best = d; fx = e.x; fy = e.y; found = true; }
  }
  const boss = world.boss;
  if (boss) {
    const dx = span(boss.x - b.x, world.w);
    const dy = span(boss.y - b.y, world.h);
    const d = dx * dx + dy * dy;
    if (d < best) { fx = boss.x; fy = boss.y; found = true; }
  }
  b.hasTarget = found;
  b.tx = fx;
  b.ty = fy;
}

/** Otto schegge radiali con un angolo di partenza casuale: e' il lascito della mina. */
function explodeMine(world, b) {
  const spec = ENEMY_SPECS.bolt;
  const base = world.rng.angle();
  for (let i = 0; i < MINE_SHARDS; i++) {
    const a = base + (i / MINE_SHARDS) * TAU;
    const s = enemyPool.get();
    s.side = 1;
    s.kind = 'bolt';
    s.token = spec.token;
    s.hue = b.hue;
    s.x = b.x;
    s.y = b.y;
    s.angle = a;
    s.speed = 260;
    s.vx = Math.cos(a) * 260;
    s.vy = Math.sin(a) * 260;
    s.damage = 1;
    s.radius = spec.radius - 1;
    s.len = spec.len * 0.8;
    s.pierce = 0;
    s.life = 3.4;
    s.maxLife = 3.4;
    s.age = 0;
    s.dead = false;
    s.owner = b.owner;
    s.trailHead = 0;
    s.trailCount = 0;
    s.trailTimer = 0;
  }
}

/** Rimette il proiettile nel pool; la mina, morendo durante il gioco, lascia le schegge. */
function killBullet(world, pool, b) {
  if (b.kind === 'mine') explodeMine(world, b);
  pool.release(b);
}

function updateSide(world, dt, pool) {
  const list = pool.active;
  for (let i = list.length - 1; i >= 0; i--) {
    const b = list[i];
    b.age += dt;
    b.life -= dt;

    switch (b.kind) {
      case 'homing': {
        b.seekTimer -= dt;
        if (b.seekTimer <= 0) {
          b.seekTimer = 0.18;
          acquireTarget(world, b);
        }
        if (b.hasTarget) {
          const dx = span(b.tx - b.x, world.w);
          const dy = span(b.ty - b.y, world.h);
          b.angle = approachAngle(b.angle, Math.atan2(dy, dx), b.turnRate * dt);
        }
        if (b.speed < 760) b.speed = Math.min(760, b.speed + 320 * dt);
        b.vx = Math.cos(b.angle) * b.speed;
        b.vy = Math.sin(b.angle) * b.speed;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        wrapPosition(b, world.w, world.h);
        pushTrail(b, dt);
        break;
      }
      case 'wave': {
        b.baseX = wrapValue(b.baseX + b.vx * dt, 0, world.w);
        b.baseY = wrapValue(b.baseY + b.vy * dt, 0, world.h);
        b.phase += b.freq * dt;
        const off = Math.sin(b.phase) * b.amp;
        b.x = wrapValue(b.baseX - Math.sin(b.angle) * off, 0, world.w);
        b.y = wrapValue(b.baseY + Math.cos(b.angle) * off, 0, world.h);
        pushTrail(b, dt);
        break;
      }
      case 'mine': {
        b.fuse -= dt;
        if (b.fuse < 2.2) {
          b.beepTimer -= dt;
          if (b.beepTimer <= 0) {
            b.beepTimer = 0.12 + Math.max(0, b.fuse) * 0.14;
            emit('sfx', { name: 'mineBeep' });
          }
        }
        if (b.fuse <= 0 && !b.dead) {
          // Detonazione a tempo: nessuno l'ha colpita, il botto lo annuncia questo modulo.
          // Se invece la mina e' stata centrata, collisions.js ha gia' emesso suono e scossa.
          emit('sfx', { name: 'explodeSmall' });
          emit('shake', { trauma: 0.16 });
          b.dead = true;
        }
        break;
      }
      case 'beam': {
        if (b.delay > 0) {
          b.delay -= dt;
          if (b.delay <= 0) litBeamNode(b);
        }
        break;
      }
      default: {
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        wrapPosition(b, world.w, world.h);
        pushTrail(b, dt);
        break;
      }
    }

    if (b.dead || b.life <= 0 || b.damage <= 0) killBullet(world, pool, b);
  }
}

/** Avanza entrambi i pool: morte per vita esaurita, per danno esaurito o segnalata da collisions. */
export function updateBullets(world, dt) {
  if (!playerPool) return;
  updateSide(world, dt, playerPool);
  updateSide(world, dt, enemyPool);
}

/**
 * Qualunque tinta chiesta per un colpo nemico viene ripiegata nella banda calda (345 -> 60 gradi):
 * il rosso/ambra dei nemici non puo' mai scivolare nel freddo dei colpi del giocatore.
 */
function warmHue(h) {
  return 345 + (h / 360) * 75;
}

/** Colore risolto a ogni disegno: una tinta libera e' ammessa solo nella palette neon. */
function bulletColor(b) {
  if (b.hue >= 0 && freeHue) {
    return b.side === 1 ? hsl(warmHue(b.hue), 100, 60) : hsl(b.hue, 100, 72);
  }
  return col(b.token);
}

/** Estensione visiva massima: serve a wrapDraw per decidere quante repliche disegnare. */
function drawRadius(b) {
  switch (b.kind) {
    case 'laser': return b.len * 0.7 + 10;
    case 'wave': return 28;
    case 'homing': return 24;
    case 'mine': return b.radius * 2 + 8;
    case 'beam': return b.len * 0.6 + 8;
    default: return b.len + 10;
  }
}

/**
 * Ricostruisce la scia in coordinate relative alla replica disegnata: ogni punto passa per la
 * distanza toroidale, cosi' il tratto non attraversa lo schermo quando il proiettile fa wrap.
 */
function buildTrail(b, px, py, wobble) {
  const n = b.trailCount;
  TRAIL_BUF.length = 0;
  const nx = -Math.sin(b.angle);
  const ny = Math.cos(b.angle);
  for (let k = 0; k < n; k++) {
    const idx = (b.trailHead - (n - 1) + k + TRAIL_LEN * 2) % TRAIL_LEN;
    const p = TRAIL_POINTS[k];
    let x = px + span(b.trail[idx * 2] - b.x, dworld.w);
    let y = py + span(b.trail[idx * 2 + 1] - b.y, dworld.h);
    if (wobble !== 0) {
      const s = Math.sin(k * 1.9 + b.age * 16) * wobble;
      x += nx * s;
      y += ny * s;
    }
    p.x = x;
    p.y = y;
    TRAIL_BUF.push(p);
  }
  const head = TRAIL_POINTS[n];
  head.x = px;
  head.y = py;
  TRAIL_BUF.push(head);
  return TRAIL_BUF;
}

function drawTrail(ctx, px, py, alpha, width, wobble) {
  const b = db;
  if (b.trailCount < 2) return;
  const pts = buildTrail(b, px, py, wobble);
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * alpha;
  SO.width = width;
  SO.glow = 9;
  SO.close = false;
  SO.fill = null;
  SO.fillAlpha = 0;
  neonPath(ctx, pts, dcolor, SO);
  ctx.globalAlpha = prev;
}

// --- Forme del giocatore: tratto sottile, punta luminosa, nessun riempimento. ---

function drawPlasmaAt(px, py) {
  const ctx = dctx;
  const b = db;
  drawTrail(ctx, px, py, 0.34, 2, 0);
  const hx = dca * b.len * 0.5;
  const hy = dsa * b.len * 0.5;
  neonLine(ctx, px - hx, py - hy, px + hx, py + hy, dcolor, hc ? 4.4 : 3.6, 15);
  neonDot(ctx, px + hx * 0.7, py + hy * 0.7, b.radius * 2.2, dcolor, 0.95);
}

function drawLaserAt(px, py) {
  const ctx = dctx;
  const b = db;
  const tailX = px - dca * b.len;
  const tailY = py - dsa * b.len;
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * 0.5;
  neonLine(ctx, tailX, tailY, px, py, dcolor, hc ? 3.2 : 2.4, 16);
  ctx.globalAlpha = prev;
  neonLine(ctx, px - dca * b.len * 0.45, py - dsa * b.len * 0.45, px + dca * 6, py + dsa * 6,
    dcolor, hc ? 2.6 : 1.8, 18);
  neonDot(ctx, px + dca * 5, py + dsa * 5, b.radius * 2.4, dcolor, 1);
}

function drawHomingAt(px, py) {
  const ctx = dctx;
  const b = db;
  drawTrail(ctx, px, py, 0.4, 2, 4.5);
  const nx = -dsa;
  const ny = dca;
  const l = b.len;
  P4[0].x = px + dca * l * 0.62; P4[0].y = py + dsa * l * 0.62;
  P4[1].x = px - dca * l * 0.3 + nx * l * 0.34; P4[1].y = py - dsa * l * 0.3 + ny * l * 0.34;
  P4[2].x = px - dca * l * 0.5; P4[2].y = py - dsa * l * 0.5;
  P4[3].x = px - dca * l * 0.3 - nx * l * 0.34; P4[3].y = py - dsa * l * 0.3 - ny * l * 0.34;
  SO.width = hc ? 3 : 2.2;
  SO.glow = 14;
  SO.close = true;
  SO.fill = null;
  SO.fillAlpha = 0;
  neonPath(ctx, P4, dcolor, SO);
  // Fiammella: lunghezza pulsante dietro la coda.
  const flame = l * (0.55 + 0.35 * Math.sin(b.age * 38));
  neonLine(ctx, px - dca * l * 0.5, py - dsa * l * 0.5,
    px - dca * (l * 0.5 + flame), py - dsa * (l * 0.5 + flame), dcolor, 2, 12);
  neonDot(ctx, px - dca * l * 0.6, py - dsa * l * 0.6, 7, dcolor, 0.8);
}

function drawWaveAt(px, py) {
  const ctx = dctx;
  const b = db;
  drawTrail(ctx, px, py, 0.3, 2, 0);
  const cx = px - dca * 7;
  const cy = py - dsa * 7;
  SO.width = hc ? 3.2 : 2.6;
  SO.glow = 15;
  SO.dash = null;
  neonArc(ctx, cx, cy, 16, b.angle - 1.15, b.angle + 1.15, dcolor, SO);
  SO.width = hc ? 2.4 : 1.8;
  SO.glow = 10;
  neonArc(ctx, cx, cy, 9, b.angle - 0.78, b.angle + 0.78, dcolor, SO);
  neonDot(ctx, px, py, 10, dcolor, 0.7);
}

// --- Forme nemiche: sempre chiuse e riempite, piu' spesse, cosi' restano riconoscibili
// anche quando la palette per daltonismo avvicina le tinte. ---

function drawBoltAt(px, py) {
  const ctx = dctx;
  const b = db;
  drawTrail(ctx, px, py, 0.26, 2, 0);
  const nx = -dsa;
  const ny = dca;
  const l = b.len;
  const w = b.radius * 0.9;
  P4[0].x = px + dca * l * 0.5; P4[0].y = py + dsa * l * 0.5;
  P4[1].x = px + nx * w; P4[1].y = py + ny * w;
  P4[2].x = px - dca * l * 0.5; P4[2].y = py - dsa * l * 0.5;
  P4[3].x = px - nx * w; P4[3].y = py - ny * w;
  SO.width = hc ? 3.4 : 2.4;
  SO.glow = 13;
  SO.close = true;
  SO.fill = dcolor;
  SO.fillAlpha = hc ? 0.45 : 0.22;
  neonPath(ctx, P4, dcolor, SO);
  neonDot(ctx, px, py, b.radius * 1.8, dcolor, 0.6);
}

function drawSpreadAt(px, py) {
  const ctx = dctx;
  const b = db;
  drawTrail(ctx, px, py, 0.24, 2, 0);
  const nx = -dsa;
  const ny = dca;
  const l = b.len;
  P3[0].x = px + dca * l * 0.55; P3[0].y = py + dsa * l * 0.55;
  P3[1].x = px - dca * l * 0.4 + nx * l * 0.45; P3[1].y = py - dsa * l * 0.4 + ny * l * 0.45;
  P3[2].x = px - dca * l * 0.4 - nx * l * 0.45; P3[2].y = py - dsa * l * 0.4 - ny * l * 0.45;
  SO.width = hc ? 3.2 : 2.2;
  SO.glow = 12;
  SO.close = true;
  SO.fill = dcolor;
  SO.fillAlpha = hc ? 0.42 : 0.2;
  neonPath(ctx, P3, dcolor, SO);
}

function drawMineAt(px, py) {
  const ctx = dctx;
  const b = db;
  const hot = b.fuse < 2.2;
  const pulse = 0.5 + 0.5 * Math.sin(b.age * (hot ? 17 : 5.5));
  const r = b.radius * (0.8 + pulse * 0.18);
  SO.width = hc ? 3.2 : 2.4;
  SO.glow = 14;
  SO.fill = dcolor;
  SO.fillAlpha = (hc ? 0.4 : 0.18) * (0.55 + pulse * 0.45);
  // Esagramma controrotante: silhouette inconfondibile anche in alto contrasto.
  neonPoly(ctx, px, py, r, 3, b.age * 1.5, dcolor, SO);
  neonPoly(ctx, px, py, r, 3, -b.age * 1.5 + Math.PI, dcolor, SO);
  SO.width = hc ? 2.4 : 1.6;
  SO.glow = 9;
  SO.fill = null;
  SO.fillAlpha = 0;
  SO.dash = 6;
  neonCircle(ctx, px, py, b.radius + 5 + pulse * 4, dcolor, SO);
  SO.dash = null;
  neonDot(ctx, px, py, b.radius * 1.6, dcolor, 0.45 + pulse * 0.55);
}

function drawBeamAt(px, py) {
  const ctx = dctx;
  const b = db;
  const flick = 0.68 + 0.32 * Math.sin(b.age * 42);
  neonLine(ctx, px - b.sx, py - b.sy, px + b.sx, py + b.sy, dcolor,
    (hc ? 7 : 5.2) * flick, 18);
}

function drawOne(ctx, b) {
  if (b.kind === 'beam' && b.delay > 0) return;
  db = b;
  dca = Math.cos(b.angle);
  dsa = Math.sin(b.angle);
  dcolor = bulletColor(b);
  const fade = b.life < 0.22 ? Math.max(0, b.life) / 0.22 : 1;
  ctx.globalAlpha = fade;
  const r = drawRadius(b);
  switch (b.kind) {
    case 'plasma': wrapDraw(ctx, b.x, b.y, r, drawPlasmaAt); break;
    case 'laser': wrapDraw(ctx, b.x, b.y, r, drawLaserAt); break;
    case 'homing': wrapDraw(ctx, b.x, b.y, r, drawHomingAt); break;
    case 'wave': wrapDraw(ctx, b.x, b.y, r, drawWaveAt); break;
    case 'bolt': wrapDraw(ctx, b.x, b.y, r, drawBoltAt); break;
    case 'spread': wrapDraw(ctx, b.x, b.y, r, drawSpreadAt); break;
    case 'mine': wrapDraw(ctx, b.x, b.y, r, drawMineAt); break;
    case 'beam': wrapDraw(ctx, b.x, b.y, r, drawBeamAt); break;
    default: break;
  }
  ctx.globalAlpha = 1;
}

/** Passata unica in composizione additiva: prima i colpi del giocatore, poi quelli nemici. */
function drawPass(ctx) {
  const ours = playerPool.active;
  for (let i = 0; i < ours.length; i++) drawOne(ctx, ours[i]);
  const theirs = enemyPool.active;
  for (let i = 0; i < theirs.length; i++) drawOne(ctx, theirs[i]);
}

export function drawBullets(ctx, world) {
  if (!playerPool) return;
  dctx = ctx;
  dworld = world;
  const pal = getPaletteName();
  hc = pal === 'highContrast';
  freeHue = pal === 'neon';
  withAdditive(ctx, drawPass);
  dctx = null;
  dworld = null;
  db = null;
}

/** Svuota entrambi i pool senza riallocare gli array e senza far esplodere le mine. */
export function clearBullets(world) {
  if (!playerPool) return;
  playerPool.releaseAll();
  enemyPool.releaseAll();
  world.bullets = playerPool.active;
  world.ebullets = enemyPool.active;
}

/**
 * Quanti colpi del giocatore si trovano entro r dal punto (distanza toroidale).
 * Serve all'IA dei nemici per decidere la schivata: ritorna un numero, 0 se la zona e' libera.
 */
export function bulletsNear(world, x, y, r) {
  if (!playerPool) return 0;
  const list = playerPool.active;
  const rr = r * r;
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    const dx = span(b.x - x, world.w);
    const dy = span(b.y - y, world.h);
    if (dx * dx + dy * dy <= rr) n++;
  }
  return n;
}
