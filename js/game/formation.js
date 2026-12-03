// Formazione alla Space Invaders: griglia di slot, marcia laterale che accelera quando i
// nemici calano, scalino verticale al tocco del bordo e respiro d'insieme. Genera anche i
// percorsi d'ingresso Catmull-Rom alla Galaga (loop laterali, figura a otto, discese a S)
// e sceglie il prossimo nemico che parte in picchiata.
// Dipende da: ../core/math.js, ../core/events.js, ./state.js (GROUND_Y).

import { TAU, VIEW_W, clamp } from '../core/math.js';
import { emit } from '../core/events.js';
import { GROUND_Y } from './state.js';

/** Distanza minima fra il bordo della formazione e il bordo dello schermo. */
const EDGE_MARGIN = 26;
/** Mezza larghezza di una navetta: allarga i bordi calcolati sugli slot occupati. */
const SLOT_PAD = 24;
/** Durata e ampiezza dello "scatto" verticale al cambio di direzione. */
const BUMP_TIME = 0.26;
const BUMP_AMP = 5;
/** Respiro d'insieme: oscillazione lenta e piccolissima, non deve confondere la griglia. */
const BREATH_RATE = 1.15;
const BREATH_AMP = 2.6;
/** Guadagno massimo di velocita' quando resta vivo un solo nemico. */
const PANIC_GAIN = 2.2;

/** Percorsi d'ingresso disponibili: `side` puo' essere uno di questi nomi o un indice. */
const ENTRY_SIDES = ['left', 'right', 'top', 'topLeft', 'topRight'];

/** Oggetti riusati dai getter: vanno letti subito, non conservati. */
const slotVec = { x: 0, y: 0 };
const boundsVec = { left: 0, right: 0, bottom: 0 };

/**
 * Prepara la griglia sul mondo dato. opts: {slotW, slotH, originY, speed, descend, dir, total}.
 * `total` e' il numero di nemici dell'ondata: se non arriva, viene calibrato da assignSlot.
 */
export function initFormation(world, cols, rows, opts = {}) {
  const f = world.formation;
  f.cols = Math.max(1, cols | 0);
  f.rows = Math.max(1, rows | 0);
  f.slotW = opts.slotW ?? 96;
  f.slotH = opts.slotH ?? 62;
  f.originY = opts.originY ?? 118;
  f.speed = opts.speed ?? 26;
  f.descend = opts.descend ?? 18;
  f.dir = opts.dir ?? 1;
  f.x = 0;
  f.y = 0;
  f.step = 0;
  f.alive = 0;
  f.total = Math.max(0, opts.total ?? 0);
  f.breath = 0;
  f.bump = 0;
  f.bumpOffset = 0;
  f.landed = false;
  f.startBottom = f.originY + (f.rows - 1) * f.slotH;
  const n = f.cols * f.rows;
  if (!Array.isArray(f.slots) || f.slots.length !== n) f.slots = new Array(n).fill(null);
  else f.slots.fill(null);
  world.flags.formationLanded = false;
  return f;
}

/** Centro dello slot, respiro e scatto inclusi. Ritorna un oggetto riusato. */
export function slotPosition(world, col, row) {
  const f = world.formation;
  const breath = Math.sin((f.breath || 0) + (col + row) * 0.55) * BREATH_AMP;
  slotVec.x = VIEW_W * 0.5 + f.x + (col - (f.cols - 1) * 0.5) * f.slotW;
  slotVec.y = f.originY + row * f.slotH + f.y + (f.bumpOffset || 0) + breath;
  return slotVec;
}

/** Occupa uno slot. Ritorna false se e' fuori griglia o gia' preso da un altro nemico. */
export function assignSlot(world, enemy, col, row) {
  const f = world.formation;
  if (!enemy || col < 0 || row < 0 || col >= f.cols || row >= f.rows) return false;
  const index = row * f.cols + col;
  const current = f.slots[index];
  if (current && current !== enemy) return false;
  if (enemy.slotIndex >= 0 && enemy.slotIndex !== index) freeSlot(world, enemy);
  if (current !== enemy) {
    f.slots[index] = enemy;
    f.alive++;
    if (f.alive > f.total) f.total = f.alive;
  }
  enemy.col = col;
  enemy.row = row;
  enemy.slotIndex = index;
  return true;
}

