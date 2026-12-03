// Sciame nemico: sei tipi con silhouette vettoriali distinte e animazione propria, quattro
// stati (entry su spline Catmull-Rom, formation sullo slot, dive su Bezier con rientro
// dall'alto, free con wrap), spari dalla riga piu' bassa, raggio traente del captor e danni.
// Dipende da: ../core/{math,events,pool}.js, ../render/{palette,draw,particles}.js,
// ./bullets.js e ./formation.js.

import {
  TAU, VIEW_W, VIEW_H, clamp, lerp, damp, angleTo, shortestAngle, approachAngle,
  wrapPosition, sampleSpline, splineLength, bezier3, Ease,
} from '../core/math.js';
import { sweep } from '../core/pool.js';
import { emit } from '../core/events.js';
import { col, hueOf } from '../render/palette.js';
import {
  neonPath, neonPoly, neonArc, neonLine, neonDot, wrapDraw, withAdditive,
} from '../render/draw.js';
import { trailPuff } from '../render/particles.js';
import { fireEnemyBullet, bulletsNear } from './bullets.js';
import { assignSlot, freeSlot, slotPosition, makeEntryPath, pickDiver } from './formation.js';

const HALF_PI = Math.PI * 0.5;
/** Semiapertura dello scudo frontale dello shielded: 70 gradi per lato. */
const SHIELD_ARC = (70 * Math.PI) / 180;
const RING_SPIN = 1.15;
/** Raggio traente: durata, portata, semiapertura del cono e raggio d'innesco. */
const BEAM_TIME = 1.4;
const BEAM_LEN = 330;
const BEAM_HALF = 0.28;
const CAPTURE_RANGE = 180;
/** Distanza della preda sotto il captor: oltre la somma dei raggi, non si compenetrano. */
const CAPTIVE_OFFSET = 44;
/** Passo di campionamento della tangente sulla spline d'ingresso. */
const ENTRY_LOOK = 0.02;
const TRAIL_STEP = 0.045;
/**
 * Schivata leggera dei proiettili: periodo di campionamento (una sola `bulletsNear` per
 * nemico ogni 0.15 s), raggio d'allarme, passo laterale e ampiezza massima dello
 * scostamento, con la velocita' di rientro verso la traiettoria nominale.
 */
const DODGE_PERIOD = 0.15;
const DODGE_RADIUS = 90;
const DODGE_STEP = 26;
const DODGE_MAX = 46;
const DODGE_RECOVER = 2.2;

/**
 * Catalogo dei tipi. `fireRate` e' in colpi al secondo, `speed` in px/s, `diveWeight` pesa
 * la scelta del picchiatore, `aim` quanto il tiro si orienta verso il giocatore (0 = giu').
 */
export const ENEMY_TYPES = {
  grunt: {
    key: 'grunt', hp: 1, radius: 16, score: 100, color: 'enemy1',
    fireRate: 0.20, speed: 150, diveSpeed: 300, diveWeight: 1,
    bullet: 'bolt', bulletSpeed: 250, aim: 0.35, animRate: 1,
  },
  dart: {
    key: 'dart', hp: 1, radius: 14, score: 150, color: 'enemy2',
    fireRate: 0.30, speed: 205, diveSpeed: 430, diveWeight: 2.8,
    bullet: 'bolt', bulletSpeed: 320, aim: 0.9, animRate: 1.5,
  },
  weaver: {
    key: 'weaver', hp: 2, radius: 17, score: 200, color: 'enemy3',
    fireRate: 0.24, speed: 165, diveSpeed: 330, diveWeight: 1.3,
    bullet: 'bolt', bulletSpeed: 270, aim: 0.55, animRate: 1.1,
  },
  bomber: {
    key: 'bomber', hp: 3, radius: 20, score: 300, color: 'enemy4',
    fireRate: 0.16, speed: 130, diveSpeed: 265, diveWeight: 0.9,
    bullet: 'mine', bulletSpeed: 90, aim: 0, animRate: 0.8,
  },
  shielded: {
    key: 'shielded', hp: 4, radius: 19, score: 400, color: 'enemy5',
    fireRate: 0.18, speed: 140, diveSpeed: 290, diveWeight: 0.7,
    bullet: 'spread', bulletSpeed: 220, aim: 0.7, animRate: 0.9,
  },
  captor: {
    key: 'captor', hp: 3, radius: 21, score: 500, captureScore: 1000, color: 'enemy6',
    fireRate: 0.15, speed: 135, diveSpeed: 250, diveWeight: 0.5,
    bullet: 'bolt', bulletSpeed: 240, aim: 0.6, animRate: 1,
  },
};

/** Navette riusabili: a regime spawnEnemy non alloca. */
const freePool = [];
/** Tempo al prossimo tentativo di picchiata. */
let diveClock = 1.6;
/** Riga piu' bassa occupata per colonna: solo quella spara. */
let bottomRows = new Int16Array(32);

