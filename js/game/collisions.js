// Rilevamento e risoluzione delle collisioni: broadphase a griglia uniforme (celle da 80 px)
// ricostruita ogni frame riusando gli array delle celle, con indicizzazione toroidale.
// Emette solo gli eventi del catalogo: non assegna punti e non genera particelle.
// Dipende da: ../core/math.js, ../core/events.js, ./enemies.js, ./asteroids.js, ./boss.js,
// ./powerups.js, ./player.js, ./scoring.js.

import { wrappedCircleHit, angleTo } from '../core/math.js';
import { emit } from '../core/events.js';
import { damageEnemy } from './enemies.js';
import { splitAsteroid } from './asteroids.js';
import { damageBoss } from './boss.js';
import { applyPowerup } from './powerups.js';
import { damagePlayer, attachWing } from './player.js';
import { registerHit } from './scoring.js';

/** Lato della cella della broadphase, in pixel logici. */
const CELL = 80;
/** Raggio di ripiego per le entita' che non dichiarano un raggio proprio. */
const BULLET_R = 3.5;
const ENTITY_R = 14;
const PLAYER_R = 13;
/** Il laser perfora: a ogni bersaglio il danno residuo viene moltiplicato per questo fattore. */
const LASER_FALLOFF = 0.62;
/** Pausa minima fra due impatti asteroide-nemico sullo stesso nemico. */
const ROCK_COOLDOWN = 0.6;
/** Raggio del lampo di una mina colpita. */
const MINE_BLAST = 74;
/** Tipi interrogabili da queryCircle. */
const ALL_KINDS = ['enemy', 'asteroid', 'powerup', 'ebullet'];

/* ------------------------------------------------------------ griglia uniforme */

function makeGrid() {
  return { cols: 0, rows: 0, cells: [] };
}

/** Riusa gli array delle celle: rialloca solo quando cambia la dimensione dell'arena. */
function gridReset(g, w, h) {
  const cols = Math.max(1, Math.ceil(w / CELL));
  const rows = Math.max(1, Math.ceil(h / CELL));
  if (g.cols !== cols || g.rows !== rows) {
    g.cols = cols;
    g.rows = rows;
    g.cells.length = cols * rows;
    for (let i = 0; i < g.cells.length; i++) g.cells[i] = [];
    return;
  }
  for (let i = 0; i < g.cells.length; i++) g.cells[i].length = 0;
}

/**
 * Inserisce l'entita' in tutte le celle toccate dal suo cerchio. Gli indici sono presi
 * modulo cols/rows, cosi' un'entita' che sborda da un bordo finisce anche nelle celle
 * dell'altro lato: sono le repliche richieste dal toro.
 */
function gridInsert(g, item, x, y, r) {
  const cols = g.cols;
  const rows = g.rows;
  let c0 = Math.floor((x - r) / CELL);
  let c1 = Math.floor((x + r) / CELL);
  let r0 = Math.floor((y - r) / CELL);
  let r1 = Math.floor((y + r) / CELL);
  if (c1 - c0 >= cols) { c0 = 0; c1 = cols - 1; }
  if (r1 - r0 >= rows) { r0 = 0; r1 = rows - 1; }
  for (let cy = r0; cy <= r1; cy++) {
    const wy = ((cy % rows) + rows) % rows;
    const base = wy * cols;
    for (let cx = c0; cx <= c1; cx++) {
      const wx = ((cx % cols) + cols) % cols;
      g.cells[base + wx].push(item);
    }
  }
}

/** Marcatore incrementale: evita di restituire due volte la stessa entita' replicata. */
let stamp = 0;

/** Riempie `out` (array riusato) con i candidati vicini al cerchio dato. */
function gridQuery(g, x, y, r, out) {
  out.length = 0;
  if (g.cols === 0) return out;
  stamp++;
  const cols = g.cols;
  const rows = g.rows;
  let c0 = Math.floor((x - r) / CELL);
  let c1 = Math.floor((x + r) / CELL);
  let r0 = Math.floor((y - r) / CELL);
  let r1 = Math.floor((y + r) / CELL);
  if (c1 - c0 >= cols) { c0 = 0; c1 = cols - 1; }
  if (r1 - r0 >= rows) { r0 = 0; r1 = rows - 1; }
  for (let cy = r0; cy <= r1; cy++) {
    const wy = ((cy % rows) + rows) % rows;
    const base = wy * cols;
    for (let cx = c0; cx <= c1; cx++) {
      const wx = ((cx % cols) + cols) % cols;
      const cell = g.cells[base + wx];
      for (let i = 0; i < cell.length; i++) {
        const item = cell[i];
        if (item._colStamp === stamp) continue;
        item._colStamp = stamp;
        out.push(item);
      }
    }
  }
  return out;
}

