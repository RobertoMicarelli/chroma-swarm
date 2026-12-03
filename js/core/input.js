// Input unificato di CHROMA SWARM: tastiera (event.code), mouse, gamepad e touch.
// Mantiene un unico oggetto InputState riusato a ogni frame; i campi *Pressed sono fronti
// di salita validi per un solo frame e vengono azzerati da endFrameInput().
// Dipende da ./math.js, da screenToWorld di ../render/renderer.js e, solo per i comandi
// touch a schermo, dalle primitive neon di ../render/draw.js e dal colore di ../render/palette.js.

import { clamp, VIEW_W, VIEW_H } from './math.js';
import { screenToWorld } from '../render/renderer.js';
import { neonCircle, neonLine, neonDot } from '../render/draw.js';
import { col } from '../render/palette.js';

/* ------------------------------------------------------------------ costanti */

const PAD_DEADZONE = 0.22;        // deadzone radiale dello stick analogico
const PAD_AIM_MIN = 0.30;         // oltre questa ampiezza lo stick destro guida la mira
const PAD_AIM_DIST = 400;         // raggio del punto di mira attorno al centro schermo
const PAD_NAV_ON = 0.55;          // soglia di scatto per la navigazione menu con lo stick
const PAD_NAV_OFF = 0.38;         // soglia di rilascio (isteresi)
const PAD_BUTTONS = 24;

const TOUCH_STICK_R = 70;         // raggio del mini-stick virtuale, in px schermo
const TOUCH_DOUBLE_TAP_MS = 320;  // finestra per il doppio tocco (iperspazio)
const TOUCH_TAP_MS = 260;         // durata massima perche' un contatto conti come tocco
const TOUCH_TAP_MOVE = 26;        // spostamento massimo di un tocco, in px schermo