function createEnemy() {
  return {
    type: 'grunt',
    def: ENEMY_TYPES.grunt,
    x: 0, y: 0, vx: 0, vy: 0, angle: HALF_PI,
    hp: 1, maxHp: 1, radius: 16, alive: false,
    state: 'free', entryState: 'free',
    col: -1, row: -1, slotIndex: -1,
    path: null, pathLen: 1, pathT: 0, entrySpeed: 500, delay: 0,
    diveT: 0, diveDur: 1,
    p0: { x: 0, y: 0 }, p1: { x: 0, y: 0 }, p2: { x: 0, y: 0 }, p3: { x: 0, y: 0 },
    fireTimer: 1, lastDiveT: -99,
    anim: 0, phase: 0, flashTimer: 0,
    ringAngle: 0, ringFlash: 0,
    beamTimer: 0, beamUsed: false,
    // `captured` e' lo stato completo della presa, `captive` il flag letto da collisions.js.
    captured: null, captive: false,
    trailTimer: 0,
    // Scostamento laterale della schivata e tempo al prossimo campionamento dei proiettili.
    dodgeX: 0, dodgeTimer: 0,
  };
}

function resetEnemy(e) {
  e.vx = 0;
  e.vy = 0;
  e.angle = HALF_PI;
  e.alive = false;
  e.state = 'free';
  e.entryState = 'free';
  e.col = -1;
  e.row = -1;
  e.slotIndex = -1;
  e.path = null;
  e.pathLen = 1;
  e.pathT = 0;
  e.delay = 0;
  e.diveT = 0;
  e.diveDur = 1;
  e.fireTimer = 1;
  e.lastDiveT = -99;
  e.anim = 0;
  e.flashTimer = 0;
  e.ringFlash = 0;
  e.beamTimer = 0;
  e.beamUsed = false;
  e.captured = null;
  e.captive = false;
  e.trailTimer = 0;
  e.dodgeX = 0;
  e.dodgeTimer = 0;
}

function recycleEnemy(e) {
  resetEnemy(e);
  freePool.push(e);
}

function isDeadEnemy(e) {
  return !e.alive;
}

/** Il giocatore e' un bersaglio valido solo se esiste e non e' morto. */
function targetable(p) {
  return !!p && p.alive !== false && !p.dead;
}

function panOf(x) {
  return clamp((x / VIEW_W) * 2 - 1, -1, 1);
}

/**
 * Mette in campo una navetta. opts: {x, y, slot, path, delay}; `slot` e' {col,row} oppure
 * l'indice lineare nella griglia. Senza slot ne' percorso la navetta nasce in volo libero.
 */
export function spawnEnemy(world, type, opts = {}) {
  const def = ENEMY_TYPES[type] || ENEMY_TYPES.grunt;
  const e = freePool.length > 0 ? freePool.pop() : createEnemy();
  resetEnemy(e);
  e.type = def.key;
  e.def = def;
  e.hp = def.hp;
  e.maxHp = def.hp;
  e.radius = def.radius;
  e.alive = true;
  e.phase = world.rng.range(0, TAU);
  e.anim = world.rng.range(0, 10);
  e.ringAngle = world.rng.angle();
  e.fireTimer = world.rng.range(0.8, 3.4);

  const f = world.formation;
  let slotCol = -1;
  let slotRow = -1;
  const slot = opts.slot;
  if (slot !== undefined && slot !== null) {
    if (typeof slot === 'number') {
      slotCol = slot % f.cols;
      slotRow = Math.floor(slot / f.cols);
    } else {
      slotCol = slot.col | 0;
      slotRow = slot.row | 0;
    }
    assignSlot(world, e, slotCol, slotRow);
  }

  const path = opts.path || (e.slotIndex >= 0
    ? makeEntryPath(world, slotRow + world.wave, slotCol)
    : null);

  if (path && path.length >= 2) {
    e.path = path;
    e.pathLen = Math.max(1, splineLength(path, 48));
    e.pathT = 0;
    e.entrySpeed = (420 + def.speed) * world.difficulty.enemySpeed;
    e.state = 'entry';
    e.x = path[0].x;
    e.y = path[0].y;
    e.angle = angleTo(path[0].x, path[0].y, path[1].x, path[1].y);
  } else if (e.slotIndex >= 0) {
    const target = slotPosition(world, e.col, e.row);
    e.state = 'formation';
    e.x = opts.x ?? target.x;
    e.y = opts.y ?? target.y;
  } else {
    e.state = 'free';
    e.x = opts.x ?? world.rng.range(80, VIEW_W - 80);
    e.y = opts.y ?? -40;
    e.vx = world.rng.range(-0.7, 0.7) * def.speed;
    e.vy = world.rng.range(0.3, 1) * def.speed * 0.6;
    e.angle = angleTo(0, 0, e.vx, e.vy);
  }

  e.delay = opts.delay ?? (e.slotIndex >= 0 ? slotRow * 0.5 + slotCol * 0.1 : 0);
  if (e.delay > 0) {
    // In attesa del proprio turno la navetta resta nell'elenco (l'ondata la deve contare)
    // ma con hp a zero: le collisioni la ignorano e il disegno la salta.
    e.entryState = e.state;
    e.state = 'wait';
    e.hp = 0;
  }
  world.enemies.push(e);
  return e;
}