const enemyGrid = makeGrid();
const asteroidGrid = makeGrid();
const ebulletGrid = makeGrid();
/** Buffer riusato dalle query: nessuna allocazione dentro i cicli. */
const hits = [];

/* ------------------------------------------------------------------- utilita' */

function radiusOf(e, fallback) {
  const r = e.radius;
  return typeof r === 'number' && r > 0 ? r : fallback;
}

/** Vero finche' l'entita' e' in gioco, qualunque flag usi il modulo che la possiede. */
function isLive(e) {
  if (!e) return false;
  if (e.dead === true || e.alive === false) return false;
  return !(e.hp <= 0);
}

function activeBoss(world) {
  const b = world.boss;
  if (!b || b.dead === true || b.alive === false || b.state === 'dying') return null;
  return b;
}

/* ------------------------------------------------------------- stato giocatore */

/**
 * Il giocatore e' bersaglio solo da vivo, fuori dall'invulnerabilita' e fuori dalla cattura:
 * mentre lampeggia attraversa tutto senza incassare e senza distruggere nulla.
 */
function playerHittable(world) {
  const p = world.player;
  if (!p) return false;
  if (world.flags.captured) return false;
  if (p.dead === true || p.alive === false) return false;
  return !(p.invuln > 0);
}

/**
 * Colpo sul giocatore. La catena scudo -> gregario -> morte, con la breve invulnerabilita'
 * che segue un assorbimento, vive dentro damagePlayer: qui si passa solo il punto d'impatto.
 */
function hitPlayer(world, source) {
  return damagePlayer(world, 1, source);
}

/** Vero se questo nemico e' quello che tiene il giocatore nel raggio traente. */
function holdsCaptive(world, enemy) {
  return !!(world.flags.captured && enemy.captured && enemy.captured.active);
}

/* ---------------------------------------------------------------- danno nemici */

/**
 * Applica il danno. hit:enemy e kill:enemy li emette damageEnemy(); qui resta da riconoscere
 * la morte del captor, che restituisce al giocatore il controllo e la nave doppia.
 */
function dealEnemyDamage(world, enemy, amount, x, y) {
  const captor = holdsCaptive(world, enemy);
  damageEnemy(world, enemy, amount, x, y);
  if (isLive(enemy)) return false;
  if (captor) {
    world.flags.captured = false;
    emit('rescue:player', { x: enemy.x, y: enemy.y });
    attachWing(world);
  }
  return true;
}

/* -------------------------------------------------------------- proiettili */

/** Danno utile del proiettile: il laser lo scala a ogni bersaglio attraversato. */
function bulletDamage(b) {
  const base = typeof b.damage === 'number' ? b.damage : 1;
  if (b.kind !== 'laser') return Math.max(1, Math.round(base));
  const pierced = b.pierce > 0 ? b.pierce : 0;
  return Math.round(base * Math.pow(LASER_FALLOFF, pierced));
}

function killBullet(b) {
  b.dead = true;
  b.life = 0;
}

/** Il laser prosegue finche' il danno residuo non si azzera; gli altri si spengono subito. */
function consumeBullet(b) {
  if (b.kind === 'laser') {
    b.pierce = (b.pierce > 0 ? b.pierce : 0) + 1;
    if (bulletDamage(b) > 0) return;
  }
  killBullet(b);
}

function impactAngle(b, tx, ty) {
  return typeof b.angle === 'number' ? b.angle : angleTo(b.x, b.y, tx, ty);
}

/** Una mina colpita detona: si spegne e investe cio' che le sta intorno. */
function detonateMine(world, mine) {
  killBullet(mine);
  emit('sfx', { name: 'explodeSmall' });
  emit('shake', { trauma: 0.16 });
  const enemies = world.enemies;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!isLive(e)) continue;
    if (!wrappedCircleHit(mine.x, mine.y, MINE_BLAST, e.x, e.y, radiusOf(e, ENTITY_R), world.w, world.h)) continue;
    dealEnemyDamage(world, e, 1, e.x, e.y);
  }
  const shots = world.ebullets;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if (!s || s === mine || s.dead === true) continue;
    if (wrappedCircleHit(mine.x, mine.y, MINE_BLAST, s.x, s.y, radiusOf(s, BULLET_R), world.w, world.h)) killBullet(s);
  }
}

