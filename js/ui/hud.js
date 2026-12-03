// HUD in DOM dentro #hud-root: punteggio a odometro, barra combo, ondata, vite e bombe, slot
// arma, ricarica iperspazio, barra del boss, avvisi contestuali e banner d'ondata.
// Tocca il DOM solo quando un valore cambia davvero: niente letture di layout nel ciclo.
// Dipende da: core/events.js, core/math.js, core/storage.js, game/boss.js, game/powerups.js,
// game/formation.js, render/renderer.js e css/hud.css.

import { bus } from '../core/events.js';
import { clamp } from '../core/math.js';
import { loadSettings } from '../core/storage.js';
import { bossHpRatio } from '../game/boss.js';
import { powerupLabel } from '../game/powerups.js';
import { formationProgress } from '../game/formation.js';
import { getPerf } from '../render/renderer.js';

/** Durata del rullo di una cifra dell'odometro, in secondi. */
const ROLL_TIME = 0.3;
/** Tempo di decadimento della combo dichiarato dal contratto (scoring.js). */
const COMBO_DECAY = 2.6;
/** Ricarica dell'iperspazio dichiarata dal contratto (player.js). */
const HYPER_COOLDOWN = 8;
/** Rischio di rientro sopra un ostacolo: va mostrato, non lasciato silenzioso. */
const HYPER_RISK = '12%';
/** Coda di uscita del banner: sotto questa soglia parte l'animazione di uscita. */
const BANNER_OUT = 0.45;
/** Quanto deve essere scesa la formazione perché scatti l'avviso di invasione. */
const INVASION_AT = 0.78;
/** Cifre minime sempre visibili nell'odometro. */
const MIN_DIGITS = 6;

const DIGIT_CHARS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const ROMAN = ['I', 'II', 'III'];
const BOSS_NAMES = ['NUCLEO CREMISI', 'ARALDO VIOLA', 'REGINA PRISMA', 'TITANO AMBRA', 'ECLISSI NERA'];
const WEAPON_LABELS = {
  plasma: 'PLASMA', spread: 'VENTAGLIO', laser: 'LASER', homing: 'CERCATORI', wave: 'ONDA',
};
const SHIP_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
  '<path d="M12 2.4 L20.8 20.6 L12 16.2 L3.2 20.6 Z"/></svg>';

/** Stringhe di trasformazione precalcolate: evita allocazioni mentre le barre scorrono. */
const SCALE_X = new Array(101);
for (let i = 0; i <= 100; i++) SCALE_X[i] = 'scaleX(' + (i / 100) + ')';

// --- nodi del documento -----------------------------------------------------
let root = null;
let scoreBox = null;
let scoreOdo = null;
let scoreSr = null;
let comboBox = null;
let comboMultEl = null;
let comboFillEl = null;
let waveNumEl = null;
let waveNameEl = null;
let livesBox = null;
let bombsBox = null;
let weaponBox = null;
let weaponNameEl = null;
let weaponLvlEl = null;
let weaponFillEl = null;
let hyperBox = null;
let hyperStateEl = null;
let hyperFillEl = null;
let bossBox = null;
let bossNameEl = null;
let bossFillEl = null;
let alertInvasion = null;
let alertLast = null;
let bannerBox = null;
let bannerTitleEl = null;
let bannerSubEl = null;
let fpsEl = null;

const digits = [];
const bossPips = [];
const lifeIcons = [];
const bombIcons = [];
/** Classi temporanee attive: {el, cls, t}. */
const pulses = [];
/** Icone in uscita in attesa di essere rimosse: {el, t}. */
const fading = [];

// --- stato memorizzato ------------------------------------------------------
let built = false;
let visible = true;
let reduced = false;
let fpsOn = false;

