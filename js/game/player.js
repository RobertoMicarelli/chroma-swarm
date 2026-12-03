// Nave del giocatore: fisica inerziale stile Asteroids sul toro, mira assistita, cinque armi,
// scudo esagonale, nave doppia alla Galaga, iperspazio con rischio, morte e respawn.
// Disegna la navetta a delta con pennacchio di spinta multicolore usando solo le primitive neon.
// Dipende da: ../core/math.js, ../core/events.js, ../render/draw.js, ../render/palette.js,
// ../render/particles.js, ./bullets.js, ./scoring.js.

import {
  TAU, VIEW_W, VIEW_H, clamp, damp, wrapValue, wrapPosition,
  angleTo, approachAngle, wrappedDist,
} from '../core/math.js';
import { bus } from '../core/events.js';
import { neonPath, neonLine, neonCircle, neonPoly, neonDot, wrapDraw } from '../render/draw.js';
import { col, hueOf } from '../render/palette.js';
import { trailPuff } from '../render/particles.js';
import { firePlayerBullet } from './bullets.js';
import { queryCircle } from './collisions.js';
import { registerShot } from './scoring.js';

/* ------------------------------------------------------------------ costanti */

const ACCEL = 520;            // px/s^2 di spinta in avanti
const DRAG = 0.62;            // attrito esponenziale al secondo
const MAX_SPEED = 520;
const TURN_RATE = 4.4;        // rad/s di rotazione manuale
const AIM_TURN_BOOST = 1.6;   // con la mira attiva la nave gira il 60% piu' in fretta
const REVERSE_K = 0.55;       // la retromarcia spinge meno
const STRAFE_K = 0.60;        // spostamento laterale, piu' debole della spinta
// Quota di partenza e di rientro, in frazione dell'altezza: la nave sta nella fascia bassa
// come in Space Invaders e Galaga. Al centro veniva investita dagli ingressi in formazione.
const SPAWN_Y_RATIO = 0.79;

const PLAYER_RADIUS = 13;

const SPAWN_INVULN = 2.2;     // invulnerabilita' lampeggiante al respawn
const ABSORB_INVULN = 0.9;    // respiro dopo un colpo assorbito da scudo o ala
const RESPAWN_DELAY = 1.6;    // pausa fra l'esplosione e il rientro

const HYPER_COOLDOWN = 8;     // ricarica dell'iperspazio
const HYPER_RISK = 0.12;      // probabilita' di rientrare comunque addosso a un pericolo
const HYPER_TRIES = 28;       // posizioni candidate valutate a ogni salto
const HYPER_WARN = 0.8;       // durata dell'avviso rosso dopo un rientro rischioso
const HYPER_SAFE_R = 70;      // dentro questo raggio un pericolo rende inaccettabile il rientro
const HYPER_NEAR_R = 210;     // anello esterno: non vieta il rientro, fa preferire il punto isolato
// Tipi interrogati a ogni candidato: riusato, cosi' il salto non alloca.
const HYPER_DANGERS = ['enemy', 'asteroid', 'ebullet'];

const RAPID_FACTOR = 0.58;    // 'rapid' non e' un'arma: accorcia solo la cadenza
const PUFF_INTERVAL = 0.03;   // cadenza delle particelle di scia

const BLINK_MIN = 0.35;       // soglia sotto cui la nave non scende mai: resta leggibile
const BLINK_SPEED = 17;       // ~2.7 Hz: lampeggio morbido, non stroboscopico

const MUZZLE_X = 19;          // bocca di fuoco sulla punta
const WING_OFFSET = 17;       // distanza laterale del secondo scafo
const WING_SCALE = 0.82;
const SPREAD_COUNT = [3, 5, 7];
const SPREAD_ARC = 0.42;      // ampiezza del ventaglio a livello 1
const HOMING_FAN = 0.30;      // divergenza iniziale dei due missili
const DRAW_RADIUS = 56;       // raggio di sicurezza per le repliche sul toro

