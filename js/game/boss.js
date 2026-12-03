// Boss modulare: nucleo pulsante protetto da quattro parti distruttibili (due torrette, due ali),
// tre fasi con pattern di fuoco diversi (ventaglio, spirale a due braccia + mine, raffiche mirate
// + raggio spazzante telegrafato) e sequenza di morte a esplosioni concatenate con slow-mo.
// Dipende da: core/math.js, core/events.js, render/draw.js, render/palette.js, render/particles.js,
// render/renderer.js (solo setSlowMo), render/starfield.js (solo pulseStarfield), game/bullets.js.

import { TAU, VIEW_W, VIEW_H, clamp, lerp, angleTo, approachAngle, Ease } from '../core/math.js';
import { emit } from '../core/events.js';
import { neonPath, neonPoly, neonLine, neonDot } from '../render/draw.js';
import { col, shift, cycle, hueOf } from '../render/palette.js';
import { explosion, shockwave, ring, burst } from '../render/particles.js';
import { setSlowMo } from '../render/renderer.js';
import { pulseStarfield } from '../render/starfield.js';
import { fireEnemyBullet } from './bullets.js';

const PI = Math.PI;

/** Tempi della macchina a stati, in secondi. */
const WARN_TIME = 1.2;
const ENTRY_TIME = 2.0;
const SHIFT_TIME = 1.2;
const DEATH_TIME = 1.6;
const LUNGE_TIME = 1.1;

/** Geometria del volo: entra da sopra lo schermo, non scende mai oltre MAX_Y. */
const ENTRY_Y = -190;
const HOME_Y = 172;
const MAX_Y = 330;
const SWING_AMP = 404;

/** Finche' resta una parte viva il nucleo incassa solo questa frazione del danno. */
const CORE_SHIELDED = 0.35;

/** Raggio spazzante: telegrafo, durata della spazzata, apertura e lunghezza del raggio. */
const BEAM_CHARGE = 0.8;
const BEAM_SWEEP = 1.5;
const BEAM_HALF_ARC = 0.95;
const BEAM_LEN = VIEW_W + VIEW_H;

/** Rotazione di tinta dell'alone per fase: magenta -> viola -> rosso. */
const PHASE_HUE = [0, -50, 28];

const BOSS_NAMES = ['REGINA CROMATICA', 'ARALDO DI VETRO', 'TITANO PRISMATICO', 'ORACOLO NERO'];

/**
 * Parti figlie: posizione relativa al nucleo (coordinate locali non scalate),
 * raggio di collisione e quota di hp rispetto al nucleo.
 */
const PART_LAYOUT = [
  { id: 'turretL', kind: 'turret', side: -1, ox: -96, oy: -26, radius: 26, hpShare: 0.16 },
  { id: 'turretR', kind: 'turret', side: 1, ox: 96, oy: -26, radius: 26, hpShare: 0.16 },
  { id: 'wingL', kind: 'wing', side: -1, ox: -138, oy: 18, radius: 34, hpShare: 0.20 },
  { id: 'wingR', kind: 'wing', side: 1, ox: 138, oy: 18, radius: 34, hpShare: 0.20 },
];

/** Mezzo profilo della silhouette, dal muso alla coda: l'altra meta' e' lo specchio. */
const HULL_PROFILE = [
  { x: 0, y: -66 }, { x: 20, y: -58 }, { x: 38, y: -40 }, { x: 70, y: -36 },
  { x: 98, y: -22 }, { x: 140, y: -10 }, { x: 152, y: 12 }, { x: 120, y: 18 },
  { x: 94, y: 36 }, { x: 58, y: 40 }, { x: 34, y: 56 }, { x: 12, y: 64 }, { x: 0, y: 52 },
];

/** Mascella inferiore: percorso aperto, da sinistra a destra. */
const JAW = [
  { x: -34, y: 36 }, { x: -18, y: 60 }, { x: 0, y: 70 }, { x: 18, y: 60 }, { x: 34, y: 36 },
];

/** Torretta e ala puntano verso +x: la rotazione e lo specchio li orientano. */
const TURRET = [
  { x: -20, y: -15 }, { x: 4, y: -17 }, { x: 26, y: -8 }, { x: 34, y: 0 },
  { x: 26, y: 8 }, { x: 4, y: 17 }, { x: -20, y: 15 },
];
const WING = [
  { x: -22, y: -10 }, { x: 8, y: -28 }, { x: 46, y: -16 }, { x: 58, y: 4 },
  { x: 36, y: 24 }, { x: 2, y: 22 }, { x: -20, y: 10 },
];