let lastScore = -1;
let srDirty = false;
let srTimer = 0;
let lastMult = -1;
let comboOnShown = null;
let lastComboQ = -1;
let lastWave = -1;
let lastWaveName = null;
let livesShown = -1;
let bombsShown = -1;
let lastWeaponKey = '';
let shownWeaponType = 'plasma';
let permanentShown = null;
let weaponMax = 0;
let weaponTimer = 0;
let lastWeaponQ = -1;
let hyperTimer = 0;
let lastHyperQ = -1;
let hyperReadyShown = null;
let bossVisible = false;
let bossPhaseShown = 0;
let lastBossQ = -1;
let invasionOn = false;
let lastLifeOn = false;
let lastFps = -1;
let fpsTimer = 0;
let bannerTimer = 0;
let bannerPhase = 'idle';

// --- utilità interne --------------------------------------------------------

function make(tag, cls, parent) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (parent) parent.appendChild(node);
  return node;
}

function pad2(n) {
  return n < 10 ? '0' + n : '' + n;
}

/** Etichetta italiana dell'arma: i tipi base stanno qui, gli altri arrivano dai potenziamenti. */
function weaponLabel(type) {
  if (!type) return WEAPON_LABELS.plasma;
  const own = WEAPON_LABELS[type];
  if (own) return own;
  const label = powerupLabel(type);
  return label ? String(label).toUpperCase() : String(type).toUpperCase();
}

/** Aggiunge una classe temporanea; se è già attiva ne prolunga soltanto la durata. */
function pulse(el, cls, seconds) {
  for (let i = 0; i < pulses.length; i++) {
    if (pulses[i].el === el && pulses[i].cls === cls) {
      pulses[i].t = seconds;
      return;
    }
  }
  el.classList.add(cls);
  pulses.push({ el, cls, t: seconds });
}

function tickPulses(dt) {
  for (let i = pulses.length - 1; i >= 0; i--) {
    const p = pulses[i];
    p.t -= dt;
    if (p.t <= 0) {
      p.el.classList.remove(p.cls);
      pulses.splice(i, 1);
    }
  }
}

function tickFading(dt) {
  for (let i = fading.length - 1; i >= 0; i--) {
    const f = fading[i];
    f.t -= dt;
    if (f.t <= 0) {
      f.el.remove();
      fading.splice(i, 1);
    }
  }
}

// --- odometro del punteggio -------------------------------------------------

function makeSlot() {
  const el = make('span', 'odo__d', scoreOdo);
  const cur = make('span', 'odo__cur', el);
  const next = make('span', 'odo__next', el);
  cur.textContent = DIGIT_CHARS[0];
  next.textContent = DIGIT_CHARS[0];
  return { el, cur, next, value: 0, lead: false, t: 0, flip: false };
}

function resizeOdometer(n) {
  while (digits.length < n) digits.push(makeSlot());
  while (digits.length > n) digits.pop().el.remove();
}

/** Chiude il rullo: la cifra entrante diventa quella visibile e le classi spariscono. */
function finishSlot(slot) {
  slot.cur.textContent = slot.next.textContent;
  slot.el.classList.remove('is-roll-a');
  slot.el.classList.remove('is-roll-b');
  slot.t = 0;
}

function tickOdometer(dt) {
  for (let i = 0; i < digits.length; i++) {
    const slot = digits[i];
    if (slot.t > 0) {
      slot.t -= dt;
      if (slot.t <= 0) finishSlot(slot);
    }
  }
}

function setOdometer(value, instant) {
  const text = String(Math.max(0, Math.floor(value)));
  const needed = text.length > MIN_DIGITS ? text.length : MIN_DIGITS;
  if (digits.length !== needed) resizeOdometer(needed);
  const pad = needed - text.length;
  for (let i = 0; i < needed; i++) {
    const slot = digits[i];
    const isLead = i < pad;
    if (slot.lead !== isLead) {
      slot.el.classList.toggle('is-lead', isLead);
      slot.lead = isLead;
    }
    const d = isLead ? 0 : text.charCodeAt(i - pad) - 48;
    if (slot.value === d) continue;
    slot.value = d;
    if (instant || reduced) {
      if (slot.t > 0) finishSlot(slot);
      slot.cur.textContent = DIGIT_CHARS[d];
      continue;
    }
    if (slot.t > 0) finishSlot(slot);
    slot.next.textContent = DIGIT_CHARS[d];
    slot.flip = !slot.flip;
    slot.el.classList.add(slot.flip ? 'is-roll-a' : 'is-roll-b');
    slot.t = ROLL_TIME;
  }
}