function resolveBullets(world) {
  const bullets = world.bullets;
  const boss = activeBoss(world);
  const w = world.w;
  const h = world.h;

  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (!b || b.dead === true) continue;
    const br = radiusOf(b, BULLET_R);

    gridQuery(enemyGrid, b.x, b.y, br, hits);
    for (let k = 0; k < hits.length; k++) {
      const e = hits[k];
      if (!isLive(e)) continue;
      if (!wrappedCircleHit(b.x, b.y, br, e.x, e.y, radiusOf(e, ENTITY_R), w, h)) continue;
      const dmg = bulletDamage(b);
      if (dmg <= 0) { killBullet(b); break; }
      registerHit(world);
      dealEnemyDamage(world, e, dmg, b.x, b.y);
      consumeBullet(b);
      if (b.dead === true) break;
    }
    if (b.dead === true) continue;

    gridQuery(asteroidGrid, b.x, b.y, br, hits);
    for (let k = 0; k < hits.length; k++) {
      const a = hits[k];
      if (!isLive(a)) continue;
      if (!wrappedCircleHit(b.x, b.y, br, a.x, a.y, radiusOf(a, ENTITY_R), w, h)) continue;
      const dmg = bulletDamage(b);
      if (dmg <= 0) { killBullet(b); break; }
      registerHit(world);
      a.hp = (typeof a.hp === 'number' ? a.hp : 1) - dmg;
      if (a.hp > 0) emit('hit:asteroid', { asteroid: a, x: b.x, y: b.y });
      else splitAsteroid(world, a, impactAngle(b, a.x, a.y));
      consumeBullet(b);
      if (b.dead === true) break;
    }
    if (b.dead === true) continue;

    gridQuery(ebulletGrid, b.x, b.y, br, hits);
    for (let k = 0; k < hits.length; k++) {
      const m = hits[k];
      if (!m || m.dead === true || m.kind !== 'mine') continue;
      if (!wrappedCircleHit(b.x, b.y, br, m.x, m.y, radiusOf(m, ENTITY_R), w, h)) continue;
      registerHit(world);
      detonateMine(world, m);
      consumeBullet(b);
      if (b.dead === true) break;
    }
    if (b.dead === true) continue;

    if (boss) resolveBulletBoss(world, b, boss, br);
  }
}

/**
 * Prima le parti, poi il nucleo. Torrette e ali stanno fuori dal cerchio del nucleo: senza un
 * test dedicato sul loro raggio reale (scalato con il boss) non verrebbero mai colpite e il
 * nucleo resterebbe schermato per sempre. Sul nucleo si passa null e damageBoss sceglie da se'
 * la parte vicina al punto d'impatto, o il nucleo se e' scoperto.
 */
function resolveBulletBoss(world, b, boss, br) {
  const scale = typeof boss.scale === 'number' && boss.scale > 0 ? boss.scale : 1;
  const parts = boss.parts;
  if (parts) {
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (!isLive(p)) continue;
      if (!wrappedCircleHit(b.x, b.y, br, p.x, p.y, radiusOf(p, ENTITY_R) * scale, world.w, world.h)) continue;
      const partDmg = bulletDamage(b);
      if (partDmg <= 0) { killBullet(b); return; }
      registerHit(world);
      damageBoss(world, partDmg, b.x, b.y, p);
      consumeBullet(b);
      return;
    }
  }
  if (!wrappedCircleHit(b.x, b.y, br, boss.x, boss.y, radiusOf(boss, 56), world.w, world.h)) return;
  const dmg = bulletDamage(b);
  if (dmg <= 0) { killBullet(b); return; }
  registerHit(world);
  damageBoss(world, dmg, b.x, b.y, null);
  consumeBullet(b);
}

/* ------------------------------------------------------------ asteroidi/nemici */

function resolveAsteroidsVsEnemies(world) {
  const rocks = world.asteroids;
  const t = world.t;
  for (let i = 0; i < rocks.length; i++) {
    const a = rocks[i];
    if (!isLive(a)) continue;
    const ar = radiusOf(a, ENTITY_R);
    gridQuery(enemyGrid, a.x, a.y, ar, hits);
    for (let k = 0; k < hits.length; k++) {
      const e = hits[k];
      if (!isLive(e)) continue;
      if (e.rockHitAt !== undefined && t - e.rockHitAt < ROCK_COOLDOWN) continue;
      if (!wrappedCircleHit(a.x, a.y, ar, e.x, e.y, radiusOf(e, ENTITY_R), world.w, world.h)) continue;
      e.rockHitAt = t;
      dealEnemyDamage(world, e, 1, e.x, e.y);
    }
  }
}

/* ------------------------------------------------------------------ giocatore */