/** Chiude il mezzo profilo in un poligono simmetrico completo. */
function buildHull(profile) {
  const pts = [];
  for (let i = 0; i < profile.length; i++) pts.push({ x: profile[i].x, y: profile[i].y });
  for (let i = profile.length - 2; i > 0; i--) pts.push({ x: -profile[i].x, y: profile[i].y });
  return pts;
}

const HULL = buildHull(HULL_PROFILE);

function makeBuf(n) {
  const a = new Array(n);
  for (let i = 0; i < n; i++) a[i] = { x: 0, y: 0 };
  return a;
}

// Buffer riusati a ogni frame: il disegno del boss non alloca nulla.
const hullBuf = makeBuf(HULL.length);
const innerBuf = makeBuf(HULL.length);
const jawBuf = makeBuf(JAW.length);
const partBuf = makeBuf(TURRET.length);
const shieldBuf = makeBuf(7);
const pA = { x: 0, y: 0 };
const pB = { x: 0, y: 0 };
const spot = { x: 0, y: 0 };

/** Porta un punto locale nel mondo applicando scala e rotazione gia' scomposte. */
function place(out, cx, cy, lx, ly, scale, cos, sin) {
  const sx = lx * scale;
  const sy = ly * scale;
  out.x = cx + sx * cos - sy * sin;
  out.y = cy + sx * sin + sy * cos;
  return out;
}

/** Trasforma un'intera forma locale nel buffer indicato; `mirror` ribalta sull'asse verticale. */
function xform(local, buf, cx, cy, scale, rot, mirror) {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  for (let i = 0; i < local.length; i++) {
    place(buf[i], cx, cy, mirror ? -local[i].x : local[i].x, local[i].y, scale, cos, sin);
  }
  return buf;
}

function phaseColor(boss, alpha = 1) {
  return shift('boss', PHASE_HUE[boss.phase - 1], alpha);
}

function bossName(tier) {
  const base = BOSS_NAMES[(tier - 1) % BOSS_NAMES.length];
  const lap = Math.floor((tier - 1) / BOSS_NAMES.length);
  return lap > 0 ? base + ' ' + (lap + 1) : base;
}

/** Spara un colpo nemico attribuito al boss, con la tinta della fase corrente. */
function shoot(world, boss, x, y, angle, speed, kind, damage) {
  fireEnemyBullet(world, {
    x,
    y,
    angle,
    speed: speed * world.difficulty.enemySpeed,
    kind,
    damage,
    hue: (hueOf('boss') + PHASE_HUE[boss.phase - 1] + 360) % 360,
    owner: boss,
  });
}

export function spawnBoss(world, tier) {
  const t = Math.max(1, tier | 0);
  const hpMax = Math.round(160 * (1 + (t - 1) * 0.55) * (world.difficulty.bossHp || 1));
  const parts = new Array(PART_LAYOUT.length);
  for (let i = 0; i < PART_LAYOUT.length; i++) {
    const L = PART_LAYOUT[i];
    const php = Math.max(8, Math.round(hpMax * L.hpShare));
    parts[i] = {
      id: L.id,
      kind: L.kind,
      side: L.side,
      ox: L.ox,
      oy: L.oy,
      radius: L.radius,
      x: VIEW_W * 0.5 + L.ox,
      y: ENTRY_Y + L.oy,
      hp: php,
      hpMax: php,
      alive: true,
      angle: L.kind === 'turret' ? PI * 0.5 : 0,
      hitFlash: 0,
    };
  }

  const boss = {
    tier: t,
    name: bossName(t),
    x: VIEW_W * 0.5,
    y: ENTRY_Y,
    homeY: HOME_Y,
    radius: 52,
    scale: 0.55,
    roll: 0,
    vx: 0,
    hp: hpMax,
    hpMax,
    phase: 1,
    phases: 3,
    parts,
    partsAlive: parts.length,
    state: 'warn',
    stateT: 0,
    invuln: true,
    t: 0,
    hitFlash: 0,
    shieldFlash: 0,
    shiftIndex: 0,
    shiftPop: 0,
    popTimer: 0,
    swing: 0,
    swingSpeed: 0.52,
    sink: 5,
    lungeTimer: 4.0,
    lungeT: 0,
    fireTimer: 1.4,
    burstLeft: 0,
    burstTimer: 0,
    spiralA: 0,
    spiralSpeed: 2.0,
    spiralTimer: 0,
    mineTimer: 1.6,
    beamState: 'idle',
    beamTimer: 3.0,
    beamT: 0,
    beamAngle: PI * 0.5,
    beamFrom: PI * 0.5,
    beamTo: PI * 0.5,
    beamShot: 0,
  };

  world.boss = boss;
  world.flags.bossActive = true;
  emit('sfx', { name: 'bossWarn' });
  emit('boss:spawn', { boss });
  return boss;
}