// --- vite e bombe -----------------------------------------------------------

function makeShipIcon() {
  const span = document.createElement('span');
  span.className = 'hud-life';
  span.innerHTML = SHIP_SVG;
  return span;
}

function syncLives(n) {
  while (lifeIcons.length < n) {
    const icon = makeShipIcon();
    if (!reduced) icon.classList.add('is-born');
    livesBox.appendChild(icon);
    lifeIcons.push(icon);
  }
  while (lifeIcons.length > n) {
    const icon = lifeIcons.pop();
    if (reduced) {
      icon.remove();
    } else {
      icon.classList.remove('is-born');
      icon.classList.add('is-lost');
      fading.push({ el: icon, t: 0.55 });
    }
  }
}

function syncBombs(n) {
  while (bombIcons.length < n) {
    const pill = make('span', 'hud-bomb', bombsBox);
    if (!reduced) pill.classList.add('is-born');
    bombIcons.push(pill);
  }
  while (bombIcons.length > n) bombIcons.pop().remove();
}

// --- arma, iperspazio, boss -------------------------------------------------

function setWeapon(type, level, timer) {
  const lvl = clamp(Math.round(level) || 1, 1, 3);
  weaponMax = timer > 0 ? timer : 0;
  weaponTimer = weaponMax;
  shownWeaponType = type || 'plasma';
  lastWeaponQ = -1;
  const key = type + '|' + lvl;
  if (key !== lastWeaponKey) {
    weaponNameEl.textContent = weaponLabel(type);
    weaponLvlEl.textContent = ROMAN[lvl - 1];
    lastWeaponKey = key;
  }
  const permanent = weaponMax <= 0;
  if (permanent !== permanentShown) {
    weaponBox.classList.toggle('is-permanent', permanent);
    permanentShown = permanent;
  }
}

/** Le tacche restanti: fase 1 le mostra tutte e tre, fase 3 soltanto l'ultima. */
function setBossPhase(phase) {
  const ph = clamp(Math.round(phase) || 1, 1, 3);
  if (ph === bossPhaseShown) return;
  bossPhaseShown = ph;
  const lit = 4 - ph;
  for (let i = 0; i < bossPips.length; i++) bossPips[i].classList.toggle('is-on', i < lit);
}

// --- gestori degli eventi ---------------------------------------------------

function onScoreAdd() {
  pulse(scoreBox, 'is-bump', 0.26);
}

function onComboUp() {
  pulse(comboBox, 'is-bump', 0.26);
}

function onComboReset() {
  pulse(comboBox, 'is-break', 0.4);
}

function onLivesChange() {
  pulse(livesBox, 'is-bump', 0.32);
}

function onExtraLife() {
  pulse(livesBox, 'is-extra', 0.9);
  hudBanner('VITA EXTRA', 'NAVE DI RISERVA PRONTA', 1.6);
}

function onWeaponChange(p) {
  setWeapon(p && p.type ? p.type : 'plasma', p ? p.level : 1, p && typeof p.timer === 'number' ? p.timer : 0);
  pulse(weaponBox, 'is-bump', 0.32);
}

function onHyperspace() {
  hyperTimer = HYPER_COOLDOWN;
}

function onHitPlayer() {
  pulse(root, 'is-hit', 0.45);
}

function onWaveStart(p) {
  const n = p && p.n ? p.n : 1;
  hudBanner('ONDATA ' + pad2(n), p && p.name ? p.name : '', 2.2);
}

