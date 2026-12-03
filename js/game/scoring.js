// Punteggio, combo, statistiche e vite extra: unico modulo che tocca world.score e world.stats.
// Lavora per reazione agli eventi (kill:enemy, split:asteroid, boss:dead, wave:clear, pickup,
// rescue:player)
// e pubblica score:add / combo:up / combo:reset / extra:life / lives:change.
// Dipende da: ../core/math.js, ../core/events.js.

import { clamp } from '../core/math.js';
import { bus, emit } from '../core/events.js';

/** Secondi senza uccisioni dopo i quali la combo decade. */
const COMBO_DECAY = 2.6;
/** Moltiplicatore massimo raggiungibile dalla combo. */
const MAX_MULTIPLIER = 8;
/** Prima vita extra e passo successivo. */
const EXTRA_LIFE_FIRST = 25000;
const EXTRA_LIFE_STEP = 50000;
/** Punteggio base degli asteroidi, indicizzato per size (1 piccolo .. 3 grande). */
const ASTEROID_POINTS = [0, 100, 50, 20];
/** Punteggio base di un boss, moltiplicato per il suo tier. */
const BOSS_POINTS = 5000;
/** Bonus fisso per una capsula raccolta. */
const PICKUP_POINTS = 250;
/** Bonus per il recupero della nave catturata: il captor paga gia' il suo kill:enemy. */
const RESCUE_POINTS = 500;

/** Disiscrizioni dell'ultima initScoring: evita handler doppi fra una partita e l'altra. */
let unsubs = [];

/** Durante un'ondata bonus vale tutto il doppio. */
function stageFactor(world) {
  return world.flags.bonusStage ? 2 : 1;
}

/** Centro dell'arena: ripiego quando l'evento non porta coordinate. */
function fallbackX(world, x) {
  return typeof x === 'number' ? x : world.w * 0.5;
}

function fallbackY(world, y) {
  return typeof y === 'number' ? y : world.h * 0.5;
}

/** Vite extra: la prima a 25.000, poi una ogni 50.000. */
function checkExtraLife(world) {
  if (typeof world.nextExtraLife !== 'number') world.nextExtraLife = EXTRA_LIFE_FIRST;
  while (world.score >= world.nextExtraLife) {
    world.lives += 1;
    world.nextExtraLife += EXTRA_LIFE_STEP;
    emit('extra:life', { lives: world.lives });
    emit('lives:change', { lives: world.lives });
  }
}

/* ------------------------------------------------------------------ reazioni */

function onKillEnemy(world, payload) {
  if (!payload) return;
  world.stats.kills += 1;
  bumpCombo(world);
  const base = typeof payload.points === 'number' && payload.points > 0 ? payload.points : 50;
  const points = base * comboMultiplier(world) * stageFactor(world);
  addScore(world, points, payload.x, payload.y, null);
}

function onSplitAsteroid(world, payload) {
  if (!payload || !payload.asteroid) return;
  world.stats.asteroids += 1;
  bumpCombo(world);
  const size = clamp(Math.round(payload.asteroid.size || 1), 1, 3);
  const points = ASTEROID_POINTS[size] * comboMultiplier(world) * stageFactor(world);
  addScore(world, points, payload.x, payload.y, null);
}

function onBossDead(world, payload) {
  if (!payload) return;
  world.stats.kills += 1;
  bumpCombo(world);
  const tier = payload.boss && payload.boss.tier > 0 ? payload.boss.tier : 1;
  const points = BOSS_POINTS * tier * comboMultiplier(world) * stageFactor(world);
  addScore(world, points, payload.x, payload.y, 'BOSS');
}

function onWaveClear(world, payload) {
  if (!payload) return;
  if (world.stats.waves < payload.n) world.stats.waves = payload.n;
  const bonus = typeof payload.bonus === 'number' ? payload.bonus : 0;
  if (bonus <= 0) return;
  addScore(world, bonus, world.w * 0.5, world.h * 0.42, 'ONDATA ' + payload.n);
}