export function clearBoss(world) {
  world.boss = null;
  world.flags.bossActive = false;
}

export function bossHpRatio(world) {
  const b = world.boss;
  if (!b) return 0;
  return clamp(b.hp / b.hpMax, 0, 1);
}

/** Oscillazione orizzontale sinusoidale con deriva verticale lenta e picchiata laterale. */
function updateMovement(world, boss, dt, speedMul) {
  const prevX = boss.x;
  boss.swing += dt * boss.swingSpeed * speedMul;
  boss.x = VIEW_W * 0.5 + Math.sin(boss.swing) * SWING_AMP;
  boss.homeY = Math.min(MAX_Y, boss.homeY + boss.sink * dt);
  const dip = boss.lungeT > 0
    ? Math.sin((1 - boss.lungeT / LUNGE_TIME) * PI) * 54
    : 0;
  boss.y = Math.min(MAX_Y, boss.homeY + Math.sin(boss.t * 0.8) * 12 + dip);
  boss.vx = (boss.x - prevX) / dt;
  boss.roll = clamp(boss.vx * 0.00042, -0.2, 0.2);
}

/** Aggiorna posizione assoluta, orientamento e lampeggio di ogni parte. */
function updateParts(world, boss, dt) {
  const cos = Math.cos(boss.roll);
  const sin = Math.sin(boss.roll);
  const target = world.player;
  const canAim = !!target && target.dead !== true;
  const flap = Math.sin(boss.t * 1.3) * 0.22;
  for (let i = 0; i < boss.parts.length; i++) {
    const p = boss.parts[i];
    place(p, boss.x, boss.y, p.ox, p.oy, boss.scale, cos, sin);
    if (p.hitFlash > 0) p.hitFlash = Math.max(0, p.hitFlash - dt * 5.4);
    if (!p.alive) continue;
    if (p.kind === 'turret') {
      const want = canAim ? angleTo(p.x, p.y, target.x, target.y) : PI * 0.5;
      p.angle = clamp(approachAngle(p.angle, want, 2.4 * dt), 0.18, PI - 0.18);
    } else {
      p.angle = boss.roll + flap * p.side;
    }
  }
}

/** Ventaglio radiale lento della fase 1. */
function firePhase1(world, boss, dt) {
  boss.fireTimer -= dt * world.difficulty.enemyFire;
  if (boss.fireTimer > 0) return;
  boss.fireTimer = 2.2;
  const base = PI * 0.5 + Math.sin(boss.t * 0.7) * 0.26;
  const n = 9;
  for (let i = 0; i < n; i++) {
    const a = base + (i / (n - 1) - 0.5) * 1.15;
    shoot(world, boss, boss.x, boss.y + 34 * boss.scale, a, 168, 'bolt', 1);
  }
  emit('sfx', { name: 'shootSpread' });
}

/** Picchiata laterale del corpo: accelera l'oscillazione e abbassa la rotta per un istante. */
function updateLunge(world, boss, dt) {
  if (boss.lungeT > 0) {
    boss.lungeT = Math.max(0, boss.lungeT - dt);
    return;
  }
  boss.lungeTimer -= dt;
  if (boss.lungeTimer <= 0) {
    boss.lungeTimer = world.rng.range(4.4, 6.2);
    boss.lungeT = LUNGE_TIME;
    emit('sfx', { name: 'enemyDive' });
  }
}

/** Spirale continua a due braccia, usata nelle fasi 2 e 3 con velocita' diverse. */
function fireSpiral(world, boss, dt, interval, speed) {
  boss.spiralA += dt * boss.spiralSpeed;
  boss.spiralTimer -= dt * world.difficulty.enemyFire;
  if (boss.spiralTimer > 0) return;
  boss.spiralTimer = interval;
  const y = boss.y + 12 * boss.scale;
  shoot(world, boss, boss.x, y, boss.spiralA, speed, 'bolt', 1);
  shoot(world, boss, boss.x, y, boss.spiralA + PI, speed, 'bolt', 1);
}