function onBossSpawn(p) {
  const boss = p ? p.boss : null;
  const tier = boss && typeof boss.tier === 'number' ? boss.tier : 1;
  const name = boss && typeof boss.name === 'string' && boss.name
    ? boss.name
    : BOSS_NAMES[(Math.max(1, Math.round(tier)) - 1) % BOSS_NAMES.length];
  bossNameEl.textContent = String(name).toUpperCase();
  bossPhaseShown = 0;
  setBossPhase(1);
  lastBossQ = 100;
  bossFillEl.style.transform = SCALE_X[100];
  bossBox.hidden = false;
  bossVisible = true;
}

function onBossPhase(p) {
  setBossPhase(p ? p.phase : 1);
  pulse(bossBox, 'is-phase', 0.5);
}

function onBossDead() {
  bossVisible = false;
  bossBox.hidden = true;
  lastBossQ = -1;
}

// --- costruzione del markup -------------------------------------------------

function build() {
  const host = document.getElementById('hud-root');
  if (!host) return false;

  root = make('div', 'hud', host);
  root.setAttribute('aria-live', 'off');

  // Alto a sinistra: punteggio e combo.
  const zoneTL = make('div', 'hud__zone hud__zone--tl', root);
  scoreBox = make('div', 'hud-score', zoneTL);
  const scoreLabel = make('span', 'hud-score__label', scoreBox);
  scoreLabel.textContent = 'PUNTEGGIO';
  scoreLabel.setAttribute('aria-hidden', 'true');
  scoreOdo = make('div', 'odo', scoreBox);
  scoreOdo.setAttribute('aria-hidden', 'true');
  scoreSr = make('span', 'sr-only', scoreBox);
  scoreSr.setAttribute('aria-live', 'polite');
  scoreSr.textContent = 'Punteggio 0';

  comboBox = make('div', 'hud-combo is-idle', zoneTL);
  comboBox.setAttribute('aria-hidden', 'true');
  comboMultEl = make('span', 'hud-combo__mult', comboBox);
  comboMultEl.textContent = 'x1';
  const comboTrack = make('div', 'hud-combo__track', comboBox);
  comboFillEl = make('i', 'hud-combo__fill', comboTrack);

  // Alto al centro: ondata, barra del boss e avvisi.
  const zoneTC = make('div', 'hud__zone hud__zone--tc', root);
  zoneTC.setAttribute('aria-hidden', 'true');
  const waveBox = make('div', 'hud-wave', zoneTC);
  waveNumEl = make('span', 'hud-wave__n', waveBox);
  waveNumEl.textContent = 'ONDATA 01';
  waveNameEl = make('span', 'hud-wave__name', waveBox);

  bossBox = make('div', 'hud-boss', zoneTC);
  bossBox.hidden = true;
  const bossHead = make('div', 'hud-boss__head', bossBox);
  bossNameEl = make('span', 'hud-boss__name', bossHead);
  const bossPhases = make('div', 'hud-boss__phases', bossHead);
  for (let i = 0; i < 3; i++) bossPips.push(make('i', 'hud-boss__pip', bossPhases));
  const bossTrack = make('div', 'hud-boss__track', bossBox);
  bossFillEl = make('i', 'hud-boss__fill', bossTrack);

  alertInvasion = make('div', 'hud-alert hud-alert--danger', zoneTC);
  alertInvasion.textContent = 'INVASIONE IMMINENTE';
  alertInvasion.hidden = true;
  alertLast = make('div', 'hud-alert hud-alert--warn', zoneTC);
  alertLast.textContent = 'ULTIMA NAVE';
  alertLast.hidden = true;

  // Alto a destra: vite e bombe.
  const zoneTR = make('div', 'hud__zone hud__zone--tr', root);
  zoneTR.setAttribute('aria-hidden', 'true');
  const livesRow = make('div', 'hud-row', zoneTR);
  make('span', 'hud-row__label', livesRow).textContent = 'VITE';
  livesBox = make('div', 'hud-lives', livesRow);
  const bombsRow = make('div', 'hud-row', zoneTR);
  make('span', 'hud-row__label', bombsRow).textContent = 'BOMBE';
  bombsBox = make('div', 'hud-bombs', bombsRow);

  // In basso a sinistra: arma e iperspazio.
  const zoneBL = make('div', 'hud__zone hud__zone--bl', root);
  zoneBL.setAttribute('aria-hidden', 'true');
  weaponBox = make('div', 'hud-weapon', zoneBL);
  const weaponHead = make('div', 'hud-weapon__head', weaponBox);
  weaponNameEl = make('span', 'hud-weapon__name', weaponHead);
  weaponLvlEl = make('span', 'hud-weapon__lvl', weaponHead);
  const weaponTrack = make('div', 'hud-weapon__track', weaponBox);
  weaponFillEl = make('i', 'hud-weapon__fill', weaponTrack);

  hyperBox = make('div', 'hud-hyper', zoneBL);
  const hyperHead = make('div', 'hud-hyper__head', hyperBox);
  make('span', 'hud-hyper__name', hyperHead).textContent = 'IPERSPAZIO';
  hyperStateEl = make('span', 'hud-hyper__state', hyperHead);
  const hyperTrack = make('div', 'hud-hyper__track', hyperBox);
  hyperFillEl = make('i', 'hud-hyper__fill', hyperTrack);

  // Centro schermo: banner d'ondata.
  bannerBox = make('div', 'hud-banner', root);
  bannerBox.hidden = true;
  bannerBox.setAttribute('aria-live', 'polite');
  bannerTitleEl = make('span', 'hud-banner__title', bannerBox);
  bannerSubEl = make('span', 'hud-banner__sub', bannerBox);

  fpsEl = make('div', 'hud-fps', root);
  fpsEl.setAttribute('aria-hidden', 'true');
  fpsEl.hidden = true;

  return true;
}