/** Nemici vivi, comprese le navette ancora in attesa del proprio ingresso. */
export function enemyCount(world) {
  const list = world.enemies;
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i].alive) n++;
  }
  return n;
}

/** Svuota il campo e riazzera lo scheduler delle picchiate. */
export function clearEnemies(world) {
  const list = world.enemies;
  for (let i = 0; i < list.length; i++) {
    freeSlot(world, list[i]);
    recycleEnemy(list[i]);
  }
  list.length = 0;
  diveClock = 1.6;
  world.flags.captured = false;
}

/** Libera la nave catturata: collisions.js emettera' 'rescue:player'. */
function releaseCapture(world, e) {
  e.captive = false;
  if (!e.captured) return;
  e.captured.active = false;
  e.captured.released = true;
  world.flags.captured = false;
}

/**
 * Applica il danno, gestisce lo scudo frontale dello shielded e la morte.
 * Aggiorna hp e stato e ritorna il danno effettivo: 0 se il colpo e' stato parato.
 * Emette 'hit:enemy' quando la navetta sopravvive e 'kill:enemy' quando muore: questa e'
 * l'unica porta d'ingresso al danno (collisioni e bomba passano di qui), percio' gli eventi
 * nascono qui e non in collisions.js. Il colpo parato dallo scudo non emette ne' l'uno ne'
 * l'altro: suona solo la parata.
 */
export function damageEnemy(world, enemy, amount, x, y) {
  if (!enemy || !enemy.alive) return 0;
  const dmg = amount === undefined ? 1 : amount;
  const ix = x === undefined ? enemy.x : x;
  const iy = y === undefined ? enemy.y : y;

  // Lo scudo para solo i colpi con una direzione: speronamenti, bombe e asteroidi
  // arrivano sul centro della navetta e passano sempre.
  const dx = ix - enemy.x;
  const dy = iy - enemy.y;
  if (enemy.type === 'shielded' && dmg > 0 && dx * dx + dy * dy > 1) {
    const impact = angleTo(enemy.x, enemy.y, ix, iy);
    if (Math.abs(shortestAngle(enemy.ringAngle, impact)) <= SHIELD_ARC) {
      enemy.ringFlash = 0.22;
      emit('sfx', { name: 'metalHit', opts: { pan: panOf(enemy.x), pitch: 1.1 } });
      return 0;
    }
  }

  enemy.hp -= dmg;
  enemy.flashTimer = 0.12;
  if (enemy.hp > 0) {
    emit('hit:enemy', { enemy, damage: dmg, x: ix, y: iy });
    return dmg;
  }

  enemy.hp = 0;
  enemy.alive = false;
  enemy.beamTimer = 0;
  // Lo stato di cattura va letto prima di rilasciarlo: un captor abbattuto mentre teneva
  // la nave paga il bonus di recupero alla Galaga invece del punteggio normale.
  const heldCaptive = !!(enemy.captured && enemy.captured.active);
  if (heldCaptive) releaseCapture(world, enemy);
  freeSlot(world, enemy);
  emit('shake', { trauma: enemy.def.radius > 18 ? 0.22 : 0.12 });
  const points = heldCaptive && enemy.def.captureScore ? enemy.def.captureScore : enemy.def.score;
  emit('kill:enemy', { enemy, x: enemy.x, y: enemy.y, points });
  return dmg;
}