/** Mine lasciate lungo il percorso della fase 2. */
function fireMines(world, boss, dt) {
  boss.mineTimer -= dt * world.difficulty.enemyFire;
  if (boss.mineTimer > 0) return;
  boss.mineTimer = 1.5;
  shoot(world, boss, boss.x + boss.vx * 0.05, boss.y + 44 * boss.scale, PI * 0.5, 54, 'mine', 1);
  emit('sfx', { name: 'mineBeep' });
}

/** Raffiche di tre colpi mirate al giocatore, fase 3. */
function fireAimedBurst(world, boss, dt) {
  boss.fireTimer -= dt * world.difficulty.enemyFire;
  if (boss.fireTimer <= 0) {
    boss.fireTimer = 1.8;
    boss.burstLeft = 3;
    boss.burstTimer = 0;
  }
  if (boss.burstLeft <= 0) return;
  boss.burstTimer -= dt;
  if (boss.burstTimer > 0) return;
  boss.burstTimer = 0.12;
  boss.burstLeft--;
  const target = world.player;
  const base = target && target.dead !== true
    ? angleTo(boss.x, boss.y, target.x, target.y)
    : PI * 0.5;
  for (let i = -1; i <= 1; i++) {
    shoot(world, boss, boss.x, boss.y + 24 * boss.scale, base + i * 0.16, 296, 'bolt', 1);
  }
  emit('sfx', { name: 'shoot', opts: { pitch: 0.7 } });
}

/** Raggio spazzante: 0.8 s di carica telegrafata, poi 1.5 s di spazzata attraverso l'arena. */
function updateBeam(world, boss, dt) {
  if (boss.beamState === 'idle') {
    boss.beamTimer -= dt;
    if (boss.beamTimer > 0) return;
    const dir = world.rng.sign();
    boss.beamState = 'charge';
    boss.beamT = BEAM_CHARGE;
    boss.beamFrom = PI * 0.5 - dir * BEAM_HALF_ARC;
    boss.beamTo = PI * 0.5 + dir * BEAM_HALF_ARC;
    boss.beamAngle = boss.beamFrom;
    emit('sfx', { name: 'captureBeam' });
    return;
  }

  boss.beamT -= dt;
  if (boss.beamState === 'charge') {
    if (boss.beamT <= 0) {
      boss.beamState = 'fire';
      boss.beamT = BEAM_SWEEP;
      boss.beamShot = 0;
      emit('sfx', { name: 'shootLaser' });
      emit('flash', { color: col('danger'), strength: 0.28 });
    }
    return;
  }

  const k = Ease.inOutSine(1 - boss.beamT / BEAM_SWEEP);
  boss.beamAngle = lerp(boss.beamFrom, boss.beamTo, k);
  boss.beamShot -= dt;
  if (boss.beamShot <= 0) {
    boss.beamShot = 0.05;
    shoot(world, boss, boss.x, boss.y + 20 * boss.scale, boss.beamAngle, 1180, 'beam', 1);
    emit('shake', { trauma: 0.035 });
  }
  if (boss.beamT <= 0) {
    boss.beamState = 'idle';
    boss.beamTimer = 5.4;
  }
}

/** Sceglie il punto della prossima esplosione del cambio fase: prima le parti gia' distrutte. */
function shiftSpot(world, boss) {
  const parts = boss.parts;
  for (let k = 0; k < parts.length; k++) {
    boss.shiftIndex = (boss.shiftIndex + 1) % parts.length;
    const p = parts[boss.shiftIndex];
    if (!p.alive) {
      spot.x = p.x + world.rng.range(-18, 18);
      spot.y = p.y + world.rng.range(-18, 18);
      return spot;
    }
  }
  const a = world.rng.angle();
  spot.x = boss.x + Math.cos(a) * 104 * boss.scale;
  spot.y = boss.y + Math.sin(a) * 58 * boss.scale;
  return spot;
}