/** Libera lo slot del nemico (morte o passaggio a volo libero). */
export function freeSlot(world, enemy) {
  const f = world.formation;
  if (!enemy) return;
  const index = enemy.slotIndex;
  if (index >= 0 && index < f.slots.length && f.slots[index] === enemy) {
    f.slots[index] = null;
    if (f.alive > 0) f.alive--;
  }
  enemy.slotIndex = -1;
  enemy.col = -1;
  enemy.row = -1;
}

/** Estremi degli slot occupati (bordi laterali con margine, fondo secco). Oggetto riusato. */
export function formationBounds(world) {
  const f = world.formation;
  const slots = f.slots;
  let minCol = Infinity;
  let maxCol = -Infinity;
  let maxRow = -Infinity;
  if (slots) {
    for (let row = 0; row < f.rows; row++) {
      const base = row * f.cols;
      for (let col = 0; col < f.cols; col++) {
        if (!slots[base + col]) continue;
        if (col < minCol) minCol = col;
        if (col > maxCol) maxCol = col;
        if (row > maxRow) maxRow = row;
      }
    }
  }
  if (maxCol < 0) {
    minCol = 0;
    maxCol = f.cols - 1;
    maxRow = f.rows - 1;
  }
  const centre = VIEW_W * 0.5 + f.x;
  const half = (f.cols - 1) * 0.5;
  boundsVec.left = centre + (minCol - half) * f.slotW - SLOT_PAD;
  boundsVec.right = centre + (maxCol - half) * f.slotW + SLOT_PAD;
  boundsVec.bottom = f.originY + maxRow * f.slotH + f.y;
  return boundsVec;
}

/** Quanto la formazione e' scesa verso la linea di fondo: 0 partenza, 1 linea superata. */
export function formationProgress(world) {
  const f = world.formation;
  if (!f.slots || f.alive <= 0) return 0;
  const span = GROUND_Y - f.startBottom;
  if (!(span > 0)) return 1;
  return clamp((formationBounds(world).bottom - f.startBottom) / span, 0, 1);
}

/** Marcia laterale, inversione con scalino al bordo, respiro e controllo della linea di fondo. */
export function updateFormation(world, dt) {
  const f = world.formation;
  if (!f.slots || f.alive <= 0) return;

  f.breath += dt * BREATH_RATE;
  if (f.bump > 0) {
    f.bump = Math.max(0, f.bump - dt);
    f.bumpOffset = Math.sin((1 - f.bump / BUMP_TIME) * Math.PI) * BUMP_AMP;
  } else {
    f.bumpOffset = 0;
  }

  // Piu' nemici restano, piu' la marcia e' lenta: alla fine l'ultimo corre.
  const ratio = clamp(f.alive / Math.max(1, f.total), 0, 1);
  const speed = f.speed * (1 + (1 - ratio) * PANIC_GAIN) * world.difficulty.enemySpeed;
  f.x += f.dir * speed * dt;

  const b = formationBounds(world);
  let stepped = false;
  if (f.dir > 0 && b.right > VIEW_W - EDGE_MARGIN) {
    f.x -= b.right - (VIEW_W - EDGE_MARGIN);
    f.dir = -1;
    stepped = true;
  } else if (f.dir < 0 && b.left < EDGE_MARGIN) {
    f.x += EDGE_MARGIN - b.left;
    f.dir = 1;
    stepped = true;
  }

  if (stepped) {
    f.y += f.descend;
    f.step++;
    f.bump = BUMP_TIME;
    emit('sfx', { name: 'tick', opts: { pitch: 1 + Math.min(f.step, 24) * 0.03, gain: 0.7 } });
    emit('shake', { trauma: 0.05 });
  }

  if (!f.landed && formationBounds(world).bottom >= GROUND_Y) {
    f.landed = true;
    world.flags.formationLanded = true;
    emit('sfx', { name: 'bossWarn' });
    emit('shake', { trauma: 0.6 });
  }
}

function pushPoint(out, x, y) {
  out.push({ x, y });
}

