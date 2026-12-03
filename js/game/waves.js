// Regia delle ondate: descrizione pura di ogni ondata, costruzione della formazione con
// ingressi scaglionati, macchina a stati intro -> running -> clearing e curva di difficolta'.
// Dipende da: ../core/math.js, ../core/events.js, ./formation.js, ./enemies.js,
// ./asteroids.js, ./bullets.js, ./boss.js.

import { clamp } from '../core/math.js';
import { emit } from '../core/events.js';
import { initFormation, makeEntryPath } from './formation.js';
import { spawnEnemy, clearEnemies, enemyCount } from './enemies.js';
import { spawnAsteroidField, clearAsteroids } from './asteroids.js';
import { clearBullets } from './bullets.js';
import { spawnBoss, clearBoss } from './boss.js';

/** Durata del banner di apertura. */
const INTRO_TIME = 2.2;
/** Pausa fra un'ondata e la successiva. */
const GAP_TIME = 2.0;
/** Durata di un'ondata bonus. */
const BONUS_TIME = 22;
/** Tempo minimo in gioco prima di poter dichiarare l'ondata pulita (gli ingressi sono scaglionati). */
const MIN_RUN = 1.2;
/** Distanza fra un ingresso e il successivo. */
const ENTRY_GAP = 0.11;
/** Oltre questa ondata la difficolta' si appiattisce. */
const RAMP_END = 20;
/** Slot massimi della formazione (9 colonne x 5 file). */
const MAX_FORMATION = 45;
const MAX_COLS = 9;
/** Velocita' di marcia di riferimento della formazione. */
const BASE_MARCH = 26;

/** Nomi italiani delle ondate, uno stock per tipo, ruotati in ordine di apparizione. */
const NAMES = {
  swarm: [
    'SCIAME AZZURRO', 'LAME GEMELLE', 'IL RICHIAMO', 'ASSEDIO CREMISI',
    'MAREA DI VETRO', 'ALI DI COBALTO', 'CORO DI SPETTRI', 'FALANGE VIOLA',
  ],
  storm: [
    'TEMPESTA DI ROCCIA', 'PIOGGIA DI FERRO', 'CINTURA SPEZZATA',
    'VALANGA SILENTE', 'GRANDINE FOSFORICA',
  ],
  boss: [
    'IL MONOLITE', 'REGINA DI NEON', 'CUORE DI PLASMA',
    'TITANO SPECULARE', 'ARCHITETTO CIECO',
  ],
  bonus: ['DANZA DORATA', 'CAROSELLO DI STELLE', 'VOLO LIBERO'],
};

/** Tier del boss ancora da far entrare: scatta alla fine dell'intro. */
let pendingBoss = 0;
/** Valori di partenza della difficolta' scelta, da cui la curva riparte ogni ondata. */
let baseFire = 1;
let baseSpeed = 1;

/* -------------------------------------------------------- descrizione ondate */

/** Tipo dell'ondata n: boss ogni 5, bonus ogni 10, storm ogni 4, altrimenti swarm. */
function kindOf(n) {
  if (n % 5 === 0) return 'boss';
  if (n % 10 === 3) return 'bonus';
  if (n % 4 === 0) return 'storm';
  return 'swarm';
}

/** Quante ondate dello stesso tipo precedono la n-esima: ruota i nomi senza ripetizioni vicine. */
function kindIndex(n, kind) {
  let count = 0;
  for (let i = 1; i < n; i++) if (kindOf(i) === kind) count++;
  return count;
}

function nameFor(n, kind) {
  const pool = NAMES[kind];
  return pool[kindIndex(n, kind) % pool.length];
}

function pushUnit(list, type, count) {
  if (count > 0) list.push({ type, count });
}

/** Scala la voce piu' numerosa finche' il totale entra negli slot disponibili. */
function trimTo(list, max) {
  let total = 0;
  for (let i = 0; i < list.length; i++) total += list[i].count;
  while (total > max) {
    let big = 0;
    for (let i = 1; i < list.length; i++) if (list[i].count > list[big].count) big = i;
    list[big].count -= 1;
    total -= 1;
  }
}