/** Stacca la prossima parte ancora intera; esaurite, esplode a caso sullo scafo. */
function deathSpot(world, boss) {
  const parts = boss.parts;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.alive) {
      p.alive = false;
      p.hp = 0;
      boss.partsAlive = Math.max(0, boss.partsAlive - 1);
      spot.x = p.x;
      spot.y = p.y;
      return spot;
    }
  }
  const a = world.rng.angle();
  const r = world.rng.range(0, 96) * boss.scale;
  spot.x = boss.x + Math.cos(a) * r;
  spot.y = boss.y + Math.sin(a) * r * 0.6;
  return spot;
}

/** Pausa di invulnerabilita' fra una fase e l'altra, con azzeramento dei pattern. */
function enterPhase(world, boss, next) {
  boss.phase = next;
  boss.state = 'shift';
  boss.stateT = SHIFT_TIME;
  boss.invuln = true;
  boss.shiftPop = 0;
  boss.fireTimer = 0.9;
  boss.spiralTimer = 0;
  boss.mineTimer = 1.2;
  boss.burstLeft = 0;
  boss.beamState = 'idle';
  boss.beamTimer = 1.8;
  boss.spiralSpeed = next === 3 ? 3.5 : 2.1;
  boss.swingSpeed = 0.52 + (next - 1) * 0.16;
  emit('boss:phase', { boss, phase: next });
  emit('sfx', { name: 'bossPhase' });
  emit('flash', { color: phaseColor(boss), strength: 0.45 });
  emit('shake', { trauma: 0.5 });
  shockwave(boss.x, boss.y, phaseColor(boss), 260, 0.6);
  // Onda radiale sullo sfondo: intensita' media al cambio di fase.
  pulseStarfield(0.5);
}

function startDeath(world, boss) {
  boss.state = 'dying';
  boss.stateT = 0;
  boss.popTimer = 0;
  boss.hp = 0;
  boss.invuln = true;
  boss.beamState = 'idle';
  setSlowMo(0.3, DEATH_TIME);
  emit('sfx', { name: 'bossDeath' });
  emit('shake', { trauma: 0.6 });
  emit('flash', { color: phaseColor(boss), strength: 0.5 });
}

/** Esplosioni a catena sulle parti, poi sul nucleo; shake crescente e morte finale. */
function updateDeath(world, boss, dt) {
  boss.stateT += dt;
  const k = clamp(boss.stateT / DEATH_TIME, 0, 1);
  boss.popTimer -= dt;
  if (boss.popTimer <= 0) {
    boss.popTimer = 0.18 - 0.08 * k;
    const s = deathSpot(world, boss);
    explosion(s.x, s.y, phaseColor(boss), 0.8 + 0.9 * k);
    emit('shake', { trauma: 0.1 + 0.3 * k });
    emit('sfx', { name: k > 0.6 ? 'explodeMed' : 'explodeSmall' });
  }
  if (boss.stateT < DEATH_TIME) return;

  const x = boss.x;
  const y = boss.y;
  explosion(x, y, col('bossCore'), 2.4);
  shockwave(x, y, col('white'), 440, 0.9);
  // Esplosione finale: onda radiale a piena intensita'.
  pulseStarfield(1);
  ring(x, y, phaseColor(boss), 34, 320, 0.7, 5);
  emit('flash', { color: col('white'), strength: 0.9 });
  emit('shake', { trauma: 1 });
  emit('sfx', { name: 'explodeBig' });
  emit('boss:dead', { boss, x, y });
  world.boss = null;
  world.flags.bossActive = false;
}

