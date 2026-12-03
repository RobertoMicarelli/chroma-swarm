// Contenitore dello stato di gioco: crea e azzera il mondo condiviso da tutti i moduli.
// Nessuna logica, nessun disegno: solo forma dei dati e reset.
// Dipende da: ../core/rng.js, ../core/math.js.

import { makeRng } from '../core/rng.js';
import { VIEW_W, VIEW_H } from '../core/math.js';

export const DIFFICULTIES = {
  facile:   { name: 'facile',   enemyFire: 0.70, enemySpeed: 0.85, asteroidCount: 0.8, bossHp: 0.8, lives: 4 },
  normale:  { name: 'normale',  enemyFire: 1.00, enemySpeed: 1.00, asteroidCount: 1.0, bossHp: 1.0, lives: 3 },
  veterano: { name: 'veterano', enemyFire: 1.35, enemySpeed: 1.18, asteroidCount: 1.3, bossHp: 1.3, lives: 2 },
};

/** Linea di fondo: se la formazione la supera, la partita finisce. */
export const GROUND_Y = 640;

export function createWorld(opts = {}) {
  const seed = opts.seed ?? 20261202;
  const difficulty = DIFFICULTIES[opts.difficulty] || DIFFICULTIES.normale;
  const world = {
    t: 0,
    dt: 0,
    timeScale: 1,
    w: VIEW_W,
    h: VIEW_H,
    seed,
    rng: makeRng(seed),

    player: null,
    bullets: [],
    ebullets: [],
    enemies: [],
    asteroids: [],
    powerups: [],
    boss: null,

    wave: 0,
    waveKind: 'swarm',
    waveName: '',
    waveTimer: 0,
    waveState: 'idle', // 'idle' | 'intro' | 'running' | 'clearing'

    score: 0,
    combo: 0,
    comboTimer: 0,
    comboBest: 0,
    multiplier: 1,
    nextExtraLife: 25000,

    lives: difficulty.lives,
    bombs: 1,
    over: false,
    paused: false,

    stats: {
      shots: 0, hits: 0, kills: 0, asteroids: 0,
      maxCombo: 0, waves: 0, timeAlive: 0, accuracy: 0,
    },

    formation: {
      x: 0, y: 0, dir: 1, step: 0, descend: 18,
      speed: 26, cols: 9, rows: 5,
      alive: 0, slotW: 96, slotH: 62, originY: 118,
    },

    difficulty,

    flags: {
      bossActive: false,
      bonusStage: false,
      formationLanded: false,
      captured: false,
    },
  };
  return world;
}

/** Svuota le entità senza perdere punteggio e statistiche (usato fra un'ondata e l'altra). */
export function clearEntities(world) {
  world.bullets.length = 0;
  world.ebullets.length = 0;
  world.enemies.length = 0;
  world.asteroids.length = 0;
  world.powerups.length = 0;
  world.boss = null;
  world.flags.bossActive = false;
}

/** Riporta il mondo allo stato iniziale di una nuova partita, riusando l'oggetto. */
export function resetWorld(world, opts = {}) {
  const fresh = createWorld({ seed: opts.seed ?? world.seed, difficulty: opts.difficulty ?? world.difficulty.name });
  for (const key of Object.keys(fresh)) world[key] = fresh[key];
  return world;
}