const CENTER_X = VIEW_W * 0.5;
const CENTER_Y = VIEW_H * 0.5;

/** Tabella delle armi: cadenza, velocita', danno base, tipo di proiettile e token di tinta. */
const WEAPONS = {
  plasma: { cooldown: 0.17, speed: 780, damage: 1, kind: 'plasma', token: 'bulletP' },
  spread: { cooldown: 0.30, speed: 660, damage: 1, kind: 'plasma', token: 'bulletP' },
  laser: { cooldown: 0.26, speed: 1180, damage: 2, kind: 'laser', token: 'bulletLaser' },
  homing: { cooldown: 0.42, speed: 520, damage: 1, kind: 'homing', token: 'bulletHoming' },
  wave: { cooldown: 0.34, speed: 470, damage: 1, kind: 'wave', token: 'bulletP' },
};

/* ----------------------------------------------------------------- geometria */

// Delta affilato a 5 vertici: muso, due punte alari arretrate, coda rientrante.
const HULL = [
  { x: 19, y: 0 },
  { x: -9, y: -12 },
  { x: -15, y: -5 },
  { x: -15, y: 5 },
  { x: -9, y: 12 },
];

// Pinna centrale lungo l'asse della nave.
const FIN = [
  { x: 9, y: 0 },
  { x: -13, y: -3.5 },
  { x: -13, y: 3.5 },
];

/* ------------------------------------------- oggetti riusati (zero allocazioni) */

const shotOpts = { x: 0, y: 0, angle: 0, speed: 0, kind: 'plasma', damage: 1, hue: 0, spread: 0 };
const muzzle = { x: 0, y: 0 };

const hullOpts = { width: 2.4, glow: 20, close: true, fill: null, fillAlpha: 0.14 };
const wingOpts = { width: 2.1, glow: 16, close: true, fill: null, fillAlpha: 0.10 };
const finOpts = { width: 1.5, glow: 12, close: true, fill: null, fillAlpha: 0.22 };
const shieldOpts = { width: 2.2, glow: 20, fill: null, fillAlpha: 0.07 };
const riskOpts = { width: 2, glow: 18, dash: 7 };
const hyperOpts = { width: 2, glow: 16 };
const captureOpts = { width: 1.8, glow: 14, dash: 5 };

// Contesto del disegno: letto da drawShipAt, che wrapDraw richiama fino a quattro volte.
let dctx = null;
let dplayer = null;
let dworld = null;
let dalpha = 1;
let drot = 0;
let dcaptured = false;

/* ------------------------------------------------------------------- aiutanti */

/** Porta un punto dal riferimento della nave (muso su +x) alle coordinate del mondo. */
function localToWorld(p, lx, ly, out) {
  const ca = Math.cos(p.angle);
  const sa = Math.sin(p.angle);
  out.x = p.x + ca * lx - sa * ly;
  out.y = p.y + sa * lx + ca * ly;
  return out;
}

/**
 * Pericolosita' di un candidato al rientro: i pericoli dentro il raggio di sicurezza pesano
 * dieci volte quelli dell'anello esterno, cosi' fra due punti liberi vince il piu' isolato
 * e il rientro rischioso ha comunque un gradiente da risalire. Piu' alto, peggiore il punto.
 */
function dangerScore(world, x, y) {
  let n = queryCircle(world, x, y, HYPER_SAFE_R, HYPER_DANGERS).length * 10;
  n += queryCircle(world, x, y, HYPER_NEAR_R, HYPER_DANGERS).length;
  // queryCircle non interroga il boss, che vive fuori da world.enemies: va pesato a parte.
  const boss = world.boss;
  if (boss) {
    const d = wrappedDist(x, y, boss.x, boss.y, world.w, world.h) - (boss.radius || 60);
    if (d < HYPER_SAFE_R) n += 10;
    else if (d < HYPER_NEAR_R) n += 1;
  }
  return n;
}