function subscribe() {
  bus.on('score:add', onScoreAdd);
  bus.on('combo:up', onComboUp);
  bus.on('combo:reset', onComboReset);
  bus.on('lives:change', onLivesChange);
  bus.on('extra:life', onExtraLife);
  bus.on('weapon:change', onWeaponChange);
  bus.on('hyperspace', onHyperspace);
  bus.on('hit:player', onHitPlayer);
  bus.on('wave:start', onWaveStart);
  bus.on('boss:spawn', onBossSpawn);
  bus.on('boss:phase', onBossPhase);
  bus.on('boss:dead', onBossDead);
}

/** Rilegge le impostazioni: moto ridotto e contatore fps vengono dalle preferenze salvate. */
function readSettings() {
  const s = loadSettings();
  setHudFps(!!(s && s.showFps));
}

// --- API pubblica -----------------------------------------------------------

export function initHud() {
  if (built) {
    resetHud();
    return;
  }
  if (!build()) return;
  built = true;
  subscribe();
  resetHud();
  showHud(true);
}

export function updateHud(world, dt) {
  if (!built || !visible || !world) return;
  const step = dt > 0 ? dt : 0;

  tickPulses(step);
  tickFading(step);
  tickOdometer(step);

  // Banner: entrata, attesa, uscita, tutto guidato dal tempo di gioco.
  if (bannerTimer > 0) {
    bannerTimer -= step;
    if (bannerTimer <= BANNER_OUT && bannerPhase === 'in') {
      bannerBox.classList.remove('is-in');
      bannerBox.classList.add('is-out');
      bannerPhase = 'out';
    }
    if (bannerTimer <= 0) {
      bannerBox.classList.remove('is-out');
      bannerBox.hidden = true;
      bannerPhase = 'idle';
    }
  }

  // Punteggio.
  const score = Math.max(0, Math.floor(world.score || 0));
  if (score !== lastScore) {
    setOdometer(score, false);
    lastScore = score;
    srDirty = true;
  }
  if (srTimer > 0) srTimer -= step;
  if (srDirty && srTimer <= 0) {
    scoreSr.textContent = 'Punteggio ' + score;
    srDirty = false;
    srTimer = 2.5;
  }

  // Combo: moltiplicatore e barra che si svuota.
  const mult = clamp(Math.round(world.multiplier || 1), 1, 8);
  if (mult !== lastMult) {
    comboMultEl.textContent = 'x' + mult;
    comboBox.style.setProperty('--combo-mix', Math.round(((mult - 1) / 7) * 100) + '%');
    lastMult = mult;
  }
  const comboOn = (world.combo || 0) > 0;
  if (comboOn !== comboOnShown) {
    comboBox.classList.toggle('is-idle', !comboOn);
    comboOnShown = comboOn;
  }
  const comboQ = comboOn ? Math.round(clamp((world.comboTimer || 0) / COMBO_DECAY, 0, 1) * 100) : 0;
  if (comboQ !== lastComboQ) {
    comboFillEl.style.transform = SCALE_X[comboQ];
    lastComboQ = comboQ;
  }

  // Ondata.
  const waveN = Math.max(0, Math.round(world.wave || 0));
  if (waveN !== lastWave) {
    waveNumEl.textContent = 'ONDATA ' + pad2(waveN);
    lastWave = waveN;
  }
  const waveName = world.waveName || '';
  if (waveName !== lastWaveName) {
    waveNameEl.textContent = waveName;
    lastWaveName = waveName;
  }

  // Vite e bombe.
  const lives = Math.max(0, Math.round(world.lives || 0));
  if (lives !== livesShown) {
    syncLives(lives);
    livesShown = lives;
  }
  const bombs = Math.max(0, Math.round(world.bombs || 0));
  if (bombs !== bombsShown) {
    syncBombs(bombs);
    bombsShown = bombs;
  }

  // Arma: comanda il timer vero del giocatore, cosi' la barra resta agganciata al tempo di
  // gioco anche durante hit-stop e rallentatore. La raffica non e' un'arma: ha un timer suo.
  const player = world.player;
  const liveTimer = player
    ? (shownWeaponType === 'rapid' ? player.rapidTimer : (player.weapon ? player.weapon.timer : null))
    : null;
  if (typeof liveTimer === 'number') weaponTimer = liveTimer;
  else if (weaponTimer > 0) weaponTimer = weaponTimer > step ? weaponTimer - step : 0;
  const weaponQ = weaponMax > 0 ? Math.round(clamp(weaponTimer / weaponMax, 0, 1) * 100) : 0;
  if (weaponQ !== lastWeaponQ) {
    weaponFillEl.style.transform = SCALE_X[weaponQ];
    lastWeaponQ = weaponQ;
  }

  // Iperspazio.
  if (hyperTimer > 0) hyperTimer = hyperTimer > step ? hyperTimer - step : 0;
  const hyperQ = Math.round(clamp(1 - hyperTimer / HYPER_COOLDOWN, 0, 1) * 100);
  if (hyperQ !== lastHyperQ) {
    hyperFillEl.style.transform = SCALE_X[hyperQ];
    lastHyperQ = hyperQ;
  }
  const hyperReady = hyperTimer <= 0;
  if (hyperReady !== hyperReadyShown) {
    hyperStateEl.textContent = hyperReady ? 'PRONTO · RISCHIO ' + HYPER_RISK : 'RICARICA';
    hyperBox.classList.toggle('is-ready', hyperReady);
    hyperReadyShown = hyperReady;
  }

  // Barra del boss.
  if (bossVisible) {
    const bossQ = world.boss ? Math.round(clamp(bossHpRatio(world) || 0, 0, 1) * 100) : 0;
    if (bossQ !== lastBossQ) {
      bossFillEl.style.transform = SCALE_X[bossQ];
      lastBossQ = bossQ;
    }
  }

  // Avvisi contestuali.
  let invasion = false;
  if (!world.flags.bossActive && world.enemies.length > 0) {
    invasion = clamp(formationProgress(world) || 0, 0, 1) >= INVASION_AT;
  }
  if (invasion !== invasionOn) {
    alertInvasion.hidden = !invasion;
    invasionOn = invasion;
  }
  const lastShip = !world.over && lives === 1;
  if (lastShip !== lastLifeOn) {
    alertLast.hidden = !lastShip;
    lastLifeOn = lastShip;
  }

  // Contatore fps, aggiornato quattro volte al secondo.
  if (fpsOn) {
    fpsTimer -= step;
    if (fpsTimer <= 0) {
      fpsTimer = 0.25;
      const perf = getPerf();
      const value = perf && typeof perf.fps === 'number' ? Math.round(perf.fps) : 0;
      if (value !== lastFps) {
        fpsEl.textContent = value + ' FPS';
        lastFps = value;
      }
    }
  }
}