export function updateBoss(world, dt) {
  const boss = world.boss;
  if (!boss) return;
  boss.t += dt;
  if (boss.hitFlash > 0) boss.hitFlash = Math.max(0, boss.hitFlash - dt * 5);
  if (boss.shieldFlash > 0) boss.shieldFlash = Math.max(0, boss.shieldFlash - dt * 3.2);

  if (boss.state === 'warn') {
    boss.stateT += dt;
    boss.scale = 0.55;
    updateParts(world, boss, dt);
    if (boss.stateT >= WARN_TIME) {
      boss.state = 'entry';
      boss.stateT = 0;
    }
    return;
  }

  if (boss.state === 'entry') {
    boss.stateT += dt;
    const t = clamp(boss.stateT / ENTRY_TIME, 0, 1);
    boss.x = VIEW_W * 0.5;
    boss.y = Math.min(MAX_Y, lerp(ENTRY_Y, boss.homeY, Ease.outElastic(t)));
    boss.scale = lerp(0.55, 1, Ease.outCubic(t));
    boss.roll = 0;
    updateParts(world, boss, dt);
    if (t >= 1) {
      boss.state = 'fight';
      boss.stateT = 0;
      boss.invuln = false;
      emit('shake', { trauma: 0.35 });
      shockwave(boss.x, boss.y, phaseColor(boss), 220, 0.5);
    }
    return;
  }

  if (boss.state === 'shift') {
    boss.stateT -= dt;
    boss.scale = 1;
    updateMovement(world, boss, dt, 0.35);
    updateParts(world, boss, dt);
    boss.shiftPop -= dt;
    if (boss.shiftPop <= 0) {
      boss.shiftPop = 0.2;
      const s = shiftSpot(world, boss);
      explosion(s.x, s.y, phaseColor(boss), 0.85);
      emit('sfx', { name: 'explodeSmall' });
      emit('shake', { trauma: 0.12 });
    }
    if (boss.stateT <= 0) {
      boss.state = 'fight';
      boss.stateT = 0;
      boss.invuln = false;
    }
    return;
  }

  if (boss.state === 'dying') {
    boss.scale = 1 - 0.06 * Math.sin(boss.stateT * 9);
    updateMovement(world, boss, dt, 0.2);
    updateParts(world, boss, dt);
    updateDeath(world, boss, dt);
    return;
  }

  // Stato 'fight': movimento, pattern della fase, controllo delle soglie.
  boss.scale = 1;
  updateLunge(world, boss, dt);
  updateMovement(world, boss, dt, boss.lungeT > 0 ? 3.2 : 1);
  updateParts(world, boss, dt);

  if (boss.phase === 1) {
    firePhase1(world, boss, dt);
  } else if (boss.phase === 2) {
    fireSpiral(world, boss, dt, 0.1, 196);
    fireMines(world, boss, dt);
  } else {
    fireSpiral(world, boss, dt, 0.07, 224);
    fireAimedBurst(world, boss, dt);
    updateBeam(world, boss, dt);
  }

  const ratio = boss.hp / boss.hpMax;
  const want = ratio > 0.66 ? 1 : (ratio > 0.33 ? 2 : 3);
  if (want > boss.phase) enterPhase(world, boss, boss.phase + 1);
}