function resolvePlayer(world) {
  if (!playerHittable(world)) return;
  const p = world.player;
  const pr = radiusOf(p, PLAYER_R);
  const w = world.w;
  const h = world.h;

  gridQuery(ebulletGrid, p.x, p.y, pr, hits);
  for (let k = 0; k < hits.length; k++) {
    const s = hits[k];
    if (!s || s.dead === true) continue;
    if (!wrappedCircleHit(p.x, p.y, pr, s.x, s.y, radiusOf(s, BULLET_R), w, h)) continue;
    killBullet(s);
    if (hitPlayer(world, s)) return;
  }

  gridQuery(enemyGrid, p.x, p.y, pr, hits);
  for (let k = 0; k < hits.length; k++) {
    const e = hits[k];
    if (!isLive(e)) continue;
    if (!wrappedCircleHit(p.x, p.y, pr, e.x, e.y, radiusOf(e, ENTITY_R), w, h)) continue;
    dealEnemyDamage(world, e, 99, e.x, e.y);
    if (hitPlayer(world, e)) return;
  }

  gridQuery(asteroidGrid, p.x, p.y, pr, hits);
  for (let k = 0; k < hits.length; k++) {
    const a = hits[k];
    if (!isLive(a)) continue;
    if (!wrappedCircleHit(p.x, p.y, pr, a.x, a.y, radiusOf(a, ENTITY_R), w, h)) continue;
    splitAsteroid(world, a, angleTo(p.x, p.y, a.x, a.y));
    if (hitPlayer(world, a)) return;
  }
}

/** I powerup sono pochi e il bersaglio e' uno solo: scansione diretta, niente griglia. */
function resolvePowerups(world) {
  const p = world.player;
  if (!p || world.flags.captured || p.dead === true || p.alive === false) return;
  const list = world.powerups;
  const pr = radiusOf(p, PLAYER_R) + 4;
  for (let i = list.length - 1; i >= 0; i--) {
    const pu = list[i];
    if (!pu || pu.dead === true) continue;
    if (!wrappedCircleHit(p.x, p.y, pr, pu.x, pu.y, radiusOf(pu, ENTITY_R), world.w, world.h)) continue;
    pu.dead = true;
    const last = list.pop();
    if (i < list.length) list[i] = last;
    applyPowerup(world, pu.kind);
    emit('pickup', { kind: pu.kind, x: pu.x, y: pu.y });
  }
}

/* --------------------------------------------------------------------- API */

export function initCollisions(world) {
  stamp = 0;
  hits.length = 0;
  gridReset(enemyGrid, world.w, world.h);
  gridReset(asteroidGrid, world.w, world.h);
  gridReset(ebulletGrid, world.w, world.h);
}

/** `dt` fa parte della firma del contratto: i tempi di raffreddamento qui usano world.t. */
export function resolveCollisions(world, dt) {
  const w = world.w;
  const h = world.h;

  gridReset(enemyGrid, w, h);
  gridReset(asteroidGrid, w, h);
  gridReset(ebulletGrid, w, h);

  const enemies = world.enemies;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!isLive(e)) continue;
    gridInsert(enemyGrid, e, e.x, e.y, radiusOf(e, ENTITY_R));
  }
  const rocks = world.asteroids;
  for (let i = 0; i < rocks.length; i++) {
    const a = rocks[i];
    if (!isLive(a)) continue;
    gridInsert(asteroidGrid, a, a.x, a.y, radiusOf(a, ENTITY_R));
  }
  const shots = world.ebullets;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if (!s || s.dead === true) continue;
    gridInsert(ebulletGrid, s, s.x, s.y, radiusOf(s, BULLET_R));
  }

  resolveBullets(world);
  resolveAsteroidsVsEnemies(world);
  resolvePlayer(world);
  resolvePowerups(world);
}

/** Interrogazione generica per l'IA e per il rientro sicuro dall'iperspazio. */
export function queryCircle(world, x, y, r, kinds) {
  const wanted = Array.isArray(kinds) && kinds.length > 0 ? kinds : ALL_KINDS;
  const out = [];
  for (let k = 0; k < wanted.length; k++) {
    const kind = wanted[k];
    let arr = null;
    if (kind === 'enemy') arr = world.enemies;
    else if (kind === 'asteroid') arr = world.asteroids;
    else if (kind === 'powerup') arr = world.powerups;
    else if (kind === 'ebullet') arr = world.ebullets;
    if (!arr) continue;
    const fallback = kind === 'ebullet' ? BULLET_R : ENTITY_R;
    for (let i = 0; i < arr.length; i++) {
      const it = arr[i];
      if (!it || it.dead === true || it.alive === false) continue;
      if (wrappedCircleHit(x, y, r, it.x, it.y, radiusOf(it, fallback), world.w, world.h)) out.push(it);
    }
  }
  return out;
}