// Tasti di cui bloccare il comportamento predefinito del browser dentro l'area di gioco.
const PREVENT_CODES = new Set(['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

/* ------------------------------------------------------- stato esposto e interno */

// Oggetto unico: pollInput() lo aggiorna e lo ritorna, non se ne alloca mai un altro.
const state = {
  turn: 0,
  thrust: 0,
  reverse: 0,
  strafe: 0,
  aimX: VIEW_W * 0.5,
  aimY: VIEW_H * 0.5,
  aimActive: false,
  fire: false,
  firePressed: false,
  hyperspacePressed: false,
  bombPressed: false,
  pausePressed: false,
  upPressed: false,
  downPressed: false,
  leftPressed: false,
  rightPressed: false,
  confirmPressed: false,
  backPressed: false,
  anyPressed: false,
  scheme: 'keyboard',
};

// Fronti di salita accumulati fra un poll e l'altro: cosi' un evento che arriva a meta'
// frame non viene perso dall'azzeramento di endFrameInput().
const pending = {
  fire: false, hyperspace: false, bomb: false, pause: false,
  up: false, down: false, left: false, right: false,
  confirm: false, back: false,
};

const held = new Set();           // codici tasto attualmente premuti

let canvas = null;
let uiRootEl = null;
let stageEl = null;
let initialized = false;
let enabled = true;
let touchEnabled = true;
let scheme = 'keyboard';
let aimSource = 'none';           // 'none' | 'mouse' | 'pad' | 'touch'
let motionQuery = null;

// mouse
let mouseClientX = 0;
let mouseClientY = 0;
let mouseFire = false;

// gamepad
const padDown = new Uint8Array(PAD_BUTTONS);
const padEdges = new Uint8Array(PAD_BUTTONS);
let padConnected = false;
let padTurn = 0;
let padThrust = 0;
let padReverse = 0;
let padFire = false;
let padAimX = VIEW_W * 0.5;
let padAimY = VIEW_H * 0.5;
let padAimOn = false;
let padNavUp = false;
let padNavDown = false;
let padNavLeft = false;
let padNavRight = false;
let dzX = 0;                      // uscite di applyRadialDeadzone, evitano allocazioni
let dzY = 0;

// touch
let stickId = -1;
let stickOriginX = 0;
let stickOriginY = 0;
let stickX = 0;
let stickY = 0;
let aimTouchId = -1;
let aimClientX = 0;
let aimClientY = 0;
let tapStartTime = 0;
let tapStartX = 0;
let tapStartY = 0;
let lastTapTime = 0;

/* -------------------------------------------------------------- utilita' interne */

/** true se l'evento e' partito da un elemento dell'overlay DOM: niente preventDefault li' sopra. */
function isUiTarget(target) {
  if (!target || target.nodeType !== 1) return false;
  if (typeof target.closest === 'function' && target.closest('#ui-root')) return true;
  return !!(uiRootEl && uiRootEl.contains(target));
}

/** true se il focus e' su un controllo che usa da solo frecce e Invio (slider, campi, select). */
function isFieldTarget(target) {
  if (!target || target.nodeType !== 1) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
}

function isDirectionCode(code) {
  return code === 'KeyA' || code === 'KeyD' || code === 'KeyW' || code === 'KeyS'
    || code === 'ArrowLeft' || code === 'ArrowRight' || code === 'ArrowUp' || code === 'ArrowDown';
}

function clearPending() {
  pending.fire = false;
  pending.hyperspace = false;
  pending.bomb = false;
  pending.pause = false;
  pending.up = false;
  pending.down = false;
  pending.left = false;
  pending.right = false;
  pending.confirm = false;
  pending.back = false;
}

function clearEdges() {
  state.firePressed = false;
  state.hyperspacePressed = false;
  state.bombPressed = false;
  state.pausePressed = false;
  state.upPressed = false;
  state.downPressed = false;
  state.leftPressed = false;
  state.rightPressed = false;
  state.confirmPressed = false;
  state.backPressed = false;
  state.anyPressed = false;
}

/** Azzera ogni traccia di tasti/stick/tocchi: niente comandi incastrati dopo blur o pausa. */
function resetAllState() {
  held.clear();
  clearPending();
  clearEdges();
  mouseFire = false;
  stickId = -1;
  stickX = 0;
  stickY = 0;
  aimTouchId = -1;
  lastTapTime = 0;
  padDown.fill(0);
  padEdges.fill(0);
  padTurn = 0;
  padThrust = 0;
  padReverse = 0;
  padFire = false;
  padAimOn = false;
  padNavUp = false;
  padNavDown = false;
  padNavLeft = false;
  padNavRight = false;
  aimSource = 'none';
  state.turn = 0;
  state.thrust = 0;
  state.reverse = 0;
  state.strafe = 0;
  state.fire = false;
  state.aimActive = false;
}

/** Il cursore a mirino compare solo quando si sta davvero giocando col mouse. */
function syncPointerStyle() {
  if (!stageEl) return;
  const want = (scheme === 'mouse' && enabled) ? 'visible' : 'hidden';
  if (stageEl.dataset.pointer !== want) stageEl.dataset.pointer = want;
}

function setScheme(next) {
  if (scheme === next) return;
  scheme = next;
  syncPointerStyle();
}

function reducedMotion() {
  if (!motionQuery && typeof window.matchMedia === 'function') {
    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  }
  return motionQuery ? motionQuery.matches : false;
}

/* ------------------------------------------------------------------- tastiera */

function onKeyDown(e) {
  const code = e.code;
  const inUi = isUiTarget(e.target);

  // Mai rubare i tasti all'overlay DOM: li' dentro Tab, Spazio e frecce servono all'UI.
  if (!inUi && PREVENT_CODES.has(code)) e.preventDefault();

  if (isFieldTarget(e.target)) {
    if (code === 'Escape') {
      pending.back = true;
      setScheme('keyboard');
    }
    return;
  }

  // Navigazione menu: passa sempre, anche a input disabilitato e in ripetizione automatica.
  if (code === 'ArrowUp' || code === 'KeyW') pending.up = true;
  else if (code === 'ArrowDown' || code === 'KeyS') pending.down = true;
  else if (code === 'ArrowLeft' || code === 'KeyA') pending.left = true;
  else if (code === 'ArrowRight' || code === 'KeyD') pending.right = true;

  setScheme('keyboard');
  if (e.repeat) return;

  if (code === 'Enter' || code === 'NumpadEnter') pending.confirm = true;
  else if (code === 'Escape') pending.back = true;

  // La pausa e' un comando di sistema: deve passare anche a input disabilitato, altrimenti
  // dalla schermata di pausa non si puo' riprendere la partita.
  if (code === 'Escape' || code === 'KeyP') pending.pause = true;

  if (!enabled) return;           // da qui in giu' solo azioni di gioco
  if (held.has(code)) return;
  held.add(code);

  // Un comando di direzione riprende il controllo della prua dal mouse.
  if (isDirectionCode(code) && aimSource !== 'touch') aimSource = 'none';

  if (code === 'Space') pending.fire = true;
  else if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'KeyH') pending.hyperspace = true;
  else if (code === 'KeyB') pending.bomb = true;
}

function onKeyUp(e) {
  held.delete(e.code);
}

/* ---------------------------------------------------------------------- mouse */

function onMouseMove(e) {
  if (!enabled || isUiTarget(e.target)) return;
  if (e.clientX === mouseClientX && e.clientY === mouseClientY) return;
  mouseClientX = e.clientX;
  mouseClientY = e.clientY;
  aimSource = 'mouse';
  setScheme('mouse');
}

function onMouseDown(e) {
  if (!enabled || isUiTarget(e.target)) return;
  mouseClientX = e.clientX;
  mouseClientY = e.clientY;
  if (e.button === 0) {
    mouseFire = true;
    pending.fire = true;
    aimSource = 'mouse';
    setScheme('mouse');
  } else if (e.button === 2) {
    pending.hyperspace = true;
    setScheme('mouse');
  }
}

function onMouseUp(e) {
  if (e.button === 0) mouseFire = false;
}

function onContextMenu(e) {
  if (!isUiTarget(e.target)) e.preventDefault();
}

/* -------------------------------------------------------------------- gamepad */

/** Deadzone radiale a 0.22 con curva quadratica: scrive il risultato in dzX/dzY, ritorna l'ampiezza. */
function applyRadialDeadzone(x, y) {
  const m = Math.hypot(x, y);
  if (m <= PAD_DEADZONE) {
    dzX = 0;
    dzY = 0;
    return 0;
  }
  const t = (m - PAD_DEADZONE) / (1 - PAD_DEADZONE);
  const curved = t * t;
  const k = curved / m;
  dzX = x * k;
  dzY = y * k;
  return curved;
}

function readPadButtons(pad) {
  const n = pad.buttons.length;
  for (let i = 0; i < PAD_BUTTONS; i++) {
    const b = i < n ? pad.buttons[i] : null;
    const down = b && b.pressed ? 1 : 0;
    padEdges[i] = down === 1 && padDown[i] === 0 ? 1 : 0;
    padDown[i] = down;
  }
}

function padAxis(pad, i) {
  const v = pad.axes[i];
  return typeof v === 'number' ? v : 0;
}

function padValue(pad, i) {
  const b = pad.buttons[i];
  if (!b) return 0;
  return typeof b.value === 'number' ? b.value : (b.pressed ? 1 : 0);
}

/** Scatto direzionale dello stick sinistro per muoversi nei menu, con isteresi. */
function navFlick(value, positive, latched) {
  if (positive) return value > PAD_NAV_ON ? true : (value < PAD_NAV_OFF ? false : latched);
  return value < -PAD_NAV_ON ? true : (value > -PAD_NAV_OFF ? false : latched);
}

function pollGamepad() {
  padTurn = 0;
  padThrust = 0;
  padReverse = 0;
  padFire = false;

  if (typeof navigator.getGamepads !== 'function') return false;
  const pads = navigator.getGamepads();
  let pad = null;
  for (let i = 0; i < pads.length; i++) {
    const p = pads[i];
    if (p && p.connected) { pad = p; break; }
  }
  if (!pad) {
    if (padConnected) {
      padConnected = false;
      padDown.fill(0);
      padEdges.fill(0);
      padAimOn = false;
      if (aimSource === 'pad') aimSource = 'none';
    }
    return false;
  }
  padConnected = true;
  readPadButtons(pad);

  const lx = padAxis(pad, 0);
  const ly = padAxis(pad, 1);
  const leftMag = applyRadialDeadzone(lx, ly);
  const leftX = dzX;
  const leftY = dzY;

  let active = leftMag > 0;
  for (let i = 0; i < PAD_BUTTONS; i++) {
    if (padDown[i]) { active = true; break; }
  }

  // Navigazione menu: croce direzionale + scatti dello stick sinistro.
  const upNow = navFlick(ly, false, padNavUp);
  const downNow = navFlick(ly, true, padNavDown);
  const leftNow = navFlick(lx, false, padNavLeft);
  const rightNow = navFlick(lx, true, padNavRight);
  if (upNow && !padNavUp) pending.up = true;
  if (downNow && !padNavDown) pending.down = true;
  if (leftNow && !padNavLeft) pending.left = true;
  if (rightNow && !padNavRight) pending.right = true;
  padNavUp = upNow;
  padNavDown = downNow;
  padNavLeft = leftNow;
  padNavRight = rightNow;

  if (padEdges[12]) pending.up = true;
  if (padEdges[13]) pending.down = true;
  if (padEdges[14]) pending.left = true;
  if (padEdges[15]) pending.right = true;
  if (padEdges[0]) pending.confirm = true;
  if (padEdges[1]) pending.back = true;
  // Start/Select: pausa, letta prima della guardia su `enabled` come gli altri comandi di sistema.
  if (padEdges[9] || padEdges[8]) pending.pause = true;

  if (active) setScheme('gamepad');
  if (!enabled) {
    padAimOn = false;
    if (aimSource === 'pad') aimSource = 'none';
    return true;
  }

  // Assi di volo: stick sinistro, croce direzionale e grilletti analogici.
  padTurn = leftX;
  if (padDown[14]) padTurn = -1;
  if (padDown[15]) padTurn = 1;
  if (leftY < 0) padThrust = -leftY;
  if (leftY > 0) padReverse = leftY;
  if (padDown[12]) padThrust = 1;
  if (padDown[13]) padReverse = 1;
  const rt = padValue(pad, 7);
  const lt = padValue(pad, 6);
  if (rt > padThrust) padThrust = rt;
  if (lt > padReverse) padReverse = lt;

  padFire = padDown[0] === 1 || padDown[5] === 1;
  if (padEdges[0] || padEdges[5]) pending.fire = true;
  if (padEdges[2] || padEdges[4]) pending.hyperspace = true;
  if (padEdges[3]) pending.bomb = true;

  // Stick destro: mira assoluta. Non conoscendo la nave, il punto di mira e' sul cerchio di
  // raggio 400 centrato nel CENTRO DELLO SCHERMO; con scheme 'gamepad' player.js usa solo la
  // direzione del vettore, quindi il centro e' un'origine convenzionale e non una posizione.
  const rx = padAxis(pad, 2);
  const ry = padAxis(pad, 3);
  const rm = Math.hypot(rx, ry);
  if (rm > PAD_AIM_MIN) {
    const ang = Math.atan2(ry, rx);
    padAimX = VIEW_W * 0.5 + Math.cos(ang) * PAD_AIM_DIST;
    padAimY = VIEW_H * 0.5 + Math.sin(ang) * PAD_AIM_DIST;
    padAimOn = true;
    aimSource = 'pad';
  } else {
    padAimOn = false;
    if (aimSource === 'pad') aimSource = 'none';
  }
  // Muovere la nave col pad toglie la mira al mouse.
  if (leftMag > 0 && aimSource === 'mouse') aimSource = 'none';
  return true;
}

function onPadConnected() {
  padDown.fill(0);
  padEdges.fill(0);
  padConnected = true;
  setScheme('gamepad');
}

function onPadDisconnected() {
  padConnected = false;
  padDown.fill(0);
  padEdges.fill(0);
  padAimOn = false;
  if (aimSource === 'pad') aimSource = 'none';
  if (scheme === 'gamepad') setScheme('keyboard');
}

/* ---------------------------------------------------------------------- touch */

function touchMidX() {
  if (!canvas) return window.innerWidth * 0.5;
  const r = canvas.getBoundingClientRect();
  return r.left + r.width * 0.5;
}

function onTouchStart(e) {
  if (!touchEnabled || !enabled || isUiTarget(e.target)) return;
  e.preventDefault();
  setScheme('touch');
  const mid = touchMidX();
  const list = e.changedTouches;
  const now = performance.now();
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (t.clientX < mid) {
      if (stickId !== -1) continue;
      // Stick analogico: l'origine nasce dove appoggi il dito.
      stickId = t.identifier;
      stickOriginX = t.clientX;
      stickOriginY = t.clientY;
      stickX = 0;
      stickY = 0;
    } else {
      if (aimTouchId !== -1) continue;
      aimTouchId = t.identifier;
      aimClientX = t.clientX;
      aimClientY = t.clientY;
      aimSource = 'touch';
      tapStartTime = now;
      tapStartX = t.clientX;
      tapStartY = t.clientY;
      if (now - lastTapTime < TOUCH_DOUBLE_TAP_MS) {
        pending.hyperspace = true;
        lastTapTime = 0;
      }
    }
  }
}