/** Composizione di uno sciame: i tipi entrano in scena via via che le ondate salgono. */
function swarmComposition(n) {
  const list = [];
  pushUnit(list, 'grunt', clamp(6 + Math.floor(n * 1.1), 6, 18));
  if (n >= 2) pushUnit(list, 'dart', clamp(2 + Math.floor(n * 0.6), 2, 10));
  if (n >= 3) pushUnit(list, 'weaver', clamp(1 + Math.floor((n - 2) * 0.5), 1, 8));
  if (n >= 6) pushUnit(list, 'bomber', clamp(1 + Math.floor((n - 5) * 0.34), 1, 6));
  if (n >= 9) pushUnit(list, 'shielded', clamp(1 + Math.floor((n - 8) * 0.25), 1, 5));
  if (n >= 4) pushUnit(list, 'captor', n >= 12 ? 2 : 1);
  trimTo(list, MAX_FORMATION);
  return list;
}

/** Dalla settima ondata lo sciame e' accompagnato da qualche asteroide di disturbo. */
function swarmAsteroids(n) {
  if (n < 7) return 0;
  return clamp(2 + Math.floor((n - 7) / 4), 2, 6);
}

export function waveDefinition(n) {
  const wave = Math.max(1, Math.floor(n));
  const kind = kindOf(wave);
  const name = nameFor(wave, kind);

  if (kind === 'boss') {
    const tier = Math.floor(wave / 5);
    const escort = [];
    if (tier >= 2) pushUnit(escort, 'dart', Math.min(6, 1 + tier));
    return { kind, name, enemies: escort, asteroids: 2, boss: tier };
  }

  if (kind === 'bonus') {
    const extra = Math.min(4, Math.floor(wave / 10));
    const flock = [];
    pushUnit(flock, 'grunt', 8 + extra * 2);
    pushUnit(flock, 'dart', 5 + extra);
    pushUnit(flock, 'weaver', 3 + extra);
    trimTo(flock, MAX_FORMATION);
    return { kind, name, enemies: flock, asteroids: 0, boss: 0 };
  }

  if (kind === 'storm') {
    return {
      kind,
      name,
      enemies: [{ type: 'dart', count: clamp(2 + Math.floor(wave / 6), 2, 6) }],
      asteroids: clamp(6 + Math.floor(wave * 0.5), 6, 16),
      boss: 0,
    };
  }

  return {
    kind,
    name,
    enemies: swarmComposition(wave),
    asteroids: swarmAsteroids(wave),
    boss: 0,
  };
}

/* ------------------------------------------------------------- difficolta' */

/** Sale fino all'ondata 20, poi prosegue con una pendenza molto piu' dolce. */
function difficultyCurve(n) {
  const ramp = Math.min(n, RAMP_END) / RAMP_END;
  const tail = Math.max(0, n - RAMP_END) * 0.006;
  return 1 + ramp * 0.55 + tail;
}

function applyCurve(world, n) {
  const c = difficultyCurve(n);
  world.difficulty.enemyFire = baseFire * c;
  world.difficulty.enemySpeed = baseSpeed * (1 + (c - 1) * 0.6);
}

/* ------------------------------------------------------------- popolamento */

/** Buffer riusato per distendere la composizione in un elenco di tipi. */
const typeBuffer = [];

/** Elenca i tipi partendo dagli ultimi: i nemici piu' pericolosi finiscono nelle file alte. */
function flattenTypes(entries) {
  typeBuffer.length = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    for (let k = 0; k < entry.count; k++) typeBuffer.push(entry.type);
  }
  return typeBuffer;
}

/** makeEntryPath accetta un indice di direzione: a gruppi di quattro entrano dallo stesso lato. */
function entrySide(index) {
  return Math.floor(index / 4);
}

function entryStart(world, path, index) {
  if (path && path.length > 0) return path[0];
  const x = entrySide(index) % 2 === 0 ? -40 : world.w + 40;
  return { x, y: 70 + ((index * 53) % 320) };
}

/** Costruisce la formazione e programma gli ingressi uno dopo l'altro. */
function spawnFormationEnemies(world, def, wave) {
  const types = flattenTypes(def.enemies);
  const total = types.length;
  if (total === 0) return;
  const cols = clamp(Math.ceil(Math.sqrt(total * 1.8)), 5, MAX_COLS);
  const rows = clamp(Math.ceil(total / cols), 1, Math.ceil(MAX_FORMATION / cols));
  initFormation(world, cols, rows, { speed: BASE_MARCH * difficultyCurve(wave), total });

  let i = 0;
  for (let row = 0; row < rows && i < total; row++) {
    for (let col = 0; col < cols && i < total; col++) {
      const path = makeEntryPath(world, entrySide(i), i);
      const start = entryStart(world, path, i);
      spawnEnemy(world, types[i], {
        x: start.x,
        y: start.y,
        slot: { col, row },
        path,
        delay: ENTRY_GAP * i + row * 0.08,
      });
      i++;
    }
  }
}