/** Avvia la picchiata su una Bezier a 4 punti verso la posizione prevista del giocatore. */
export function startDive(world, enemy) {
  if (!enemy || !enemy.alive || enemy.state !== 'formation') return false;
  const p = world.player;
  const lead = 0.55;
  const px = clamp(p ? p.x + (p.vx || 0) * lead : VIEW_W * 0.5, 60, VIEW_W - 60);
  const py = clamp(p ? p.y + (p.vy || 0) * lead : VIEW_H * 0.76, 180, VIEW_H - 50);
  const side = px < enemy.x ? -1 : 1;

  enemy.p0.x = enemy.x;
  enemy.p0.y = enemy.y;
  enemy.p1.x = clamp(enemy.x - side * 170, 40, VIEW_W - 40);
  enemy.p1.y = enemy.y + 120;
  enemy.p2.x = clamp(px + side * 210, 40, VIEW_W - 40);
  enemy.p2.y = lerp(enemy.y, py, 0.72);
  enemy.p3.x = px;
  enemy.p3.y = py + 90;

  enemy.diveT = 0;
  enemy.diveDur = clamp(2.5 - world.wave * 0.04, 1.4, 2.5)
    * (300 / enemy.def.diveSpeed) / Math.max(0.5, world.difficulty.enemySpeed);
  enemy.state = 'dive';
  enemy.lastDiveT = world.t;
  enemy.beamUsed = false;
  enemy.trailTimer = 0;
  enemy.dodgeX = 0;
  enemy.dodgeTimer = 0;
  emit('sfx', { name: 'enemyDive', opts: { pan: panOf(enemy.x) } });
  return true;
}

/** Rientro verso lo slot: dopo una picchiata si ricompare dall'alto, dopo una cattura si risale. */
function startReturn(world, e, fromTop) {
  if (e.slotIndex < 0) {
    e.state = 'free';
    return;
  }
  if (fromTop) {
    e.x = clamp(e.x, 40, VIEW_W - 40);
    e.y = -40;
    e.angle = HALF_PI;
  }
  e.state = 'return';
  e.beamTimer = 0;
}

/** Accelerazione della picchiata: parte gia' in moto e arriva in fondo al massimo. */
function diveEase(t) {
  return t * (0.35 + 0.65 * t);
}

function updateEntry(world, e, dt) {
  e.pathT += (e.entrySpeed * dt) / e.pathLen;
  const t = Math.min(1, e.pathT);
  const p = sampleSpline(e.path, t);
  e.x = p.x;
  e.y = p.y;
  if (t < 1) {
    const q = sampleSpline(e.path, Math.min(1, t + ENTRY_LOOK));
    e.angle = angleTo(e.x, e.y, q.x, q.y);
  } else {
    const q = sampleSpline(e.path, 1 - ENTRY_LOOK);
    e.angle = angleTo(q.x, q.y, e.x, e.y);
    e.path = null;
    if (e.slotIndex >= 0) {
      e.state = 'formation';
    } else {
      e.state = 'free';
      e.vx = Math.cos(e.angle) * e.def.speed;
      e.vy = Math.sin(e.angle) * e.def.speed;
    }
  }
}

function updateSlotFollow(world, e, dt) {
  const target = slotPosition(world, e.col, e.row);
  let tx = target.x;
  let ty = target.y;
  if (e.type === 'weaver') {
    tx += Math.sin(world.t * 2.4 + e.phase) * 10;
    ty += Math.cos(world.t * 1.7 + e.phase) * 4;
  }
  const px = e.x;
  const py = e.y;
  e.x = damp(e.x, tx, 10, dt);
  e.y = damp(e.y, ty, 10, dt);
  e.vx = dt > 0 ? (e.x - px) / dt : 0;
  e.vy = dt > 0 ? (e.y - py) / dt : 0;
  const bank = HALF_PI + Math.sin(world.t * 1.3 + e.phase) * 0.06;
  e.angle = approachAngle(e.angle, bank, 5 * dt);
}

/**
 * Schivata leggera: se ci sono proiettili del giocatore entro DODGE_RADIUS la navetta
 * scivola di lato allontanandosi dalla colonna di tiro, poi rientra da sola sulla
 * traiettoria. Lo scostamento resta piccolo: la picchiata deve restare leggibile.
 */
function updateDodge(world, e, dt) {
  e.dodgeTimer -= dt;
  if (e.dodgeTimer <= 0) {
    e.dodgeTimer = DODGE_PERIOD;
    if (bulletsNear(world, e.x, e.y, DODGE_RADIUS) > 0) {
      const p = world.player;
      const away = targetable(p) && p.x > e.x ? -1 : 1;
      e.dodgeX = clamp(e.dodgeX + away * DODGE_STEP, -DODGE_MAX, DODGE_MAX);
    }
  }
  e.dodgeX = damp(e.dodgeX, 0, DODGE_RECOVER, dt);
}