function onTouchMove(e) {
  if (!touchEnabled || !enabled) return;
  if (stickId === -1 && aimTouchId === -1) return;
  e.preventDefault();
  const list = e.changedTouches;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (t.identifier === stickId) {
      const dx = t.clientX - stickOriginX;
      const dy = t.clientY - stickOriginY;
      const m = Math.hypot(dx, dy);
      if (m <= 0.0001) {
        stickX = 0;
        stickY = 0;
      } else {
        const k = Math.min(m, TOUCH_STICK_R) / TOUCH_STICK_R / m;
        stickX = dx * k;
        stickY = dy * k;
      }
    } else if (t.identifier === aimTouchId) {
      aimClientX = t.clientX;
      aimClientY = t.clientY;
    }
  }
}

function onTouchEnd(e) {
  if (!touchEnabled) return;
  const list = e.changedTouches;
  const now = performance.now();
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (t.identifier === stickId) {
      stickId = -1;
      stickX = 0;
      stickY = 0;
    } else if (t.identifier === aimTouchId) {
      aimTouchId = -1;
      if (aimSource === 'touch') aimSource = 'none';
      // Tocco breve e fermo: candidato per il doppio tap dell'iperspazio.
      const moved = Math.hypot(t.clientX - tapStartX, t.clientY - tapStartY);
      lastTapTime = (now - tapStartTime < TOUCH_TAP_MS && moved < TOUCH_TAP_MOVE) ? now : 0;
    }
  }
}