export function showHud(on) {
  if (!built) return;
  visible = !!on;
  root.hidden = !visible;
  root.setAttribute('aria-hidden', visible ? 'false' : 'true');
}

export function hudBanner(text, subtext, seconds) {
  if (!built) return;
  const sub = subtext || '';
  bannerTitleEl.textContent = text || '';
  bannerSubEl.textContent = sub;
  bannerSubEl.hidden = sub === '';
  bannerTimer = Math.max(0.8, typeof seconds === 'number' ? seconds : 2.2);
  if (bannerBox.hidden) {
    // Da display:none l'animazione riparte da sola: nessuna lettura di layout.
    bannerBox.hidden = false;
    bannerBox.classList.remove('is-out');
    bannerBox.classList.add('is-in');
  } else if (bannerPhase === 'out') {
    bannerBox.classList.remove('is-out');
    bannerBox.classList.add('is-in');
  }
  bannerPhase = 'in';
}

export function setHudFps(show) {
  if (!built) return;
  // Le impostazioni possono cambiare a partita in corso: qui si rilegge anche il moto ridotto,
  // da cui dipendono tutte le animazioni dell'HUD.
  const s = loadSettings();
  const media = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  reduced = !!(s && s.reducedMotion) || !!media;
  root.dataset.motion = reduced ? 'reduced' : 'full';
  fpsOn = !!show;
  fpsEl.hidden = !fpsOn;
  if (fpsOn) {
    lastFps = -1;
    fpsTimer = 0;
  }
}