/** Cadenza effettiva: livello dell'arma e bonus 'rapid' la accorciano. */
function cooldownOf(p) {
  const def = WEAPONS[p.weapon.type] || WEAPONS.plasma;
  let cd = def.cooldown * (1 - 0.11 * (p.weapon.level - 1));
  if (p.rapidTimer > 0) cd *= RAPID_FACTOR;
  return cd;
}

/** Un proiettile: riusa shotOpts e contabilizza il colpo per la precisione. */
function shoot(world, x, y, angle, speed, kind, damage, hue, spread) {
  shotOpts.x = x;
  shotOpts.y = y;
  shotOpts.angle = angle;
  shotOpts.speed = speed;
  shotOpts.kind = kind;
  shotOpts.damage = damage;
  shotOpts.hue = hue;
  shotOpts.spread = spread;
  firePlayerBullet(world, shotOpts);
  registerShot(world);
}

/** Una salva completa: una bocca di fuoco, due se la nave doppia e' agganciata. */
function fireVolley(world, p) {
  const def = WEAPONS[p.weapon.type] || WEAPONS.plasma;
  const level = p.weapon.level;
  const damage = def.damage + (level >= 3 ? 1 : 0);
  const speed = def.speed + (level - 1) * 40;
  const hue = hueOf(def.token);
  const mouths = p.wing ? 2 : 1;
  let evX = p.x;
  let evY = p.y;

  for (let m = 0; m < mouths; m++) {
    const lx = m === 0 ? MUZZLE_X : MUZZLE_X * WING_SCALE;
    const ly = m === 0 ? 0 : WING_OFFSET;
    localToWorld(p, lx, ly, muzzle);
    const mx = muzzle.x;
    const my = muzzle.y;
    if (m === 0) {
      evX = mx;
      evY = my;
    }

    if (p.weapon.type === 'spread') {
      const n = SPREAD_COUNT[level - 1];
      const arc = SPREAD_ARC + 0.05 * (n - 3);
      const step = arc / (n - 1);
      for (let i = 0; i < n; i++) {
        const off = -arc * 0.5 + step * i;
        shoot(world, mx, my, p.angle + off, speed, def.kind, damage, hue + off * 90, off);
      }
    } else if (p.weapon.type === 'homing') {
      shoot(world, mx, my, p.angle - HOMING_FAN, speed, def.kind, damage, hue - 14, -HOMING_FAN);
      shoot(world, mx, my, p.angle + HOMING_FAN, speed, def.kind, damage, hue + 14, HOMING_FAN);
    } else if (p.weapon.type === 'wave') {
      // Una chiamata sola: il ventaglio di bullets.js sfasa fra loro le onde di mezzo periodo.
      shoot(world, mx, my, p.angle, speed, def.kind, damage, hue, level);
      // shoot() contabilizza un colpo: le onde oltre la prima vanno contate a parte.
      for (let i = 1; i < level; i++) registerShot(world);
    } else {
      shoot(world, mx, my, p.angle, speed, def.kind, damage, hue, 0);
    }
  }

  // Un solo evento per salva: audio e particelle vogliono un colpo, non sette.
  bus.emit('shoot', { x: evX, y: evY, kind: def.kind });
}

/* ------------------------------------------------------------------ ciclo vita */

export function createPlayer(world) {
  const p = {
    x: world.w * 0.5,
    y: world.h * SPAWN_Y_RATIO,
    vx: 0,
    vy: 0,
    angle: -Math.PI / 2,
    radius: PLAYER_RADIUS,
    alive: true,
    firing: false,
    thrustLevel: 0,
    puffTimer: 0,
    puffFlip: false,
    fireCooldown: 0,
    weapon: { type: 'plasma', level: 1, timer: 0 },
    rapidTimer: 0,
    shield: 0,
    shieldSpin: 0,
    wing: false,
    invuln: SPAWN_INVULN,
    hyperTimer: 0,
    hyperFade: 0,
    riskTimer: 0,
    deathTimer: 0,
    captureSpin: 0,
  };
  world.player = p;
  world.flags.captured = false;
  return p;
}