function updateDive(world, e, dt) {
  if (e.type === 'captor') {
    updateCaptor(world, e, dt);
    // Il raggio congela la picchiata, e una cattura riuscita cambia subito stato.
    if (e.beamTimer > 0 || e.state !== 'dive') return;
  }

  updateDodge(world, e, dt);
  e.diveT += dt;
  const t = e.diveT / e.diveDur;
  const px = e.x;
  const py = e.y;
  if (t < 1) {
    const p = bezier3(e.p0, e.p1, e.p2, e.p3, diveEase(t));
    e.x = p.x + e.dodgeX;
    e.y = p.y;
    if (dt > 0) {
      e.vx = (e.x - px) / dt;
      e.vy = (e.y - py) / dt;
    }
  } else {
    e.x += e.vx * dt;
    e.y += e.vy * dt;
  }
  if (e.vx !== 0 || e.vy !== 0) e.angle = angleTo(0, 0, e.vx, e.vy);

  e.trailTimer -= dt;
  if (e.trailTimer <= 0) {
    e.trailTimer = TRAIL_STEP;
    trailPuff(e.x, e.y, e.angle + Math.PI, col(e.def.color), 0.8);
  }

  if (e.x < -60) e.x += VIEW_W;
  else if (e.x > VIEW_W + 60) e.x -= VIEW_W;
  if (e.y > VIEW_H + 70) startReturn(world, e, true);
}

function updateReturn(world, e, dt) {
  if (e.slotIndex < 0) {
    e.state = 'free';
    return;
  }
  const target = slotPosition(world, e.col, e.row);
  const dx = target.x - e.x;
  const dy = target.y - e.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  e.x = damp(e.x, target.x, 3.4, dt);
  e.y = damp(e.y, target.y, 3.4, dt);
  const want = dist > 26 ? angleTo(e.x, e.y, target.x, target.y) : HALF_PI;
  e.angle = approachAngle(e.angle, want, 6 * dt);
  if (dist < 10) {
    e.state = 'formation';
    e.beamUsed = false;
  }
}

function updateFree(world, e, dt) {
  if (e.type === 'weaver') {
    e.vx = Math.cos(world.t * 1.8 + e.phase) * e.def.speed * 0.9;
  } else if (e.type === 'dart') {
    const p = world.player;
    if (targetable(p)) {
      const want = angleTo(e.x, e.y, p.x, p.y);
      const cur = angleTo(0, 0, e.vx, e.vy);
      const next = approachAngle(cur, want, 1.2 * dt);
      const sp = Math.sqrt(e.vx * e.vx + e.vy * e.vy) || e.def.speed;
      e.vx = Math.cos(next) * sp;
      e.vy = Math.sin(next) * sp;
    }
  }
  e.x += e.vx * dt;
  e.y += e.vy * dt;
  wrapPosition(e, VIEW_W, VIEW_H);
  if (e.vx !== 0 || e.vy !== 0) e.angle = angleTo(0, 0, e.vx, e.vy);
}

/** Il giocatore e' dentro il cono del raggio traente? */
function playerInBeam(e, p) {
  const dy = p.y - e.y;
  if (dy < 0 || dy > BEAM_LEN) return false;
  const half = Math.tan(BEAM_HALF) * dy + 18;
  return Math.abs(p.x - e.x) <= half;
}

/** Innesco, mantenimento e esito del raggio traente: 1.4 s dentro il cono = cattura. */
function updateCaptor(world, e, dt) {
  const p = world.player;
  if (e.beamTimer > 0) {
    if (!targetable(p) || !playerInBeam(e, p)) {
      e.beamTimer = 0;
      return;
    }
    e.y += 14 * dt;
    e.angle = approachAngle(e.angle, HALF_PI, 8 * dt);
    e.beamTimer -= dt;
    if (e.beamTimer <= 0) {
      e.beamTimer = 0;
      e.captured = { active: true, released: false, offsetY: CAPTIVE_OFFSET };
      e.captive = true;
      world.flags.captured = true;
      emit('capture:player', { x: p.x, y: p.y, enemy: e });
      emit('shake', { trauma: 0.35 });
      startReturn(world, e, false);
    }
    return;
  }
  if (e.beamUsed || world.flags.captured || e.captured) return;
  // Niente catture su una nave appena ricomparsa e ancora invulnerabile.
  if (!targetable(p) || p.invuln > 0) return;
  if (e.y > p.y - 40) return;
  if (Math.abs(p.x - e.x) > CAPTURE_RANGE || p.y - e.y > BEAM_LEN) return;
  e.beamTimer = BEAM_TIME;
  e.beamUsed = true;
  emit('sfx', { name: 'captureBeam', opts: { pan: panOf(e.x) } });
}

/** Tiene la nave catturata agganciata sotto il captor. */
function holdCaptive(world, e) {
  const p = world.player;
  if (!p) return;
  p.x = e.x;
  p.y = e.y + e.captured.offsetY;
  p.vx = 0;
  p.vy = 0;
  p.angle = -HALF_PI;
}

function computeBottomRows(world, list) {
  const cols = Math.max(1, world.formation.cols | 0);
  if (bottomRows.length < cols) bottomRows = new Int16Array(cols + 8);
  for (let i = 0; i < cols; i++) bottomRows[i] = -1;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e.alive || e.state !== 'formation' || e.col < 0 || e.col >= cols) continue;
    if (e.row > bottomRows[e.col]) bottomRows[e.col] = e.row;
  }
}