/** Nemici senza slot: entrano e restano liberi (tempeste e scorte dei boss). */
function spawnFreeEnemies(world, def) {
  let i = 0;
  for (let k = 0; k < def.enemies.length; k++) {
    const entry = def.enemies[k];
    for (let c = 0; c < entry.count; c++) {
      const path = makeEntryPath(world, entrySide(i), i);
      const start = entryStart(world, path, i);
      spawnEnemy(world, entry.type, {
        x: start.x,
        y: start.y,
        path,
        delay: 0.45 * i,
      });
      i++;
    }
  }
}

/** Riporta la formazione a riposo quando l'ondata non ne usa nessuna. */
function idleFormation(world) {
  const f = world.formation;
  f.alive = 0;
  f.x = 0;
  f.y = 0;
  f.dir = 1;
  f.step = 0;
}

/* --------------------------------------------------------------------- API */

export function initWaves(world) {
  // Copia la difficolta': le costanti di state.js sono condivise e non vanno mutate.
  world.difficulty = { ...world.difficulty };
  baseFire = world.difficulty.enemyFire;
  baseSpeed = world.difficulty.enemySpeed;
  pendingBoss = 0;
  world.wave = 0;
  world.waveKind = 'swarm';
  world.waveName = '';
  world.waveState = 'idle';
  world.waveTimer = 0;
  world.flags.bonusStage = false;
}

export function startWave(world, n) {
  const wave = Math.max(1, Math.floor(n));
  const def = waveDefinition(wave);

  clearBullets(world);
  clearEnemies(world);
  clearAsteroids(world);
  clearBoss(world);
  world.boss = null;

  world.wave = wave;
  world.waveKind = def.kind;
  world.waveName = def.name;
  world.waveState = 'intro';
  world.waveTimer = 0;
  if (world.stats.waves < wave) world.stats.waves = wave;

  world.flags.bossActive = false;
  world.flags.captured = false;
  world.flags.formationLanded = false;
  world.flags.bonusStage = def.kind === 'bonus';

  applyCurve(world, wave);
  pendingBoss = def.boss > 0 ? def.boss : 0;

  if (def.kind === 'swarm' || def.kind === 'bonus') {
    spawnFormationEnemies(world, def, wave);
  } else {
    idleFormation(world);
    if (def.enemies.length > 0) spawnFreeEnemies(world, def);
  }

  const rocks = Math.round(def.asteroids * (world.difficulty.asteroidCount || 1));
  if (rocks > 0) spawnAsteroidField(world, rocks);

  emit('wave:start', { n: wave, kind: def.kind, name: def.name });
}

export function isWaveClear(world) {
  if (world.boss || world.flags.bossActive) return false;
  if (enemyCount(world) > 0) return false;
  if (world.waveKind === 'storm') {
    const rocks = world.asteroids;
    for (let i = 0; i < rocks.length; i++) {
      if (rocks[i] && rocks[i].size >= 3) return false;
    }
  }
  return true;
}

/** Chiude l'ondata: bonus di fine, musica piu' intensa, pausa prima della successiva. */
function closeWave(world) {
  const n = world.wave;
  const bonus = 500 * n + 1000 * Math.max(0, world.lives);
  world.waveState = 'clearing';
  world.waveTimer = 0;
  world.flags.bonusStage = false;
  emit('wave:clear', { n, bonus });
  emit('music:intensity', { level: clamp(1 + Math.floor(n / 5), 1, 3) });
}

/** world.waveTimer e' il tempo trascorso nella fase corrente, in secondi. */
export function updateWaves(world, dt) {
  if (world.over || world.waveState === 'idle') return;
  world.waveTimer += dt;

  if (world.waveState === 'intro') {
    if (world.waveTimer < INTRO_TIME) return;
    world.waveState = 'running';
    world.waveTimer = 0;
    if (pendingBoss > 0) {
      spawnBoss(world, pendingBoss);
      pendingBoss = 0;
    }
    return;
  }

  if (world.waveState === 'running') {
    const timeUp = world.flags.bonusStage && world.waveTimer >= BONUS_TIME;
    if (timeUp || (world.waveTimer >= MIN_RUN && isWaveClear(world))) closeWave(world);
    return;
  }

  if (world.waveState === 'clearing' && world.waveTimer >= GAP_TIME) {
    startWave(world, world.wave + 1);
  }
}

/** Salto diretto a un'ondata: solo per il menu di sviluppo. */
export function skipToWave(world, n) {
  startWave(world, Math.max(1, Math.floor(n)));
}