/* ------------------------------------------------------------- perdita di focus */

function onBlur() {
  resetAllState();
}

function onVisibilityChange() {
  if (document.hidden) resetAllState();
}

/* -------------------------------------------------------------------- pubbliche */

export function initInput(canvasEl, uiRoot) {
  if (initialized) return;
  initialized = true;
  canvas = canvasEl;
  uiRootEl = uiRoot || document.getElementById('ui-root');
  stageEl = canvas && typeof canvas.closest === 'function' ? canvas.closest('#stage') : null;
  if (!stageEl && canvas) stageEl = canvas.parentElement;

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  window.addEventListener('blur', onBlur);
  window.addEventListener('gamepadconnected', onPadConnected);
  window.addEventListener('gamepaddisconnected', onPadDisconnected);
  document.addEventListener('visibilitychange', onVisibilityChange);

  if (canvas) {
    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('contextmenu', onContextMenu);
    canvas.addEventListener('touchstart', onTouchStart, { passive: false });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('touchend', onTouchEnd);
    canvas.addEventListener('touchcancel', onTouchEnd);
  }
  syncPointerStyle();
}

export function pollInput() {
  const s = state;
  let turn = 0;
  let thrust = 0;
  let reverse = 0;
  let strafe = 0;
  let fire = false;

  if (enabled) {
    if (held.has('KeyA') || held.has('ArrowLeft')) turn -= 1;
    if (held.has('KeyD') || held.has('ArrowRight')) turn += 1;
    if (held.has('KeyW') || held.has('ArrowUp')) thrust = 1;
    if (held.has('KeyS') || held.has('ArrowDown')) reverse = 1;
    if (held.has('KeyQ')) strafe -= 1;
    if (held.has('KeyE')) strafe += 1;
    if (held.has('Space') || mouseFire) fire = true;
  }

  // Il gamepad va letto sempre: anche a menu aperto deve poter navigare.
  if (pollGamepad() && enabled) {
    if (Math.abs(padTurn) > Math.abs(turn)) turn = padTurn;
    if (padThrust > thrust) thrust = padThrust;
    if (padReverse > reverse) reverse = padReverse;
    if (padFire) fire = true;
  }

  if (touchEnabled && enabled) {
    if (stickId !== -1) {
      if (Math.abs(stickX) > Math.abs(turn)) turn = stickX;
      if (stickY < 0 && -stickY > thrust) thrust = -stickY;
      if (stickY > 0 && stickY > reverse) reverse = stickY;
    }
    if (aimTouchId !== -1) fire = true;   // meta' destra: fuoco automatico
  }

  s.turn = clamp(turn, -1, 1);
  s.thrust = clamp(thrust, 0, 1);
  s.reverse = clamp(reverse, 0, 1);
  s.strafe = clamp(strafe, -1, 1);
  s.fire = enabled && fire;

  if (!enabled) {
    s.aimActive = false;
  } else if (aimSource === 'mouse') {
    const p = screenToWorld(mouseClientX, mouseClientY);
    s.aimX = p.x;
    s.aimY = p.y;
    s.aimActive = true;
  } else if (aimSource === 'touch' && aimTouchId !== -1) {
    const p = screenToWorld(aimClientX, aimClientY);
    s.aimX = p.x;
    s.aimY = p.y;
    s.aimActive = true;
  } else if (aimSource === 'pad' && padAimOn) {
    s.aimX = padAimX;
    s.aimY = padAimY;
    s.aimActive = true;
  } else {
    s.aimActive = false;
  }

  s.firePressed = enabled && pending.fire;
  s.hyperspacePressed = enabled && pending.hyperspace;
  s.bombPressed = enabled && pending.bomb;
  s.pausePressed = pending.pause;   // comando di sistema: passa anche a input disabilitato
  s.upPressed = pending.up;
  s.downPressed = pending.down;
  s.leftPressed = pending.left;
  s.rightPressed = pending.right;
  s.confirmPressed = pending.confirm;
  s.backPressed = pending.back;
  s.anyPressed = s.firePressed || s.hyperspacePressed || s.bombPressed || s.pausePressed
    || s.upPressed || s.downPressed || s.leftPressed || s.rightPressed
    || s.confirmPressed || s.backPressed;
  clearPending();

  s.scheme = scheme;
  return s;
}