export function killPlayer(world) {
  const p = world.player;
  if (!p || !p.alive) return;
  p.alive = false;
  p.firing = false;
  p.thrustLevel = 0;
  p.shield = 0;
  p.wing = false;
  p.invuln = 0;
  p.deathTimer = 0;
  p.riskTimer = 0;
  world.flags.captured = false;

  bus.emit('death:player', { x: p.x, y: p.y });
  bus.emit('shake', { trauma: 0.9 });
  bus.emit('flash', { color: col('danger'), strength: 0.45 });
  bus.emit('hitstop', { seconds: 0.12 });

  world.lives -= 1;
  if (world.lives < 0) world.lives = 0;
  bus.emit('lives:change', { lives: world.lives });
  if (world.lives <= 0) world.over = true;
}

export function respawnPlayer(world) {
  const p = world.player;
  if (!p) return;
  p.x = world.w * 0.5;
  p.y = world.h * SPAWN_Y_RATIO;
  p.vx = 0;
  p.vy = 0;
  p.angle = -Math.PI / 2;
  p.alive = true;
  p.firing = false;
  p.thrustLevel = 0;
  p.puffTimer = 0;
  p.fireCooldown = 0.25;
  p.shield = 0;
  p.wing = false;
  p.invuln = SPAWN_INVULN;
  p.hyperFade = 0;
  p.riskTimer = 0;
  p.deathTimer = 0;
  p.captureSpin = 0;
  world.flags.captured = false;
  bus.emit('respawn:player', { x: p.x, y: p.y });
}

export function damagePlayer(world, amount = 1, source = null) {
  const p = world.player;
  if (!p || !p.alive || world.over || !(amount > 0)) return false;
  if (p.invuln > 0) return false;

  const hx = source && Number.isFinite(source.x) ? source.x : p.x;
  const hy = source && Number.isFinite(source.y) ? source.y : p.y;

  // Lo scudo si consuma tutto in un colpo solo.
  if (p.shield > 0) {
    p.shield = 0;
    p.invuln = ABSORB_INVULN;
    bus.emit('hit:player', { x: hx, y: hy, shielded: true });
    bus.emit('shake', { trauma: 0.35 });
    return true;
  }

  // La nave doppia salva una vita: si perde l'ala, non il turno.
  if (p.wing) {
    detachWing(world);
    p.invuln = ABSORB_INVULN;
    bus.emit('hit:player', { x: hx, y: hy, shielded: false });
    return true;
  }

  killPlayer(world);
  return true;
}

/* ------------------------------------------------------------- potenziamenti */

export function setWeapon(world, type, level, timer) {
  const p = world.player;
  if (!p) return;
  const lv = clamp(Math.round(level) || 1, 1, 3);
  const secs = timer > 0 ? timer : 0;

  // 'rapid' non e' un'arma: e' un moltiplicatore di cadenza con timer suo.
  if (type === 'rapid') {
    p.rapidTimer = Math.max(p.rapidTimer, secs);
    bus.emit('weapon:change', { type: 'rapid', level: lv, timer: p.rapidTimer });
    return;
  }

  const kind = WEAPONS[type] ? type : 'plasma';
  p.weapon.type = kind;
  p.weapon.level = lv;
  p.weapon.timer = kind === 'plasma' ? 0 : secs;
  if (p.fireCooldown > 0.08) p.fireCooldown = 0.08;
  bus.emit('weapon:change', { type: kind, level: lv, timer: p.weapon.timer });
}

export function addShield(world, seconds) {
  const p = world.player;
  if (!p || !(seconds > 0)) return;
  p.shield = Math.max(p.shield, seconds);
  p.shieldSpin = 0;
}

export function attachWing(world) {
  const p = world.player;
  if (!p || p.wing) return;
  p.wing = true;
  bus.emit('sfx', { name: 'weaponUp' });
  bus.emit('flash', { color: col('wing'), strength: 0.22 });
}