function onPickup(world, payload) {
  if (!payload) return;
  addScore(world, PICKUP_POINTS * stageFactor(world), payload.x, payload.y, null);
}

/** Nave riagganciata dopo la morte del captor: bonus con etichetta dedicata. */
function onRescuePlayer(world, payload) {
  if (!payload) return;
  const points = RESCUE_POINTS * comboMultiplier(world);
  addScore(world, points, payload.x, payload.y, 'SALVATAGGIO');
}

/* --------------------------------------------------------------------- API */

export function initScoring(world) {
  for (let i = 0; i < unsubs.length; i++) unsubs[i]();
  unsubs.length = 0;
  unsubs.push(bus.on('kill:enemy', (p) => onKillEnemy(world, p)));
  unsubs.push(bus.on('split:asteroid', (p) => onSplitAsteroid(world, p)));
  unsubs.push(bus.on('boss:dead', (p) => onBossDead(world, p)));
  unsubs.push(bus.on('wave:clear', (p) => onWaveClear(world, p)));
  unsubs.push(bus.on('pickup', (p) => onPickup(world, p)));
  unsubs.push(bus.on('rescue:player', (p) => onRescuePlayer(world, p)));
  world.multiplier = comboMultiplier(world);
  if (typeof world.nextExtraLife !== 'number') world.nextExtraLife = EXTRA_LIFE_FIRST;
}

export function updateScoring(world, dt) {
  if (world.combo > 0) {
    world.comboTimer -= dt;
    if (world.comboTimer <= 0) resetCombo(world);
  }
  if (!world.over) world.stats.timeAlive += dt;
  world.stats.accuracy = world.stats.shots > 0 ? world.stats.hits / world.stats.shots : 0;
  world.multiplier = comboMultiplier(world);
}

/** Somma i punti, pubblica il testo fluttuante e controlla le vite extra. */
export function addScore(world, points, x, y, label) {
  const gained = Math.round(points);
  if (!(gained > 0)) return world.score;
  world.score += gained;
  emit('score:add', {
    points: gained,
    x: fallbackX(world, x),
    y: fallbackY(world, y),
    label: label || undefined,
  });
  checkExtraLife(world);
  return world.score;
}

export function registerShot(world) {
  world.stats.shots += 1;
}

export function registerHit(world) {
  world.stats.hits += 1;
}

/** Una uccisione in piu': la combo sale di 1 e il timer di decadimento riparte. */
export function bumpCombo(world) {
  world.combo += 1;
  world.comboTimer = COMBO_DECAY;
  if (world.combo > world.comboBest) world.comboBest = world.combo;
  if (world.combo > world.stats.maxCombo) world.stats.maxCombo = world.combo;
  const multiplier = comboMultiplier(world);
  world.multiplier = multiplier;
  emit('combo:up', { combo: world.combo, multiplier });
}

export function resetCombo(world) {
  const had = world.combo;
  world.combo = 0;
  world.comboTimer = 0;
  world.multiplier = 1;
  if (had > 0) emit('combo:reset', { combo: had });
}

export function comboMultiplier(world) {
  return clamp(1 + Math.floor(world.combo / 5), 1, MAX_MULTIPLIER);
}

/** Fotografia finale per la schermata di fine partita. */
export function finalStats(world) {
  const s = world.stats;
  const accuracy = s.shots > 0 ? s.hits / s.shots : 0;
  s.accuracy = accuracy;
  return {
    score: world.score,
    wave: world.wave,
    waves: s.waves,
    kills: s.kills,
    asteroids: s.asteroids,
    shots: s.shots,
    hits: s.hits,
    accuracy,
    maxCombo: s.maxCombo,
    bestMultiplier: clamp(1 + Math.floor(s.maxCombo / 5), 1, MAX_MULTIPLIER),
    timeAlive: s.timeAlive,
    lives: world.lives,
    difficulty: world.difficulty ? world.difficulty.name : 'normale',
  };
}