export function endFrameInput() {
  clearEdges();
}

export function setTouchEnabled(on) {
  const next = !!on;
  if (touchEnabled === next) return;
  touchEnabled = next;
  if (!touchEnabled) {
    stickId = -1;
    stickX = 0;
    stickY = 0;
    aimTouchId = -1;
    lastTapTime = 0;
    if (aimSource === 'touch') aimSource = 'none';
    if (scheme === 'touch') setScheme('keyboard');
  }
}

export function isTouchDevice() {
  return ('ontouchstart' in window) || (navigator.maxTouchPoints || 0) > 0;
}

export function getScheme() {
  return scheme;
}

// Elenco per la schermata Comandi: etichette in italiano, tasti gia' pronti da stampare.
const BINDINGS = [
  { action: 'turnLeft', keys: ['A', '←', 'Stick sinistro', 'D-pad ←'], label: 'Ruota a sinistra' },
  { action: 'turnRight', keys: ['D', '→', 'Stick sinistro', 'D-pad →'], label: 'Ruota a destra' },
  { action: 'thrust', keys: ['W', '↑', 'Stick sinistro', 'RT'], label: 'Spinta' },
  { action: 'reverse', keys: ['S', '↓', 'Stick sinistro', 'LT'], label: 'Retromarcia' },
  { action: 'strafe', keys: ['Q', 'E'], label: 'Scivolata laterale' },
  { action: 'aim', keys: ['Mouse', 'Stick destro', 'Metà destra dello schermo'], label: 'Mira' },
  { action: 'fire', keys: ['Spazio', 'Click sinistro', 'A', 'RB', 'Tocco a destra'], label: 'Fuoco' },
  { action: 'hyperspace', keys: ['Shift', 'H', 'Click destro', 'X', 'LB', 'Doppio tocco a destra'], label: 'Iperspazio' },
  { action: 'bomb', keys: ['B', 'Y'], label: 'Bomba' },
  { action: 'pause', keys: ['Esc', 'P', 'Start'], label: 'Pausa' },
  { action: 'confirm', keys: ['Invio', 'A'], label: 'Conferma' },
  { action: 'back', keys: ['Esc', 'B'], label: 'Indietro' },
];