export function detachWing(world) {
  const p = world.player;
  if (!p || !p.wing) return;
  p.wing = false;
  bus.emit('sfx', { name: 'metalHit' });
  bus.emit('shake', { trauma: 0.4 });
}

/* ------------------------------------------------------------------ iperspazio */

export function hyperspace(world) {
  const p = world.player;
  if (!p || !p.alive || world.over || world.flags.captured) return false;
  if (p.hyperTimer > 0) {
    bus.emit('sfx', { name: 'tick', opts: { gain: 0.5 } });
    return false;
  }

  const fromX = p.x;
  const fromY = p.y;
  // Un rientro su dodici e' una roulette: si sceglie il punto peggiore, non il migliore.
  const risky = world.rng.chance(HYPER_RISK);
  let bestX = CENTER_X;
  let bestY = CENTER_Y;
  // Il punteggio pesa i pericoli vicini: meno e' meglio, salvo quando il salto e' rischioso.
  let bestScore = risky ? -1 : Infinity;

  for (let i = 0; i < HYPER_TRIES; i++) {
    const cx = world.rng.range(70, world.w - 70);
    const cy = world.rng.range(70, world.h - 70);
    const d = dangerScore(world, cx, cy);
    if (risky ? d > bestScore : d < bestScore) {
      bestScore = d;
      bestX = cx;
      bestY = cy;
    }
  }

  p.x = bestX;
  p.y = bestY;
  p.vx *= 0.25;
  p.vy *= 0.25;
  p.hyperTimer = HYPER_COOLDOWN;
  p.hyperFade = 1;
  bus.emit('hyperspace', { fromX, fromY, toX: bestX, toY: bestY });

  if (risky) {
    p.riskTimer = HYPER_WARN;
    bus.emit('flash', { color: col('danger'), strength: 0.5 });
    bus.emit('shake', { trauma: 0.45 });
    bus.emit('sfx', { name: 'bossWarn', opts: { gain: 0.7 } });
  } else {
    p.invuln = Math.max(p.invuln, 0.5);
  }
  return true;
}

/* ----------------------------------------------------------------------- fuoco */

export function playerFire(world, dt) {
  const p = world.player;
  if (!p) return false;
  if (p.fireCooldown > 0) p.fireCooldown -= dt;
  if (!p.alive || world.over || world.flags.captured || !p.firing) return false;
  if (p.fireCooldown > 0) return false;
  fireVolley(world, p);
  p.fireCooldown += cooldownOf(p);
  if (p.fireCooldown < 0.02) p.fireCooldown = 0.02;
  return true;
}

/* --------------------------------------------------------------- aggiornamento */