/** Cerca la parte viva piu' vicina al punto d'impatto; null se il colpo va sul nucleo. */
function partAt(boss, x, y) {
  let best = null;
  let bestD = Infinity;
  for (let i = 0; i < boss.parts.length; i++) {
    const p = boss.parts[i];
    if (!p.alive) continue;
    const dx = x - p.x;
    const dy = y - p.y;
    const d = dx * dx + dy * dy;
    const r = p.radius * 1.3;
    if (d < r * r && d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

export function damageBoss(world, amount, x, y, part = null) {
  const boss = world.boss;
  if (!boss || boss.state === 'dying' || !(amount > 0)) return 0;
  if (boss.invuln) {
    emit('sfx', { name: 'metalHit', opts: { gain: 0.5 } });
    boss.shieldFlash = 1;
    return 0;
  }

  const hx = typeof x === 'number' ? x : boss.x;
  const hy = typeof y === 'number' ? y : boss.y;
  const target = part && part.alive ? part : partAt(boss, hx, hy);

  if (target) {
    target.hp -= amount;
    target.hitFlash = 1;
    burst(hx, hy, 5, phaseColor(boss), { speed: 160, spread: 1.6, life: 0.28, size: 2 });
    if (target.hp <= 0) {
      target.hp = 0;
      target.alive = false;
      boss.partsAlive = Math.max(0, boss.partsAlive - 1);
      explosion(target.x, target.y, col('boss'), 1.3);
      emit('sfx', { name: 'explodeMed' });
      emit('shake', { trauma: 0.32 });
      emit('flash', { color: phaseColor(boss), strength: 0.2 });
    } else {
      emit('sfx', { name: 'bossHit' });
    }
    return amount;
  }

  const applied = boss.partsAlive > 0 ? amount * CORE_SHIELDED : amount;
  boss.hp = Math.max(0, boss.hp - applied);
  boss.hitFlash = 1;
  if (boss.partsAlive > 0) boss.shieldFlash = 1;
  burst(hx, hy, 6, col('bossCore'), { speed: 190, spread: 1.9, life: 0.3, size: 2 });
  emit('sfx', { name: boss.partsAlive > 0 ? 'metalHit' : 'bossHit' });
  if (boss.hp <= 0) startDeath(world, boss);
  return applied;
}

/** Avviso prima dell'ingresso: sagoma fantasma e cuspidi che convergono sul punto di discesa. */
function drawWarning(ctx, boss) {
  const k = clamp(boss.stateT / WARN_TIME, 0, 1);
  const pulse = 0.35 + 0.35 * Math.sin(boss.t * 13);
  const cx = VIEW_W * 0.5;
  const cy = 104;
  const warn = col('danger', 0.55 * pulse + 0.2);
  xform(HULL, hullBuf, cx, cy, 0.5 + 0.1 * k, 0, false);
  neonPath(ctx, hullBuf, col('boss', 0.25 + 0.35 * k), { width: 1.6, glow: 10, close: true });
  const span = lerp(260, 90, k);
  neonLine(ctx, cx - span, 28, cx - span * 0.45, 70, warn, 3, 16);
  neonLine(ctx, cx + span, 28, cx + span * 0.45, 70, warn, 3, 16);
  neonLine(ctx, cx - span * 0.45, 70, cx, 52, warn, 3, 16);
  neonLine(ctx, cx + span * 0.45, 70, cx, 52, warn, 3, 16);
  neonDot(ctx, cx, cy, 70, col('boss'), 0.25 + 0.4 * k);
}

/** Scudo poligonale del nucleo: un settore per ogni parte ancora viva. */
function drawShield(ctx, boss) {
  const r = 74 * boss.scale;
  const rot = boss.t * 0.55;
  const span = (TAU / 4) * 0.84;
  const base = 0.3 + 0.45 * boss.shieldFlash;
  for (let i = 0; i < boss.parts.length; i++) {
    if (!boss.parts[i].alive) continue;
    const a0 = rot + i * (TAU / 4) - span * 0.5;
    for (let j = 0; j < 7; j++) {
      const a = a0 + span * (j / 6);
      shieldBuf[j].x = boss.x + Math.cos(a) * r;
      shieldBuf[j].y = boss.y + Math.sin(a) * r;
    }
    neonPath(ctx, shieldBuf, col('shield', base), { width: 2.4, glow: 14 });
  }
}

function drawPart(ctx, boss, p) {
  const shape = p.kind === 'turret' ? TURRET : WING;
  const mirror = p.kind === 'wing' && p.side < 0;
  if (!p.alive) {
    // Moncone fumante al posto della parte staccata.
    const cos = Math.cos(boss.roll);
    const sin = Math.sin(boss.roll);
    const dim = col('uiDim', 0.85);
    place(pA, boss.x, boss.y, p.ox * 0.72, p.oy * 0.86, boss.scale, cos, sin);
    place(pB, boss.x, boss.y, p.ox * 0.94, p.oy, boss.scale, cos, sin);
    neonLine(ctx, pA.x, pA.y, pB.x, pB.y, dim, 3, 6);
    neonDot(ctx, pB.x, pB.y, 12, col('asteroidHot'), 0.25 + 0.2 * Math.sin(boss.t * 9 + p.ox));
    return;
  }
  const hot = p.hitFlash > 0.3;
  const color = hot ? col('white') : (p.kind === 'turret' ? col('boss') : phaseColor(boss));
  xform(shape, partBuf, p.x, p.y, boss.scale, p.angle, mirror);
  neonPath(ctx, partBuf, color, {
    width: 2.4 + p.hitFlash * 1.6,
    glow: 14 + p.hitFlash * 14,
    close: true,
    fill: phaseColor(boss),
    fillAlpha: 0.12,
  });
  const hpk = p.hp / p.hpMax;
  if (hpk < 0.999) {
    // Tacca di vita della parte: segmento che si accorcia sotto di essa.
    const w = p.radius * boss.scale;
    const y = p.y + (p.radius + 11) * boss.scale;
    neonLine(ctx, p.x - w, y, p.x - w + 2 * w * hpk, y, col('danger', 0.8), 2.4, 8);
  }
}

/** Raggio spazzante: linea sottile che si carica, poi fascio pieno a tre strati. */
function drawBeam(ctx, boss) {
  if (boss.beamState === 'idle') return;
  const ox = boss.x;
  const oy = boss.y + 20 * boss.scale;
  const ex = ox + Math.cos(boss.beamAngle) * BEAM_LEN;
  const ey = oy + Math.sin(boss.beamAngle) * BEAM_LEN;
  if (boss.beamState === 'charge') {
    const k = 1 - boss.beamT / BEAM_CHARGE;
    const a = 0.3 + 0.5 * k * (0.6 + 0.4 * Math.sin(boss.t * 24));
    neonLine(ctx, ox, oy, ex, ey, col('danger', a), 1 + 2.6 * k, 10 + 14 * k);
    neonDot(ctx, ox, oy, 18 + 26 * k, col('danger'), 0.4 + 0.5 * k);
    return;
  }
  const flick = 0.82 + 0.18 * Math.sin(boss.t * 31);
  neonLine(ctx, ox, oy, ex, ey, phaseColor(boss, 0.3 * flick), 30, 34);
  neonLine(ctx, ox, oy, ex, ey, col('danger', 0.75 * flick), 13, 26);
  neonLine(ctx, ox, oy, ex, ey, col('white', 0.95), 4, 20);
  neonDot(ctx, ox, oy, 56, col('white'), 0.75 * flick);
}

export function drawBoss(ctx, world) {
  const boss = world.boss;
  if (!boss) return;
  if (boss.state === 'warn') {
    drawWarning(ctx, boss);
    return;
  }

  const s = boss.scale;
  const halo = phaseColor(boss);
  const pulse = 0.5 + 0.18 * Math.sin(boss.t * 2.6) + 0.3 * boss.hitFlash;
  neonDot(ctx, boss.x, boss.y, 160 * s, halo, pulse);

  for (let i = 0; i < boss.parts.length; i++) {
    if (boss.parts[i].kind === 'wing') drawPart(ctx, boss, boss.parts[i]);
  }

  const hullColor = boss.hitFlash > 0.45 ? col('white') : col('boss');
  xform(HULL, hullBuf, boss.x, boss.y, s, boss.roll, false);
  neonPath(ctx, hullBuf, hullColor, {
    width: 3 + boss.hitFlash,
    glow: 22,
    close: true,
    fill: halo,
    fillAlpha: 0.1,
  });
  xform(HULL, innerBuf, boss.x, boss.y, s * 0.58, boss.roll, false);
  neonPath(ctx, innerBuf, halo, { width: 1.6, glow: 12, close: true });
  xform(JAW, jawBuf, boss.x, boss.y, s, boss.roll, false);
  neonPath(ctx, jawBuf, col('bossCore'), { width: 2.4, glow: 14 });

  // Antenne: due stilo che escono dal muso e danno la lettura "creatura meccanica".
  const cos = Math.cos(boss.roll);
  const sin = Math.sin(boss.roll);
  const ant = shift('boss', PHASE_HUE[boss.phase - 1] + 14, 0.9);
  place(pA, boss.x, boss.y, -16, -56, s, cos, sin);
  place(pB, boss.x, boss.y, -42, -100, s, cos, sin);
  neonLine(ctx, pA.x, pA.y, pB.x, pB.y, ant, 2, 12);
  neonDot(ctx, pB.x, pB.y, 9, ant, 0.7);
  place(pA, boss.x, boss.y, 16, -56, s, cos, sin);
  place(pB, boss.x, boss.y, 42, -100, s, cos, sin);
  neonLine(ctx, pA.x, pA.y, pB.x, pB.y, ant, 2, 12);
  neonDot(ctx, pB.x, pB.y, 9, ant, 0.7);

  for (let i = 0; i < boss.parts.length; i++) {
    if (boss.parts[i].kind === 'turret') drawPart(ctx, boss, boss.parts[i]);
  }

  // Nucleo: tre anelli poligonali che ruotano in direzioni alternate.
  const spin = boss.t * 1.05;
  neonPoly(ctx, boss.x, boss.y, 44 * s, 8, spin, col('bossCore'), { width: 2.2, glow: 16 });
  neonPoly(ctx, boss.x, boss.y, 31 * s, 6, -spin * 1.6, halo, { width: 2, glow: 14 });
  const beat = 1 + 0.09 * Math.sin(boss.t * 5.2);
  neonPoly(ctx, boss.x, boss.y, 20 * s * beat, 3, spin * 2.3,
    cycle(hueOf('bossCore'), boss.t * 1.4, 70), { width: 2.4, glow: 18 });
  neonDot(ctx, boss.x, boss.y, 36 * s, col('bossCore'), 0.8 * beat + 0.25 * boss.hitFlash);

  if (boss.partsAlive > 0) drawShield(ctx, boss);
  drawBeam(ctx, boss);
}