/** Campiona un arco di cerchio: il primo punto e' gia' oltre a0, cosi' non duplica il precedente. */
function pushArc(out, cx, cy, r, a0, sweep, steps) {
  for (let i = 1; i <= steps; i++) {
    const a = a0 + sweep * (i / steps);
    out.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
}

/** Specchia orizzontalmente i punti gia' accumulati. */
function mirrorX(out) {
  for (let i = 0; i < out.length; i++) out[i].x = VIEW_W - out[i].x;
}

/** Ingresso dal basso a sinistra con un giro completo a mezza altezza. */
function buildLoopPath(out, jitter) {
  pushPoint(out, -90, 430 + jitter);
  pushPoint(out, 110, 470 + jitter);
  pushArc(out, 330, 330, 140, Math.PI * 0.5, -TAU, 10);
  pushPoint(out, 560, 392);
  pushPoint(out, 700, 250);
}

/** Ingresso dall'alto al centro con una lemniscata: la classica figura a otto. */
function buildFigureEight(out, jitter) {
  const cx = VIEW_W * 0.5;
  const cy = 200;
  const a = 250;
  pushPoint(out, cx + jitter, -100);
  for (let i = 1; i <= 14; i++) {
    const th = Math.PI * 0.5 + (i / 14) * TAU;
    const s = Math.sin(th);
    const den = 1 + s * s;
    pushPoint(out, cx + (a * Math.cos(th)) / den, cy + (a * s * Math.cos(th)) / den);
  }
}

/** Discesa a S dall'angolo in alto a sinistra fino in fondo, poi risalita. */
function buildSweepPath(out, jitter) {
  pushPoint(out, -70, -80);
  pushPoint(out, 150, 60 + jitter);
  pushPoint(out, 300, 250);
  pushPoint(out, 300, 430);
  pushPoint(out, 440, 530);
  pushPoint(out, 640, 520 + jitter);
  pushPoint(out, 800, 420);
  pushPoint(out, 840, 250);
}

/**
 * Punti di controllo Catmull-Rom per l'ingresso di una navetta.
 * `side` e' un nome fra left/right/top/topLeft/topRight oppure un indice numerico.
 * `index` e' la posizione della navetta nell'ondata: sfalsa il percorso di pochi pixel e
 * punta il raduno finale verso la colonna di destinazione.
 */
export function makeEntryPath(world, side, index) {
  const f = world.formation;
  const i = Number.isFinite(index) ? Math.floor(index) : 0;
  let name;
  if (typeof side === 'number') {
    const n = ENTRY_SIDES.length;
    name = ENTRY_SIDES[(((side | 0) % n) + n) % n];
  } else {
    name = ENTRY_SIDES.indexOf(side) >= 0 ? side : 'top';
  }

  const jitter = ((i % 5) - 2) * 7;
  const out = [];
  switch (name) {
    case 'left':
      buildLoopPath(out, jitter);
      break;
    case 'right':
      buildLoopPath(out, jitter);
      mirrorX(out);
      break;
    case 'topLeft':
      buildSweepPath(out, jitter);
      break;
    case 'topRight':
      buildSweepPath(out, jitter);
      mirrorX(out);
      break;
    default:
      buildFigureEight(out, jitter);
      break;
  }

  const lane = (i % f.cols) - (f.cols - 1) * 0.5;
  pushPoint(
    out,
    clamp(VIEW_W * 0.5 + f.x + lane * f.slotW * 0.55, 90, VIEW_W - 90),
    f.originY - 34,
  );
  return out;
}

/**
 * Peso di un nemico come candidato alla picchiata: tipo (il dart parte molto piu' spesso),
 * vicinanza orizzontale al giocatore, tempo passato dall'ultima picchiata e riga occupata.
 */
function diveWeight(world, enemy) {
  if (enemy.captured && enemy.captured.active) return 0;
  const def = enemy.def;
  const base = def && def.diveWeight > 0 ? def.diveWeight : 1;
  const p = world.player;
  const dx = p ? Math.abs(p.x - enemy.x) : 520;
  const near = 1 + 1.6 * (1 - clamp(dx / 520, 0, 1));
  const rest = clamp((world.t - enemy.lastDiveT) / 6, 0.12, 1.5);
  const front = 1 + enemy.row * 0.12;
  return base * near * rest * front;
}

/** Estrae il prossimo picchiatore fra i nemici fermi in formazione; null se non ce ne sono. */
export function pickDiver(world) {
  const list = world.enemies;
  let total = 0;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e.alive || e.state !== 'formation' || e.slotIndex < 0) continue;
    total += diveWeight(world, e);
  }
  if (!(total > 0)) return null;
  let roll = world.rng.next() * total;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e.alive || e.state !== 'formation' || e.slotIndex < 0) continue;
    roll -= diveWeight(world, e);
    if (roll <= 0) return e;
  }
  return null;
}