/** In formazione spara solo la navetta piu' in basso della propria colonna. */
function mayFire(e) {
  if (e.state === 'entry' || e.state === 'return' || e.state === 'wait') return false;
  if (e.beamTimer > 0 || (e.captured && e.captured.active)) return false;
  if (e.state === 'formation') {
    return e.col >= 0 && e.col < bottomRows.length && bottomRows[e.col] === e.row;
  }
  return true;
}

function tryFire(world, e, dt) {
  if (world.over || !mayFire(e)) return;
  const p = world.player;
  if (!targetable(p)) return;
  e.fireTimer -= dt;
  if (e.fireTimer > 0) return;

  const def = e.def;
  const rate = def.fireRate * world.difficulty.enemyFire
    * (1 + world.wave * 0.05) * (e.state === 'dive' ? 2.2 : 1);
  e.fireTimer = (1 / Math.max(0.02, rate)) * world.rng.range(0.7, 1.4);

  const want = angleTo(e.x, e.y, p.x, p.y);
  const angle = HALF_PI + shortestAngle(HALF_PI, want) * def.aim
    + world.rng.range(-0.1, 0.1);
  fireEnemyBullet(world, {
    x: e.x + Math.cos(angle) * e.radius * 0.9,
    y: e.y + Math.sin(angle) * e.radius * 0.9,
    angle,
    speed: def.bulletSpeed,
    kind: def.bullet,
    damage: 1,
    hue: hueOf(def.color),
    owner: e,
  });
}

/** Cadenza delle picchiate: cresce con l'ondata e con la difficolta'. */
function diveInterval(world) {
  const base = 2.6 / (1 + world.wave * 0.16);
  return clamp(base, 0.5, 2.6) / Math.max(0.5, world.difficulty.enemySpeed);
}

function updateDiveScheduler(world, dt, divers, entering) {
  diveClock -= dt;
  if (diveClock > 0) return;
  diveClock = diveInterval(world);
  if (world.over || world.flags.formationLanded) return;
  if (entering > 0) return;
  const maxDivers = clamp(2 + Math.floor(world.wave / 2), 2, 6);
  if (divers >= maxDivers) return;
  const diver = pickDiver(world);
  if (diver) startDive(world, diver);
}

/** Fa scadere il ritardo d'ingresso: la navetta parte solo quando tocca a lei. */
function updateWait(e, dt) {
  e.delay -= dt;
  if (e.delay > 0) return;
  e.delay = 0;
  e.hp = e.maxHp;
  e.state = e.entryState;
}

export function updateEnemies(world, dt) {
  sweep(world.enemies, isDeadEnemy, recycleEnemy);

  const list = world.enemies;
  computeBottomRows(world, list);

  let divers = 0;
  let entering = 0;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e.alive) continue;
    e.anim += dt * e.def.animRate;
    if (e.flashTimer > 0) e.flashTimer -= dt;
    if (e.ringFlash > 0) e.ringFlash -= dt;
    if (e.type === 'shielded') e.ringAngle += dt * RING_SPIN;

    switch (e.state) {
      case 'wait':
        entering++;
        updateWait(e, dt);
        break;
      case 'entry':
        entering++;
        updateEntry(world, e, dt);
        break;
      case 'formation':
        updateSlotFollow(world, e, dt);
        break;
      case 'dive':
        divers++;
        updateDive(world, e, dt);
        break;
      case 'return':
        updateReturn(world, e, dt);
        break;
      default:
        updateFree(world, e, dt);
        break;
    }

    if (e.captured && e.captured.active) holdCaptive(world, e);
    tryFire(world, e, dt);
  }

  updateDiveScheduler(world, dt, divers, entering);
}

// --- Disegno ---------------------------------------------------------------
// Tutte le silhouette sono costruite in coordinate locali con il muso verso l'alto e
// disegnate dentro una trasformazione ruotata: nessun punto viene allocato per frame.

const polyBank = [];
const poly = [];
const pathOpts = { width: 2, glow: 12, close: false, fill: null, fillAlpha: 0.15 };
const shapeOpts = { width: 2, glow: 12, fill: null, fillAlpha: 0.12 };

function beginPoly() {
  poly.length = 0;
}

function pt(x, y) {
  const i = poly.length;
  let p = polyBank[i];
  if (p === undefined) {
    p = { x: 0, y: 0 };
    polyBank[i] = p;
  }
  p.x = x;
  p.y = y;
  poly.push(p);
}

function strokePoly(ctx, color, width, glow, close, fill, fillAlpha) {
  pathOpts.width = width;
  pathOpts.glow = glow;
  pathOpts.close = close;
  pathOpts.fill = fill || null;
  pathOpts.fillAlpha = fillAlpha === undefined ? 0.15 : fillAlpha;
  neonPath(ctx, poly, color, pathOpts);
}