export function updatePlayer(world, input, dt) {
  const p = world.player;
  if (!p) return;

  // Timer sempre in corsa, anche da morti: la ricarica dell'iperspazio non si ferma.
  if (p.hyperTimer > 0) p.hyperTimer = Math.max(0, p.hyperTimer - dt);
  if (p.hyperFade > 0) p.hyperFade = Math.max(0, p.hyperFade - dt * 2.4);
  if (p.riskTimer > 0) p.riskTimer = Math.max(0, p.riskTimer - dt);
  if (p.invuln > 0) p.invuln = Math.max(0, p.invuln - dt);
  if (p.rapidTimer > 0) p.rapidTimer = Math.max(0, p.rapidTimer - dt);
  if (p.shield > 0) {
    p.shield = Math.max(0, p.shield - dt);
    p.shieldSpin = wrapValue(p.shieldSpin + dt * 1.9, 0, TAU);
  }
  if (p.weapon.timer > 0) {
    p.weapon.timer -= dt;
    if (p.weapon.timer <= 0) setWeapon(world, 'plasma', 1, 0);
  }

  if (!p.alive) {
    p.deathTimer += dt;
    if (!world.over && p.deathTimer >= RESPAWN_DELAY) respawnPlayer(world);
    return;
  }

  // Catturato dal raggio traente: il controllo passa a enemies.js, qui resta solo lo stato.
  if (world.flags.captured) {
    p.captureSpin = wrapValue(p.captureSpin + dt * 2.4, 0, TAU);
    p.thrustLevel = damp(p.thrustLevel, 0, 9, dt);
    p.firing = false;
    playerFire(world, dt);
    return;
  }
  if (p.captureSpin !== 0) p.captureSpin = 0;

  // --- rotazione: mira assistita se mouse o stick destro stanno guidando ---
  if (input.aimActive) {
    // Con il gamepad aimX/aimY descrivono una direzione rispetto al centro, non un punto.
    const target = input.scheme === 'gamepad'
      ? angleTo(CENTER_X, CENTER_Y, input.aimX, input.aimY)
      : angleTo(p.x, p.y, input.aimX, input.aimY);
    p.angle = approachAngle(p.angle, target, TURN_RATE * AIM_TURN_BOOST * dt);
  } else {
    const turn = clamp(input.turn || 0, -1, 1);
    if (turn !== 0) p.angle = wrapValue(p.angle + turn * TURN_RATE * dt + Math.PI, 0, TAU) - Math.PI;
  }

  // --- spinta ---
  const fwd = clamp(input.thrust || 0, 0, 1);
  const back = clamp(input.reverse || 0, 0, 1);
  const side = clamp(input.strafe || 0, -1, 1);
  const ca = Math.cos(p.angle);
  const sa = Math.sin(p.angle);
  let ax = 0;
  let ay = 0;
  if (fwd > 0) {
    ax += ca * ACCEL * fwd;
    ay += sa * ACCEL * fwd;
  }
  if (back > 0) {
    ax -= ca * ACCEL * REVERSE_K * back;
    ay -= sa * ACCEL * REVERSE_K * back;
  }
  if (side !== 0) {
    ax += -sa * ACCEL * STRAFE_K * side;
    ay += ca * ACCEL * STRAFE_K * side;
  }
  p.vx += ax * dt;
  p.vy += ay * dt;

  // --- attrito, velocita' massima, integrazione, toro ---
  const k = Math.exp(-DRAG * dt);
  p.vx *= k;
  p.vy *= k;
  const sp2 = p.vx * p.vx + p.vy * p.vy;
  if (sp2 > MAX_SPEED * MAX_SPEED) {
    const s = MAX_SPEED / Math.sqrt(sp2);
    p.vx *= s;
    p.vy *= s;
  }
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  wrapPosition(p, world.w, world.h);

  // --- scia di spinta ---
  const want = Math.max(fwd, back * 0.5, Math.abs(side) * 0.45);
  p.thrustLevel = damp(p.thrustLevel, want, 12, dt);
  if (p.thrustLevel > 0.12) {
    p.puffTimer += dt;
    if (p.puffTimer >= PUFF_INTERVAL) {
      p.puffTimer = 0;
      p.puffFlip = !p.puffFlip;
      localToWorld(p, -16, 0, muzzle);
      trailPuff(
        muzzle.x, muzzle.y, p.angle + Math.PI,
        p.puffFlip ? col('thrust') : col('player'),
        p.thrustLevel,
      );
    }
  } else {
    p.puffTimer = 0;
  }

  if (input.hyperspacePressed) hyperspace(world);

  p.firing = !!(input.fire || input.firePressed);
  playerFire(world, dt);
}

/* -------------------------------------------------------------------- disegno */

/** Pennacchio a tre lingue: ciano lunga al centro, due magenta divergenti, nucleo caldo. */
function drawPlume(ctx, p, t) {
  const lv = p.thrustLevel;
  const flick = 0.72 + 0.28 * Math.sin(t * 43.7);
  const len = (14 + 30 * lv) * flick;
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * (0.3 + 0.7 * lv);
  neonLine(ctx, -15, 0, -15 - len, 0, col('player'), 3.4, 22);
  neonLine(ctx, -13, -5, -13 - len * 0.62, -9 - flick * 2.5, col('uiAccent'), 2.2, 16);
  neonLine(ctx, -13, 5, -13 - len * 0.62, 9 + flick * 2.5, col('uiAccent'), 2.2, 16);
  neonDot(ctx, -16, 0, 7 + 5 * lv, col('thrust'), 0.55 + 0.45 * lv);
  ctx.globalAlpha = prev;
}