export function resetHud() {
  if (!built) return;
  readSettings();

  for (let i = pulses.length - 1; i >= 0; i--) pulses[i].el.classList.remove(pulses[i].cls);
  pulses.length = 0;
  for (let i = 0; i < fading.length; i++) fading[i].el.remove();
  fading.length = 0;

  lastScore = 0;
  setOdometer(0, true);
  scoreSr.textContent = 'Punteggio 0';
  srDirty = false;
  srTimer = 0;

  lastMult = 1;
  comboMultEl.textContent = 'x1';
  comboBox.style.setProperty('--combo-mix', '0%');
  comboOnShown = false;
  comboBox.classList.add('is-idle');
  lastComboQ = 0;
  comboFillEl.style.transform = SCALE_X[0];

  lastWave = -1;
  lastWaveName = null;

  for (let i = 0; i < lifeIcons.length; i++) lifeIcons[i].remove();
  lifeIcons.length = 0;
  for (let i = 0; i < bombIcons.length; i++) bombIcons[i].remove();
  bombIcons.length = 0;
  livesShown = 0;
  bombsShown = 0;

  lastWeaponKey = '';
  permanentShown = null;
  setWeapon('plasma', 1, 0);
  lastWeaponQ = 0;
  weaponFillEl.style.transform = SCALE_X[0];

  hyperTimer = 0;
  lastHyperQ = 100;
  hyperFillEl.style.transform = SCALE_X[100];
  hyperReadyShown = true;
  hyperStateEl.textContent = 'PRONTO · RISCHIO ' + HYPER_RISK;
  hyperBox.classList.add('is-ready');

  bossVisible = false;
  bossBox.hidden = true;
  bossPhaseShown = 0;
  lastBossQ = -1;

  invasionOn = false;
  alertInvasion.hidden = true;
  lastLifeOn = false;
  alertLast.hidden = true;

  bannerTimer = 0;
  bannerPhase = 'idle';
  bannerBox.hidden = true;
  bannerBox.classList.remove('is-in');
  bannerBox.classList.remove('is-out');

  lastFps = -1;
  fpsTimer = 0;
}