function shape(width, glow, fill, fillAlpha) {
  shapeOpts.width = width;
  shapeOpts.glow = glow;
  shapeOpts.fill = fill || null;
  shapeOpts.fillAlpha = fillAlpha === undefined ? 0.12 : fillAlpha;
  return shapeOpts;
}

/** Farfalla a due ali che battono. */
function drawGrunt(ctx, e, r, c) {
  const open = 0.6 + 0.4 * (Math.sin(e.anim * 6) * 0.5 + 0.5);
  beginPoly();
  pt(0, -r * 0.95);
  pt(r * 0.3, -r * 0.1);
  pt(r * 0.2, r * 0.8);
  pt(-r * 0.2, r * 0.8);
  pt(-r * 0.3, -r * 0.1);
  strokePoly(ctx, c, 2, 12, true, c, 0.18);
  for (let s = -1; s <= 1; s += 2) {
    beginPoly();
    pt(s * r * 0.24, -r * 0.3);
    pt(s * r * 1.2 * open, -r * 0.95 * open);
    pt(s * r * 1.3 * open, r * 0.12);
    pt(s * r * 0.52 * open, r * 0.5);
    pt(s * r * 0.24, r * 0.32);
    strokePoly(ctx, c, 1.8, 10, true, c, 0.1);
    beginPoly();
    pt(s * r * 0.14, -r * 0.82);
    pt(s * r * 0.48, -r * 1.34);
    strokePoly(ctx, c, 1.4, 8, false, null, 0);
  }
}

/** Freccia affilata con postbruciatore pulsante. */
function drawDart(ctx, e, r, c) {
  beginPoly();
  pt(0, -r * 1.55);
  pt(r * 0.64, r * 0.35);
  pt(r * 0.22, r * 0.12);
  pt(0, r * 0.95);
  pt(-r * 0.22, r * 0.12);
  pt(-r * 0.64, r * 0.35);
  strokePoly(ctx, c, 2, 13, true, c, 0.16);
  beginPoly();
  pt(0, -r * 1.15);
  pt(0, r * 0.45);
  strokePoly(ctx, c, 1.3, 8, false, null, 0);
  const burn = 0.5 + 0.5 * Math.sin(e.anim * 11);
  beginPoly();
  pt(0, r * 0.7);
  pt(0, r * (0.7 + 0.75 * burn));
  strokePoly(ctx, col('thrust'), 2.2, 14, false, null, 0);
}

/** Esagono con antenne mobili e visiera. */
function drawWeaver(ctx, e, r, c) {
  const puls = 0.86 + 0.09 * Math.sin(e.anim * 3.4);
  neonPoly(ctx, 0, 0, r * puls, 6, e.anim * 0.35, c, shape(2, 13, c, 0.14));
  const bend = Math.sin(e.anim * 4) * 0.35;
  for (let s = -1; s <= 1; s += 2) {
    beginPoly();
    pt(s * r * 0.5, -r * 0.6);
    pt(s * r * (0.9 + bend * 0.3), -r * 1.15);
    pt(s * r * (1.25 - bend * 0.4), -r * 1.5);
    strokePoly(ctx, c, 1.5, 9, false, null, 0);
  }
  beginPoly();
  pt(-r * 0.42, r * 0.22);
  pt(r * 0.42, r * 0.22);
  strokePoly(ctx, c, 1.6, 9, false, null, 0);
}

/** Tozzo a V rovesciata con due alveoli di mine che lampeggiano. */
function drawBomber(ctx, e, r, c) {
  beginPoly();
  pt(-r * 1.15, r * 0.55);
  pt(0, -r * 0.8);
  pt(r * 1.15, r * 0.55);
  pt(r * 0.72, r * 0.68);
  pt(0, -r * 0.2);
  pt(-r * 0.72, r * 0.68);
  strokePoly(ctx, c, 2.2, 14, true, c, 0.16);
  const blink = 0.35 + 0.65 * (Math.sin(e.anim * 5) * 0.5 + 0.5);
  for (let s = -1; s <= 1; s += 2) {
    beginPoly();
    pt(s * r * 0.78, r * 0.18);
    pt(s * r * 0.98, r * 0.42);
    pt(s * r * 0.78, r * 0.66);
    pt(s * r * 0.58, r * 0.42);
    strokePoly(ctx, col('mine'), 1.4, 10 * blink, true, col('mine'), 0.3 * blink);
  }
}