/** Una replica della nave sul toro: wrapDraw la richiama da una a quattro volte. */
function drawShipAt(px, py) {
  const ctx = dctx;
  const p = dplayer;
  const t = dworld.t;

  ctx.save();
  ctx.globalAlpha = dalpha;
  ctx.translate(px, py);
  ctx.rotate(drot);

  if (p.thrustLevel > 0.02) drawPlume(ctx, p, t);

  // Secondo scafo della nave doppia, agganciato di fianco.
  if (p.wing) {
    ctx.save();
    ctx.translate(0, WING_OFFSET);
    ctx.scale(WING_SCALE, WING_SCALE);
    wingOpts.fill = col('wing');
    neonPath(ctx, HULL, col('wing'), wingOpts);
    neonDot(ctx, 1, 0, 5, col('white'), 0.75);
    ctx.restore();
  }

  hullOpts.fill = dcaptured ? col('captor') : col('player');
  neonPath(ctx, HULL, hullOpts.fill, hullOpts);
  finOpts.fill = col('playerGlow');
  neonPath(ctx, FIN, finOpts.fill, finOpts);
  neonDot(ctx, 2, 0, 8, col('white'), 0.95);

  // Luci di posizione: due tinte diverse che pulsano sfasate.
  const pa = 0.5 + 0.5 * Math.sin(t * 5.2);
  const pb = 0.5 + 0.5 * Math.sin(t * 5.2 + 2.1);
  neonDot(ctx, -8, -9.5, 3.2, col('uiAccent'), 0.3 + 0.7 * pa);
  neonDot(ctx, -8, 9.5, 3.2, col('combo'), 0.3 + 0.7 * pb);

  ctx.restore();

  // Aloni e avvisi restano in coordinate mondo: non ruotano con lo scafo.
  if (p.shield > 0) {
    const fading = p.shield < 1.5 ? 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 16)) : 0.85;
    const r = 25 + Math.sin(t * 3.1) * 1.6;
    shieldOpts.fill = col('shield');
    neonPoly(ctx, px, py, r, 6, p.shieldSpin, col('shield', dalpha * fading), shieldOpts);
    neonPoly(ctx, px, py, r * 0.72, 6, -p.shieldSpin * 0.6, col('shield', dalpha * fading * 0.45), shieldOpts);
  }
  if (p.hyperFade > 0) {
    neonCircle(ctx, px, py, 16 + 44 * p.hyperFade, col('playerGlow', p.hyperFade * 0.8), hyperOpts);
  }
  if (p.riskTimer > 0) {
    const warn = 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * 22));
    neonCircle(ctx, px, py, 30 + Math.sin(t * 9) * 2, col('danger', warn), riskOpts);
  }
  if (dcaptured) {
    neonCircle(ctx, px, py, 27, col('captor', 0.65), captureOpts);
  }
}

export function drawPlayer(ctx, world) {
  const p = world.player;
  if (!p || !p.alive) return;

  dctx = ctx;
  dplayer = p;
  dworld = world;
  dcaptured = !!world.flags.captured;
  drot = dcaptured ? p.angle + p.captureSpin : p.angle;

  // Lampeggio di invulnerabilita': sinusoide morbida, mai sotto il 35% di opacita'.
  let a = 1;
  if (p.invuln > 0) {
    a = BLINK_MIN + (1 - BLINK_MIN) * (0.5 + 0.5 * Math.sin(world.t * BLINK_SPEED));
  }
  if (p.hyperFade > 0) a *= 1 - 0.55 * p.hyperFade;
  dalpha = clamp(a, BLINK_MIN, 1);

  wrapDraw(ctx, p.x, p.y, DRAW_RADIUS, drawShipAt);
}