export function getBindings() {
  return BINDINGS;
}

export function setInputEnabled(on) {
  const next = !!on;
  if (enabled === next) return;
  enabled = next;
  resetAllState();
  syncPointerStyle();
}

export function drawTouchControls(ctx) {
  if (!touchEnabled || scheme !== 'touch') return;
  const calm = reducedMotion();
  const pulse = calm ? 1 : 0.86 + Math.sin(performance.now() * 0.004) * 0.14;

  if (stickId === -1) {
    // Suggerimento discreto: dove appoggiare il pollice per far comparire lo stick.
    neonCircle(ctx, 150, 560, 54, col('uiDim', 0.45), { width: 2, glow: 8, dash: 10 });
    neonDot(ctx, 150, 560, 5, col('uiDim', 0.5), 0.6);
  } else {
    const base = screenToWorld(stickOriginX, stickOriginY);
    const bx = base.x;
    const by = base.y;
    const edge = screenToWorld(stickOriginX + TOUCH_STICK_R, stickOriginY);
    const r = Math.max(24, Math.abs(edge.x - bx));
    const knob = screenToWorld(stickOriginX + stickX * TOUCH_STICK_R, stickOriginY + stickY * TOUCH_STICK_R);
    neonCircle(ctx, bx, by, r, col('uiDim', 0.6), { width: 2, glow: 10 });
    neonCircle(ctx, bx, by, r * 0.28, col('uiDim', 0.35), { width: 1, glow: 6 });
    neonLine(ctx, bx, by, knob.x, knob.y, col('player', 0.5), 2, 10);
    neonCircle(ctx, knob.x, knob.y, r * 0.34, col('player', pulse), {
      width: 3, glow: 18, fill: col('player'), fillAlpha: 0.14,
    });
  }

  if (aimTouchId !== -1) {
    const p = screenToWorld(aimClientX, aimClientY);
    const r = 22;
    neonCircle(ctx, p.x, p.y, r, col('uiAccent', pulse), { width: 2, glow: 16 });
    neonLine(ctx, p.x - r * 1.7, p.y, p.x - r * 0.5, p.y, col('uiAccent', 0.8), 2, 10);
    neonLine(ctx, p.x + r * 0.5, p.y, p.x + r * 1.7, p.y, col('uiAccent', 0.8), 2, 10);
    neonLine(ctx, p.x, p.y - r * 1.7, p.x, p.y - r * 0.5, col('uiAccent', 0.8), 2, 10);
    neonLine(ctx, p.x, p.y + r * 0.5, p.x, p.y + r * 1.7, col('uiAccent', 0.8), 2, 10);
    neonDot(ctx, p.x, p.y, 4, col('uiAccent'), 0.9);
  }
}