/** Nucleo a cinque punte con l'anello che para i colpi frontali. */
function drawShielded(ctx, e, r, c) {
  neonPoly(ctx, 0, 0, r * (0.48 + 0.04 * Math.sin(e.anim * 4)), 5, -HALF_PI, c, shape(2, 13, c, 0.2));
  // L'anello e' orientato nel mondo: in coordinate locali va tolta la rotazione della navetta.
  const local = e.ringAngle - (e.angle + HALF_PI);
  const ringColor = e.ringFlash > 0 ? col('white') : col('shield');
  const w = e.ringFlash > 0 ? 3.4 : 2.2;
  neonArc(ctx, 0, 0, r * 1.08, local - SHIELD_ARC, local + SHIELD_ARC, ringColor, shape(w, 16));
  for (let s = -1; s <= 1; s += 2) {
    const a = local + s * SHIELD_ARC;
    neonDot(ctx, Math.cos(a) * r * 1.08, Math.sin(a) * r * 1.08, 4, ringColor, 0.8);
  }
}

/** Nave a chele che si aprono e si chiudono attorno all'emettitore del raggio. */
function drawCaptor(ctx, e, r, c) {
  beginPoly();
  pt(0, -r * 0.6);
  pt(r * 0.52, -r * 0.1);
  pt(r * 0.36, r * 0.7);
  pt(-r * 0.36, r * 0.7);
  pt(-r * 0.52, -r * 0.1);
  strokePoly(ctx, c, 2.2, 14, true, c, 0.18);
  const open = e.beamTimer > 0 ? 1.15 : 0.82 + 0.22 * Math.sin(e.anim * 2.6);
  for (let s = -1; s <= 1; s += 2) {
    beginPoly();
    pt(s * r * 0.42, -r * 0.05);
    pt(s * r * 1.02 * open, r * 0.3);
    pt(s * r * 1.28 * open, r * 0.95);
    pt(s * r * 0.82 * open, r * 1.12);
    strokePoly(ctx, c, 1.8, 11, false, null, 0);
  }
  const charge = e.beamTimer > 0 ? 1 : 0.35 + 0.25 * Math.sin(e.anim * 6);
  neonDot(ctx, 0, r * 0.65, 7, col('captor'), charge);
}

const SHAPES = {
  grunt: drawGrunt,
  dart: drawDart,
  weaver: drawWeaver,
  bomber: drawBomber,
  shielded: drawShielded,
  captor: drawCaptor,
};

/** Stato condiviso dai callback di disegno: evita di allocare closure per frame. */
let drawCtx = null;
let drawTarget = null;
let drawTime = 0;
let beamX = 0;
let beamY = 0;

/** Cono del raggio traente: triangolo additivo con bande che scorrono verso il basso. */
function paintBeam(ctx) {
  const e = drawTarget;
  const grow = Ease.outCubic(1 - e.beamTimer / BEAM_TIME);
  const len = BEAM_LEN * (0.35 + 0.65 * grow);
  const half = Math.tan(BEAM_HALF) * len;
  const color = col('captor');
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * (0.55 + 0.35 * Math.sin(drawTime * 14));
  beginPoly();
  pt(beamX, beamY);
  pt(beamX + half, beamY + len);
  pt(beamX - half, beamY + len);
  strokePoly(ctx, color, 2, 16, true, color, 0.16);
  for (let i = 0; i < 5; i++) {
    const u = ((drawTime * 0.8 + i * 0.2) % 1);
    const by = beamY + len * u;
    const bw = half * u;
    neonLine(ctx, beamX - bw, by, beamX + bw, by, color, 1.6 + 2 * (1 - u), 14);
  }
  neonDot(ctx, beamX, beamY, 12, color, 1);
  ctx.globalAlpha = prev;
}

function drawOne(px, py) {
  const ctx = drawCtx;
  const e = drawTarget;
  const r = e.def.radius;
  const body = e.flashTimer > 0 ? col('white') : col(e.def.color);

  if (e.beamTimer > 0) {
    beamX = px;
    beamY = py + r * 0.6;
    withAdditive(ctx, paintBeam);
  }
  if (e.captured && e.captured.active) {
    const cy = py + e.captured.offsetY;
    neonLine(ctx, px - r * 0.5, py + r * 0.6, px - r * 0.2, cy, col('captor'), 1.4, 10);
    neonLine(ctx, px + r * 0.5, py + r * 0.6, px + r * 0.2, cy, col('captor'), 1.4, 10);
  }

  neonDot(ctx, px, py, r * 0.75, body, 0.4 + 0.2 * Math.sin(e.anim * 3 + e.phase));
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(e.angle + HALF_PI);
  SHAPES[e.type](ctx, e, r, body);
  ctx.restore();
}

export function drawEnemies(ctx, world) {
  const list = world.enemies;
  drawCtx = ctx;
  drawTime = world.t;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e.alive || e.state === 'wait') continue;
    drawTarget = e;
    wrapDraw(ctx, e.x, e.y, e.def.radius + 16, drawOne);
  }
  drawTarget = null;
  drawCtx = null;
}
