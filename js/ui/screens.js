// Schermate a tutto schermo di CHROMA SWARM: titolo, comandi, opzioni, classifica,
// pausa e fine partita. Costruisce tutto il proprio markup dentro #ui-root, con focus
// trap sull'overlay attivo, navigazione da tastiera e da gamepad e animazioni
// disattivabili. Dipende da: ../core/storage.js (classifica), ../core/events.js (suoni UI),
// ../core/input.js (comandi) e ../game/powerups.js (etichette delle capsule).

import { DEFAULT_SETTINGS, loadScores, addScore, clearScores } from '../core/storage.js';
import { emit } from '../core/events.js';
import { getBindings } from '../core/input.js';
import { powerupLabel } from '../game/powerups.js';

const SCREEN_NAMES = ['title', 'howto', 'options', 'scores', 'pause', 'gameover'];

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),'
  + 'select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** Durata dell'uscita di una schermata: deve combaciare con l'animazione in css/ui.css. */
const LEAVE_MS = 180;
const COUNT_MS = 900;
const MAX_TOASTS = 3;
const MAX_NAME = 12;

const DIFFICULTY_OPTIONS = [
  { value: 'facile', label: 'FACILE', hint: '4 vite, sciame lento' },
  { value: 'normale', label: 'NORMALE', hint: 'equilibrio classico' },
  { value: 'veterano', label: 'VETERANO', hint: '2 vite, fuoco fitto' },
];

const PALETTE_OPTIONS = [
  { value: 'neon', label: 'NEON' },
  { value: 'deuteranopia', label: 'DEUTERANOPIA' },
  { value: 'tritanopia', label: 'TRITANOPIA' },
  { value: 'highContrast', label: 'ALTO CONTRASTO' },
];

const RESOLUTION_OPTIONS = [
  { value: 'auto', label: 'AUTO' },
  { value: 'alta', label: 'ALTA' },
  { value: 'prestazioni', label: 'FLUIDA' },
];

const TOUCH_OPTIONS = [
  { value: 'auto', label: 'AUTO' },
  { value: 'on', label: 'SEMPRE' },
  { value: 'off', label: 'MAI' },
];

const AUDIO_SLIDERS = [
  { key: 'master', label: 'Volume generale' },
  { key: 'music', label: 'Musica' },
  { key: 'sfx', label: 'Effetti' },
];

const VIDEO_SLIDERS = [
  { key: 'bloom', label: 'Bagliore' },
  { key: 'trails', label: 'Scie' },
  { key: 'grain', label: 'Grana' },
  { key: 'shake', label: 'Intensità scossa' },
];

const VIDEO_SWITCHES = [
  { key: 'reducedMotion', label: 'Movimento ridotto', hint: 'Niente scosse, lampi né animazioni.' },
  { key: 'scanlines', label: 'Scanline CRT', hint: 'Righe orizzontali da monitor a tubo catodico.' },
  { key: 'highContrast', label: 'Contrasto rinforzato', hint: 'Alza la luminosità minima dei colori.' },
];

const GAME_SWITCHES = [
  { key: 'showFps', label: 'Mostra FPS', hint: 'Contatore di fotogrammi accanto all\'HUD.' },
];

/**
 * Legenda power-up: lettera sulla capsula, descrizione e tinta dedicata.
 * Le lettere sono ricopiate da GLYPHS di js/game/powerups.js, che non le esporta: vanno
 * tenute allineate a quel file. Il nome visibile arriva invece da `powerupLabel`, così la
 * sorgente unica resta powerups.js; `name` qui serve solo come riserva se il tipo non vi
 * è ancora registrato.
 */
const POWERUP_LEGEND = [
  { letter: 'V', name: 'VENTAGLIO', desc: 'tre colpi a raggiera', slug: 'spread' },
  { letter: 'L', name: 'LASER', desc: 'raggio continuo che perfora', slug: 'laser' },
  { letter: 'C', name: 'CERCATORI', desc: 'colpi che curvano sul bersaglio', slug: 'homing' },
  { letter: 'S', name: 'SCUDO', desc: 'assorbe un impatto', slug: 'shield' },
  { letter: 'R', name: 'RAFFICA', desc: 'cadenza di fuoco raddoppiata', slug: 'rapid' },
  { letter: '+', name: 'VITA', desc: 'una navetta in più', slug: 'life' },
  { letter: 'B', name: 'BOMBA', desc: 'ripulisce lo schermo', slug: 'bomb' },
  { letter: 'G', name: 'GREGARIO', desc: 'navetta gemella in formazione', slug: 'wing' },
  { letter: 'M', name: 'CALAMITA', desc: 'attira le capsule vicine', slug: 'magnet' },
  { letter: 'O', name: 'ONDA', desc: 'onda larga contro le formazioni', slug: 'wave' },
];

/**
 * Pulsanti frontali del gamepad: in getBindings() portano lo stesso nome di alcuni tasti
 * (A di `turnLeft`, B di `bomb`), quindi valgono come tastiera solo se aprono la lista.
 */
const PAD_FACE_KEYS = new Set(['A', 'B', 'X', 'Y']);

/** Tasti dal nome esteso: gli altri sono tastiera solo se lunghi un carattere. */
const NAMED_KEYS = new Set(['Spazio', 'Shift', 'Ctrl', 'Alt', 'Tab', 'Esc', 'Invio']);

const MOUSE_ROWS = [
  ['Movimento', 'Mira: la prua segue il puntatore'],
  ['Click sinistro', 'Fuoco'],
  ['Click destro', 'Iperspazio'],
];

const PAD_ROWS = [
  ['Stick sinistro', 'Manovra'],
  ['Stick destro', 'Mira'],
  ['A', 'Fuoco e conferma'],
  ['B', 'Indietro'],
  ['X', 'Iperspazio'],
  ['Y', 'Bomba'],
  ['RT / LT', 'Spinta e retromarcia'],
  ['Start', 'Pausa'],
];

const TOUCH_ROWS = [
  ['Metà sinistra', 'Stick virtuale: appoggia il pollice e trascina'],
  ['Metà destra', 'Mira e fuoco automatico'],
  ['Doppio tocco a destra', 'Iperspazio'],
];

const DNA_CARDS = [
  {
    slug: 'asteroids',
    name: 'ASTEROIDS',
    text: 'La nave ha inerzia vera: spingi, derivi e continui a scivolare. L\'arena si richiude '
      + 'su sé stessa su entrambi i lati, e i massi colpiti si frantumano in schegge più piccole e più veloci.',
  },
  {
    slug: 'galaga',
    name: 'GALAGA',
    text: 'Lo sciame entra in volo su traiettorie curve, si dispone in formazione e da lì parte '
      + 'in picchiata. Il Captor apre il raggio traente: se riprendi la nave rapita, voli in due.',
  },
  {
    slug: 'invaders',
    name: 'SPACE INVADERS',
    text: 'La formazione marcia di lato e scende di uno scalino a ogni sponda, sempre più in fretta '
      + 'via via che la assottigli. Se tocca la linea di fondo, la partita finisce lì.',
  },
];

/* ------------------------------------------------------------------ stato interno */

let root = null;
let toastLayer = null;
let built = false;

const screens = Object.create(null);
/** Ultimo elemento che aveva il focus su ogni schermata, per restituirlo al ritorno. */
const focusMemory = new Map();
/** Timer di uscita per schermata: evita che un ritorno rapido nasconda quella giusta. */
const leaveTimers = new WeakMap();
/** Funzione (dir) -> void che reagisce a sinistra/destra su un controllo. */
const adjusters = new WeakMap();

let active = 'none';
let settings = null;
let syncing = false;
let optionsReturn = 'title';
let nativeActivateAt = -1000;
let motionQuery = null;
let pointerQuery = null;
let padConnected = false;

let onStart = noop;
let onResume = noop;
let onQuit = noop;
let onRestart = noop;
let onSettingsChange = noop;

/* --------------------------------------------------------- riferimenti ai nodi UI */

const sliderInputs = Object.create(null);
const switchButtons = Object.create(null);
const radioGroups = Object.create(null);

let detectedLine = null;
let pauseScoreEl = null;
let pauseWaveEl = null;
let pauseLivesEl = null;
let finalScoreEl = null;
let scoreTableBody = null;
let scoresEmptyEl = null;
let clearButton = null;
let clearConfirmEl = null;
let scoresBackButton = null;
let rankTitleEl = null;
let rankFormEl = null;
let rankDoneEl = null;
let nameInput = null;
let replayButton = null;
const statValues = Object.create(null);

let placement = null;
let gameOverScore = 0;
let countRaf = 0;
let countStart = 0;

let numberFormat = null;

/* ------------------------------------------------------------------ utilità base */

function noop() {}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatNumber(value) {
  if (!numberFormat) numberFormat = new Intl.NumberFormat('it-IT');
  return numberFormat.format(value);
}

function formatTime(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m + ':' + (s < 10 ? '0' : '') + s;
}

function formatPercent(value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return '0%';
  return Math.round(Math.min(100, Math.max(0, v))) + '%';
}

function toInt(value, fallback) {
  const v = Number(value);
  return Number.isFinite(v) ? Math.round(v) : fallback;
}

function prefersReducedMotion() {
  if (!motionQuery && typeof window.matchMedia === 'function') {
    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  }
  return motionQuery ? motionQuery.matches : false;
}

function coarsePointer() {
  if (!pointerQuery && typeof window.matchMedia === 'function') {
    pointerQuery = window.matchMedia('(pointer: coarse)');
  }
  if (pointerQuery && pointerQuery.matches) return true;
  return (navigator.maxTouchPoints || 0) > 0;
}

/** true quando le transizioni di schermata sono ammesse. */
function animEnabled() {
  return !(settings && settings.reducedMotion) && !prefersReducedMotion();
}

function normalizeDifficulty(value) {
  return value === 'facile' || value === 'veterano' ? value : 'normale';
}

function isVisible(node) {
  return !!node && node.getClientRects().length > 0;
}

function listVisible(section, selector) {
  const out = [];
  const nodes = section.querySelectorAll(selector);
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.disabled) continue;
    if (node.type === 'radio' && !node.checked) continue;
    if (!isVisible(node)) continue;
    out.push(node);
  }
  return out;
}

function navItems(section) {
  return listVisible(section, '[data-nav]');
}

/* ----------------------------------------------------------- costruttori di widget */

function makeButton(label, variant, handler, sound) {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = variant ? 'btn ' + variant : 'btn';
  node.textContent = label;
  node.setAttribute('data-nav', '');
  node.addEventListener('click', () => {
    emit('sfx', { name: sound || 'uiConfirm' });
    handler();
  });
  return node;
}

function makeSlider(key, label) {
  const row = el('div', 'opt-row opt-row--slider');
  const id = 'cs-opt-' + key;

  const caption = el('label', 'opt-label', label);
  caption.htmlFor = id;

  const input = document.createElement('input');
  input.type = 'range';
  input.className = 'slider';
  input.id = id;
  input.min = '0';
  input.max = '100';
  input.step = '5';
  input.setAttribute('data-nav', '');

  const out = el('output', 'opt-value', '0%');
  out.htmlFor = id;

  input.addEventListener('input', () => {
    const percent = Number(input.value);
    out.textContent = percent + '%';
    input.setAttribute('aria-valuetext', label + ' ' + percent + ' per cento');
    if (syncing) return;
    settings[key] = percent / 100;
    pushSettings();
  });

  adjusters.set(input, (dir) => {
    const step = Number(input.step) * dir;
    const next = Math.min(100, Math.max(0, Number(input.value) + step));
    if (next === Number(input.value)) return;
    input.value = String(next);
    input.dispatchEvent(new Event('input'));
    emit('sfx', { name: 'uiMove' });
  });

  sliderInputs[key] = input;
  row.append(caption, input, out);
  return row;
}

function makeSwitch(key, label, hint) {
  const row = el('div', 'opt-row opt-row--switch');
  const text = el('div', 'opt-text');
  text.append(el('span', 'opt-label', label));
  if (hint) text.append(el('span', 'opt-hint', hint));

  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'switch';
  node.setAttribute('role', 'switch');
  node.setAttribute('aria-checked', 'false');
  node.setAttribute('aria-label', label);
  node.setAttribute('data-nav', '');

  const track = el('span', 'switch__track');
  track.append(el('span', 'switch__knob'));
  const state = el('span', 'switch__state', 'NO');
  node.append(track, state);

  node.addEventListener('click', () => {
    if (syncing) return;
    const next = node.getAttribute('aria-checked') !== 'true';
    setSwitchValue(node, next);
    settings[key] = next;
    applyChrome();
    emit('sfx', { name: next ? 'uiConfirm' : 'uiBack' });
    pushSettings();
  });

  adjusters.set(node, (dir) => {
    const want = dir > 0;
    if ((node.getAttribute('aria-checked') === 'true') === want) return;
    node.click();
  });

  switchButtons[key] = node;
  row.append(text, node);
  return row;
}

function setSwitchValue(node, on) {
  node.setAttribute('aria-checked', on ? 'true' : 'false');
  const state = node.querySelector('.switch__state');
  if (state) state.textContent = on ? 'SÌ' : 'NO';
}

function makeRadioGroup(key, name, ariaLabel, options, handler, extraClass) {
  const group = el('div', extraClass ? 'segmented ' + extraClass : 'segmented');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', ariaLabel);

  const inputs = [];
  for (let i = 0; i < options.length; i++) {
    const option = options[i];
    const label = el('label', 'seg');
    const input = document.createElement('input');
    input.type = 'radio';
    input.className = 'seg__input';
    input.name = name;
    input.value = option.value;

    const body = el('span', 'seg__body');
    body.append(el('span', 'seg__label', option.label));
    if (option.hint) body.append(el('span', 'seg__hint', option.hint));

    input.addEventListener('change', () => {
      if (!input.checked) return;
      syncRadioNav(key);
      if (syncing) return;
      handler(option.value);
    });

    adjusters.set(input, (dir) => stepRadio(key, dir));

    label.append(input, body);
    group.append(label);
    inputs.push(input);
  }

  radioGroups[key] = inputs;
  return group;
}

/** Solo l'opzione selezionata resta nella catena di navigazione: il gruppo vale un passo. */
function syncRadioNav(key) {
  const inputs = radioGroups[key];
  if (!inputs) return;
  for (let i = 0; i < inputs.length; i++) {
    if (inputs[i].checked) inputs[i].setAttribute('data-nav', '');
    else inputs[i].removeAttribute('data-nav');
  }
}

function stepRadio(key, dir) {
  const inputs = radioGroups[key];
  if (!inputs || inputs.length === 0) return;
  let index = 0;
  for (let i = 0; i < inputs.length; i++) {
    if (inputs[i].checked) index = i;
  }
  const next = Math.min(inputs.length - 1, Math.max(0, index + dir));
  if (next === index) return;
  for (let i = 0; i < inputs.length; i++) inputs[i].checked = i === next;
  inputs[next].dispatchEvent(new Event('change'));
  inputs[next].focus();
  emit('sfx', { name: 'uiMove' });
}

function setRadioValue(key, value) {
  const inputs = radioGroups[key];
  if (!inputs) return;
  let found = false;
  for (let i = 0; i < inputs.length; i++) {
    const on = inputs[i].value === value;
    inputs[i].checked = on;
    if (on) found = true;
  }
  if (!found && inputs.length > 0) inputs[0].checked = true;
  syncRadioNav(key);
}

function readRadioValue(key, fallback) {
  const inputs = radioGroups[key];
  if (!inputs) return fallback;
  for (let i = 0; i < inputs.length; i++) {
    if (inputs[i].checked) return inputs[i].value;
  }
  return fallback;
}

function makeSection(name, label, modal, labelledBy) {
  const section = el('section', 'screen screen--' + name);
  section.hidden = true;
  if (modal) {
    section.setAttribute('role', 'dialog');
    section.setAttribute('aria-modal', 'true');
  } else {
    section.setAttribute('role', 'region');
  }
  if (labelledBy) section.setAttribute('aria-labelledby', labelledBy);
  else section.setAttribute('aria-label', label);
  screens[name] = section;
  root.append(section);
  return section;
}

function makeHeading(text, id) {
  const node = el('h2', 'panel__title', text);
  if (id) node.id = id;
  return node;
}

function makeDefList(pairs, className) {
  const list = el('dl', className);
  for (let i = 0; i < pairs.length; i++) {
    list.append(el('dt', null, pairs[i][0]));
    list.append(el('dd', null, pairs[i][1]));
  }
  return list;
}

/* ---------------------------------------------------------------- schermata titolo */

function buildTitle() {
  const section = makeSection('title', 'Menu principale', false);
  const inner = el('div', 'screen__inner title');

  const logo = el('h1', 'logo');
  const lineA = el('span', 'logo__line', 'CHROMA');
  lineA.dataset.text = 'CHROMA';
  const lineB = el('span', 'logo__line logo__line--b', 'SWARM');
  lineB.dataset.text = 'SWARM';
  logo.append(lineA, lineB);

  const tagline = el('p', 'tagline', 'Space Invaders × Galaga × Asteroids');

  const menu = el('nav', 'menu');
  menu.setAttribute('aria-label', 'Menu principale');
  const playButton = makeButton('GIOCA', 'btn--primary', () => {
    onStart(normalizeDifficulty(settings.difficulty));
  });
  playButton.setAttribute('data-autofocus', '');
  menu.append(
    playButton,
    makeButton('COME SI GIOCA', '', () => showScreen('howto')),
    makeButton('OPZIONI', '', () => { optionsReturn = 'title'; showScreen('options'); }),
    makeButton('CLASSIFICA', '', () => showScreen('scores')),
  );

  const diffBox = el('div', 'field');
  diffBox.append(el('p', 'field__label', 'DIFFICOLTÀ'));
  diffBox.append(makeRadioGroup('difficulty', 'cs-difficulty', 'Difficoltà', DIFFICULTY_OPTIONS, (value) => {
    settings.difficulty = value;
    pushSettings();
  }, 'segmented--cards'));

  const footer = el('footer', 'credits');
  detectedLine = el('p', 'credits__line', '');
  footer.append(detectedLine);
  footer.append(el('p', 'credits__line',
    'Grafica vettoriale e audio sintetizzati nel browser: nessun file esterno.'));

  inner.append(logo, tagline, menu, diffBox, footer);
  section.append(inner);
  updateDetectedLine();
}

function updateDetectedLine() {
  if (!detectedLine) return;
  const parts = [coarsePointer() ? 'Touch' : 'Tastiera e mouse'];
  if (padConnected) parts.push('Gamepad');
  detectedLine.textContent = 'Comandi rilevati: ' + parts.join(' · ');
}

function refreshPadState() {
  let found = false;
  if (typeof navigator.getGamepads === 'function') {
    const pads = navigator.getGamepads();
    for (let i = 0; i < pads.length; i++) {
      if (pads[i]) found = true;
    }
  }
  padConnected = found;
  updateDetectedLine();
}

/* --------------------------------------------------------------- schermata comandi */

function buildHowto() {
  const section = makeSection('howto', 'Come si gioca', false);
  const inner = el('div', 'screen__inner panel panel--wide');
  inner.append(makeHeading('COME SI GIOCA'));

  const dna = el('div', 'dna');
  for (let i = 0; i < DNA_CARDS.length; i++) {
    const card = el('article', 'dna__card');
    card.dataset.dna = DNA_CARDS[i].slug;
    card.append(el('h3', 'dna__name', DNA_CARDS[i].name));
    card.append(el('p', 'dna__text', DNA_CARDS[i].text));
    dna.append(card);
  }
  inner.append(dna);

  const cols = el('div', 'cmd-grid');
  cols.append(makeCommandColumn('TASTIERA', keyboardRows()));
  cols.append(makeCommandColumn('MOUSE', MOUSE_ROWS));
  cols.append(makeCommandColumn('GAMEPAD', PAD_ROWS));
  cols.append(makeCommandColumn('TOUCH', TOUCH_ROWS));
  inner.append(cols);

  inner.append(el('h3', 'panel__sub', 'CAPSULE'));
  const legend = el('ul', 'legend');
  for (let i = 0; i < POWERUP_LEGEND.length; i++) {
    const item = POWERUP_LEGEND[i];
    const li = el('li', 'legend__item');
    li.dataset.pu = item.slug;
    const chip = el('span', 'legend__chip');
    chip.setAttribute('aria-hidden', 'true');
    chip.append(el('span', 'legend__letter', item.letter));
    li.append(chip);
    const body = el('span', 'legend__body');
    body.append(el('span', 'legend__name', powerupLabel(item.slug) || item.name));
    body.append(el('span', 'legend__desc', item.desc));
    li.append(body);
    legend.append(li);
  }
  inner.append(legend);

  const actions = el('div', 'actions');
  const back = makeButton('INDIETRO', 'btn--primary', () => showScreen('title'), 'uiBack');
  back.setAttribute('data-autofocus', '');
  actions.append(back);
  inner.append(actions);

  section.append(inner);
}

/** Vero se il token di getBindings() è un tasto e non un comando di mouse, pad o touch. */
function isKeyboardKey(key, first) {
  if (NAMED_KEYS.has(key)) return true;
  if (key.length !== 1) return false;
  return first || !PAD_FACE_KEYS.has(key);
}

/**
 * Righe della colonna TASTIERA ricavate da getBindings(): in quell'elenco i tasti stanno in
 * testa e seguono mouse, gamepad e touch, quindi si prende la sequenza iniziale e ci si ferma
 * al primo token che tastiera non è. Le azioni senza tasti (la mira) non danno riga.
 */
function keyboardRows() {
  const bindings = getBindings();
  const rows = [];
  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i];
    const keys = [];
    for (let k = 0; k < b.keys.length; k++) {
      if (!isKeyboardKey(b.keys[k], k === 0)) break;
      keys.push(b.keys[k]);
    }
    if (keys.length > 0) rows.push([keys.join(' / '), b.label]);
  }
  return rows;
}

function makeCommandColumn(title, rows) {
  const col = el('div', 'cmd-col');
  col.append(el('h3', 'cmd-col__title', title));
  col.append(makeDefList(rows, 'cmd-list'));
  return col;
}

/* --------------------------------------------------------------- schermata opzioni */

function buildOptions() {
  const section = makeSection('options', 'Opzioni', true, 'cs-options-title');
  const inner = el('div', 'screen__inner panel panel--wide');
  inner.append(makeHeading('OPZIONI', 'cs-options-title'));

  const grid = el('div', 'opt-grid');

  const audio = el('div', 'opt-group');
  audio.append(el('h3', 'opt-group__title', 'AUDIO'));
  for (let i = 0; i < AUDIO_SLIDERS.length; i++) {
    audio.append(makeSlider(AUDIO_SLIDERS[i].key, AUDIO_SLIDERS[i].label));
  }
  grid.append(audio);

  const video = el('div', 'opt-group');
  video.append(el('h3', 'opt-group__title', 'IMMAGINE'));
  const paletteField = el('div', 'opt-row opt-row--block');
  paletteField.append(el('span', 'opt-label', 'Palette'));
  paletteField.append(makeRadioGroup('palette', 'cs-palette', 'Palette colori', PALETTE_OPTIONS, (value) => {
    settings.palette = value;
    applyChrome();
    pushSettings();
  }, 'segmented--palette'));
  video.append(paletteField);
  for (let i = 0; i < VIDEO_SLIDERS.length; i++) {
    video.append(makeSlider(VIDEO_SLIDERS[i].key, VIDEO_SLIDERS[i].label));
  }
  for (let i = 0; i < VIDEO_SWITCHES.length; i++) {
    const item = VIDEO_SWITCHES[i];
    video.append(makeSwitch(item.key, item.label, item.hint));
  }
  const resField = el('div', 'opt-row opt-row--block');
  resField.append(el('span', 'opt-label', 'Risoluzione'));
  resField.append(makeRadioGroup('renderScale', 'cs-res', 'Risoluzione', RESOLUTION_OPTIONS, (value) => {
    settings.renderScale = value;
    pushSettings();
  }, null));
  resField.append(el('span', 'opt-hint', 'AUTO si adatta al computer. ALTA resta nitida, FLUIDA privilegia i fotogrammi.'));
  video.append(resField);
  grid.append(video);

  const game = el('div', 'opt-group');
  game.append(el('h3', 'opt-group__title', 'GIOCO'));
  for (let i = 0; i < GAME_SWITCHES.length; i++) {
    const item = GAME_SWITCHES[i];
    game.append(makeSwitch(item.key, item.label, item.hint));
  }
  const touchField = el('div', 'opt-row opt-row--block');
  touchField.append(el('span', 'opt-label', 'Controlli touch'));
  touchField.append(makeRadioGroup('touchControls', 'cs-touch', 'Controlli touch', TOUCH_OPTIONS, (value) => {
    settings.touchControls = value;
    pushSettings();
  }, null));
  game.append(touchField);
  grid.append(game);

  inner.append(grid);

  const actions = el('div', 'actions');
  const back = makeButton('INDIETRO', 'btn--primary', () => showScreen(optionsReturn), 'uiBack');
  back.setAttribute('data-autofocus', '');
  actions.append(back);
  inner.append(actions);

  section.append(inner);
}

/* ------------------------------------------------------------- schermata classifica */

function buildScores() {
  const section = makeSection('scores', 'Classifica', false);
  const inner = el('div', 'screen__inner panel');
  inner.append(makeHeading('CLASSIFICA'));

  const table = el('table', 'scores');
  const head = el('thead');
  const headRow = el('tr');
  const heads = ['#', 'NOME', 'PUNTI', 'ONDATA', 'PREC.'];
  for (let i = 0; i < heads.length; i++) {
    const th = el('th', null, heads[i]);
    th.scope = 'col';
    headRow.append(th);
  }
  head.append(headRow);
  scoreTableBody = el('tbody');
  table.append(head, scoreTableBody);
  inner.append(table);

  scoresEmptyEl = el('p', 'empty',
    'Nessun punteggio registrato. La prima ondata aspetta solo te.');
  scoresEmptyEl.hidden = true;
  inner.append(scoresEmptyEl);

  const actions = el('div', 'actions actions--split');
  clearButton = makeButton('CANCELLA CLASSIFICA', 'btn--ghost', () => {
    clearButton.hidden = true;
    clearConfirmEl.hidden = false;
    const yes = clearConfirmEl.querySelector('[data-role="yes"]');
    if (yes) yes.focus();
  });

  clearConfirmEl = el('div', 'confirm');
  clearConfirmEl.hidden = true;
  clearConfirmEl.append(el('span', 'confirm__text', 'Cancellare tutti i punteggi? Non si torna indietro.'));
  const yesButton = makeButton('SÌ, CANCELLA', 'btn--danger', () => {
    clearScores();
    refreshScores();
    resetClearConfirm();
    toast('Classifica cancellata.', 2.4);
    if (scoresBackButton) scoresBackButton.focus();
  });
  yesButton.dataset.role = 'yes';
  const noButton = makeButton('ANNULLA', '', () => {
    resetClearConfirm();
    clearButton.focus();
  }, 'uiBack');
  clearConfirmEl.append(yesButton, noButton);

  scoresBackButton = makeButton('INDIETRO', 'btn--primary', () => showScreen('title'), 'uiBack');
  scoresBackButton.setAttribute('data-autofocus', '');

  actions.append(clearButton, clearConfirmEl, scoresBackButton);
  inner.append(actions);
  section.append(inner);
}

/** Richiude la conferma in linea senza toccare il focus (lo decide chi chiama). */
function resetClearConfirm() {
  if (!clearConfirmEl || !clearButton) return;
  clearConfirmEl.hidden = true;
  clearButton.hidden = false;
}

function refreshScores() {
  if (!scoreTableBody) return;
  const list = loadScores();
  scoreTableBody.textContent = '';
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    const row = el('tr');
    row.append(el('td', 'scores__rank', String(i + 1)));
    row.append(el('td', 'scores__name', entry.name));
    row.append(el('td', 'scores__points', formatNumber(entry.score)));
    row.append(el('td', null, String(entry.wave)));
    row.append(el('td', null, formatPercent(entry.accuracy)));
    scoreTableBody.append(row);
  }
  const empty = list.length === 0;
  scoresEmptyEl.hidden = !empty;
  scoreTableBody.parentNode.hidden = empty;
  if (clearButton) clearButton.disabled = empty;
}

/* ------------------------------------------------------------------ schermata pausa */

function buildPause() {
  const section = makeSection('pause', 'Pausa', true, 'cs-pause-title');
  const inner = el('div', 'screen__inner panel panel--narrow');
  inner.append(makeHeading('PAUSA', 'cs-pause-title'));

  const recap = el('dl', 'recap');
  pauseScoreEl = el('dd', null, '0');
  pauseWaveEl = el('dd', null, '0');
  pauseLivesEl = el('dd', null, '0');
  recap.append(el('dt', null, 'PUNTEGGIO'), pauseScoreEl);
  recap.append(el('dt', null, 'ONDATA'), pauseWaveEl);
  recap.append(el('dt', null, 'VITE'), pauseLivesEl);
  inner.append(recap);

  const menu = el('nav', 'menu menu--compact');
  menu.setAttribute('aria-label', 'Menu di pausa');
  const resume = makeButton('RIPRENDI', 'btn--primary', () => onResume(), 'uiBack');
  resume.setAttribute('data-autofocus', '');
  menu.append(
    resume,
    makeButton('OPZIONI', '', () => { optionsReturn = 'pause'; showScreen('options'); }),
    makeButton('ABBANDONA', 'btn--ghost', () => onQuit()),
  );
  inner.append(menu);
  section.append(inner);
}

/* ------------------------------------------------------------ schermata fine partita */

function buildGameOver() {
  const section = makeSection('gameover', 'Fine partita', true, 'cs-gameover-title');
  const inner = el('div', 'screen__inner panel');
  inner.append(makeHeading('PARTITA FINITA', 'cs-gameover-title'));

  finalScoreEl = el('p', 'final-score', '0');
  finalScoreEl.setAttribute('aria-live', 'polite');
  inner.append(finalScoreEl);

  const stats = el('dl', 'stats');
  const statKeys = [
    ['accuracy', 'PRECISIONE'],
    ['kills', 'UCCISIONI'],
    ['maxCombo', 'COMBO MAX'],
    ['waves', 'ONDATE'],
    ['timeAlive', 'TEMPO'],
  ];
  for (let i = 0; i < statKeys.length; i++) {
    const cell = el('div', 'stats__cell');
    cell.append(el('dt', null, statKeys[i][1]));
    const value = el('dd', null, '0');
    statValues[statKeys[i][0]] = value;
    cell.append(value);
    stats.append(cell);
  }
  inner.append(stats);

  const rankBox = el('div', 'rank');
  rankTitleEl = el('p', 'rank__title', '');
  rankFormEl = document.createElement('form');
  rankFormEl.className = 'rank__form';

  nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'rank__input';
  nameInput.id = 'cs-rank-name';
  nameInput.maxLength = MAX_NAME;
  nameInput.placeholder = 'IL TUO NOME';
  nameInput.autocomplete = 'off';
  nameInput.spellcheck = false;
  nameInput.setAttribute('data-nav', '');
  nameInput.setAttribute('aria-label', 'Nome per la classifica');

  const saveButton = document.createElement('button');
  saveButton.type = 'submit';
  saveButton.className = 'btn btn--primary';
  saveButton.textContent = 'SALVA';
  saveButton.setAttribute('data-nav', '');

  rankFormEl.addEventListener('submit', (event) => {
    event.preventDefault();
    emit('sfx', { name: 'uiConfirm' });
    saveName();
  });
  rankFormEl.append(nameInput, saveButton);
  rankFormEl.hidden = true;

  rankDoneEl = el('p', 'rank__done', '');
  rankDoneEl.hidden = true;

  rankBox.append(rankTitleEl, rankFormEl, rankDoneEl);
  inner.append(rankBox);

  const actions = el('div', 'actions');
  replayButton = makeButton('RIGIOCA', 'btn--primary', () => onRestart());
  actions.append(replayButton, makeButton('MENU', '', () => onQuit(), 'uiBack'));
  inner.append(actions);

  section.append(inner);
}

/**
 * Rinomina la voce gia' registrata da main.js: la classifica viene riscritta per intero
 * mantenendo l'ordine, perche' storage.js non espone una modifica puntuale.
 */
function saveName() {
  if (!placement || placement.rank < 1) return;
  const name = nameInput.value.trim();
  if (name.length === 0) {
    toast('Scrivi un nome per entrare in classifica.', 2.6);
    nameInput.focus();
    return;
  }
  const list = Array.isArray(placement.list) ? placement.list.slice() : loadScores();
  const index = placement.rank - 1;
  if (index < list.length) {
    const entry = list[index];
    list[index] = {
      name,
      score: entry.score,
      wave: entry.wave,
      accuracy: entry.accuracy,
      date: entry.date,
    };
  }
  clearScores();
  for (let i = 0; i < list.length; i++) addScore(list[i]);
  placement = null;
  rankFormEl.hidden = true;
  rankDoneEl.hidden = false;
  rankDoneEl.textContent = name + ' è al ' + (index + 1) + '° posto.';
  toast('Punteggio salvato.', 2.4);
  if (replayButton) replayButton.focus();
}

/* --------------------------------------------------------------------- toast */

function buildToastLayer() {
  toastLayer = el('div', 'toast-layer');
  toastLayer.setAttribute('aria-live', 'polite');
  root.append(toastLayer);
}

/* --------------------------------------------------- mostrare e nascondere schermate */

function showSection(section) {
  const timer = leaveTimers.get(section);
  if (timer) {
    clearTimeout(timer);
    leaveTimers.delete(section);
  }
  section.classList.remove('is-leaving', 'is-entering');
  section.hidden = false;
  if (!animEnabled()) return;
  // Lettura forzata del layout: riavvia l'animazione anche su rientro immediato.
  void section.offsetWidth;
  section.classList.add('is-entering');
}

function hideSection(section) {
  section.classList.remove('is-entering');
  if (!animEnabled()) {
    section.classList.remove('is-leaving');
    section.hidden = true;
    return;
  }
  section.classList.add('is-leaving');
  const timer = setTimeout(() => {
    section.classList.remove('is-leaving');
    section.hidden = true;
    leaveTimers.delete(section);
  }, LEAVE_MS);
  leaveTimers.set(section, timer);
}

function focusInitial(name) {
  const section = screens[name];
  if (!section) return;
  if (name === 'gameover') {
    const target = (!rankFormEl.hidden && !coarsePointer()) ? nameInput : replayButton;
    if (isVisible(target)) {
      target.focus();
      return;
    }
  }
  const remembered = focusMemory.get(name);
  if (remembered && section.contains(remembered) && isVisible(remembered)) {
    remembered.focus();
    return;
  }
  const auto = section.querySelector('[data-autofocus]');
  if (auto && isVisible(auto)) {
    auto.focus();
    return;
  }
  const items = navItems(section);
  if (items.length > 0) items[0].focus();
}

/* ------------------------------------------------------------- navigazione e tasti */

function moveFocus(dir) {
  const section = screens[active];
  if (!section) return;
  const items = navItems(section);
  if (items.length === 0) return;
  const current = items.indexOf(document.activeElement);
  let next;
  if (current < 0) next = dir > 0 ? 0 : items.length - 1;
  else next = (current + dir + items.length) % items.length;
  items[next].focus();
  emit('sfx', { name: 'uiMove' });
}

function adjustFocused(dir) {
  const section = screens[active];
  if (!section) return;
  const node = document.activeElement;
  if (!node || !section.contains(node)) return;
  const fn = adjusters.get(node);
  if (fn) fn(dir);
}

function activateFocused() {
  const section = screens[active];
  if (!section) return;
  // Con Invio il browser ha gia' attivato il controllo: non si clicca due volte.
  if (performance.now() - nativeActivateAt < 300) return;
  const node = document.activeElement;
  if (!node || !section.contains(node)) {
    focusInitial(active);
    return;
  }
  if (node.tagName === 'INPUT' && node.type === 'range') return;
  if (node.tagName === 'INPUT' && node.type === 'text') {
    if (node.form && typeof node.form.requestSubmit === 'function') node.form.requestSubmit();
    return;
  }
  node.click();
}

function goBack() {
  if (active === 'howto' || active === 'scores') {
    emit('sfx', { name: 'uiBack' });
    showScreen('title');
    return;
  }
  if (active === 'options') {
    emit('sfx', { name: 'uiBack' });
    showScreen(optionsReturn);
    return;
  }
  if (active === 'pause') {
    emit('sfx', { name: 'uiBack' });
    onResume();
  }
}

/** Fase di cattura: segna che il browser sta per attivare da solo il controllo a fuoco. */
function onKeyDownCapture(event) {
  if (event.key !== 'Enter') return;
  const node = event.target;
  if (!node || !root.contains(node)) return;
  const tag = node.tagName;
  if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT') nativeActivateAt = performance.now();
}

/** Focus trap: con un overlay aperto il Tab gira in tondo e non esce mai dalla schermata. */
function onKeyDownTrap(event) {
  if (event.key !== 'Tab' || active === 'none' || !built) return;
  const section = screens[active];
  if (!section) return;
  const items = listVisible(section, FOCUSABLE);
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  const current = items.indexOf(document.activeElement);
  if (current < 0) {
    event.preventDefault();
    first.focus();
    return;
  }
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/* ---------------------------------------------------------- conteggio del punteggio */

function stopCount() {
  if (countRaf) {
    cancelAnimationFrame(countRaf);
    countRaf = 0;
  }
}

function stepCount(now) {
  const k = Math.min(1, (now - countStart) / COUNT_MS);
  const eased = 1 - Math.pow(1 - k, 3);
  finalScoreEl.textContent = formatNumber(Math.round(gameOverScore * eased));
  countRaf = k < 1 ? requestAnimationFrame(stepCount) : 0;
}

function startCount() {
  stopCount();
  if (!finalScoreEl) return;
  if (!animEnabled() || gameOverScore <= 0) {
    finalScoreEl.textContent = formatNumber(gameOverScore);
    return;
  }
  finalScoreEl.textContent = '0';
  countStart = performance.now();
  countRaf = requestAnimationFrame(stepCount);
}

/* ------------------------------------------------------------------ impostazioni */

function mergeSettings(source) {
  const out = {};
  const keys = Object.keys(DEFAULT_SETTINGS);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const value = source && typeof source === 'object' ? source[key] : undefined;
    out[key] = value === undefined ? DEFAULT_SETTINGS[key] : value;
  }
  out.difficulty = normalizeDifficulty(out.difficulty);
  return out;
}

function pushSettings() {
  onSettingsChange(Object.assign({}, settings));
}

/** Variabili d'aspetto che dipendono dalle impostazioni: palette e movimento ridotto. */
function applyChrome() {
  if (!root) return;
  root.dataset.palette = settings.palette;
  if (settings.reducedMotion || prefersReducedMotion()) root.dataset.calm = 'on';
  else delete root.dataset.calm;
}

/* ------------------------------------------------------------------------- API */

export function initScreens(opts) {
  root = document.getElementById('ui-root');
  if (!root || built) return;
  const o = opts && typeof opts === 'object' ? opts : {};
  onStart = typeof o.onStart === 'function' ? o.onStart : noop;
  onResume = typeof o.onResume === 'function' ? o.onResume : noop;
  onQuit = typeof o.onQuit === 'function' ? o.onQuit : noop;
  onRestart = typeof o.onRestart === 'function' ? o.onRestart : noop;
  onSettingsChange = typeof o.onSettingsChange === 'function' ? o.onSettingsChange : noop;
  settings = mergeSettings(o.settings);

  buildTitle();
  buildHowto();
  buildOptions();
  buildScores();
  buildPause();
  buildGameOver();
  buildToastLayer();
  built = true;

  root.addEventListener('keydown', onKeyDownCapture, true);
  // Il trap sta sul documento: cattura il Tab anche quando il focus e' finito fuori dall'overlay.
  document.addEventListener('keydown', onKeyDownTrap, true);
  window.addEventListener('gamepadconnected', refreshPadState);
  window.addEventListener('gamepaddisconnected', refreshPadState);

  refreshSettingsUI(settings);
}

export function showScreen(name) {
  if (!built) return;
  const next = SCREEN_NAMES.indexOf(name) >= 0 ? name : 'none';
  if (next === active) return;

  if (active !== 'none') {
    const prev = screens[active];
    const focused = document.activeElement;
    focusMemory.set(active, focused && prev.contains(focused) ? focused : null);
    hideSection(prev);
  }
  if (active === 'gameover') stopCount();
  if (active === 'scores') resetClearConfirm();

  active = next;
  if (next === 'none') return;
  if (next === 'scores') refreshScores();
  showSection(screens[next]);
  focusInitial(next);
  if (next === 'gameover') startCount();
}

export function currentScreen() {
  return active;
}

export function setGameOverData(stats) {
  if (!built) return;
  const s = stats && typeof stats === 'object' ? stats : null;
  gameOverScore = Math.max(0, toInt(s ? s.score : 0, 0));

  statValues.accuracy.textContent = formatPercent(s ? s.accuracy : 0);
  statValues.kills.textContent = formatNumber(Math.max(0, toInt(s ? s.kills : 0, 0)));
  statValues.maxCombo.textContent = 'x' + Math.max(0, toInt(s ? s.maxCombo : 0, 0));
  const waves = s && s.waves !== undefined ? s.waves : (s ? s.wave : 0);
  statValues.waves.textContent = String(Math.max(0, toInt(waves, 0)));
  statValues.timeAlive.textContent = formatTime(s ? s.timeAlive : 0);

  const place = s && s.placement && typeof s.placement === 'object' ? s.placement : null;
  placement = place && toInt(place.rank, -1) >= 1 ? place : null;
  rankDoneEl.hidden = true;
  rankDoneEl.textContent = '';
  if (placement) {
    rankTitleEl.textContent = 'SEI AL ' + placement.rank + '° POSTO — firma il record';
    rankFormEl.hidden = false;
    nameInput.value = '';
  } else {
    rankTitleEl.textContent = 'Niente classifica stavolta: la prossima ondata è già pronta.';
    rankFormEl.hidden = true;
  }

  focusMemory.delete('gameover');
  if (active === 'gameover') {
    startCount();
    focusInitial('gameover');
  } else {
    finalScoreEl.textContent = formatNumber(gameOverScore);
  }
}

export function setPauseData(world) {
  if (!built || !world) return;
  pauseScoreEl.textContent = formatNumber(Math.max(0, toInt(world.score, 0)));
  pauseWaveEl.textContent = String(Math.max(0, toInt(world.wave, 0)));
  pauseLivesEl.textContent = String(Math.max(0, toInt(world.lives, 0)));
}

export function handleInput(input) {
  if (!built || !input || active === 'none') return;
  if (input.backPressed) {
    goBack();
    return;
  }
  if (input.confirmPressed) {
    activateFocused();
    return;
  }
  if (input.upPressed) moveFocus(-1);
  else if (input.downPressed) moveFocus(1);
  if (input.leftPressed) adjustFocused(-1);
  else if (input.rightPressed) adjustFocused(1);
}

export function isOverlayOpen() {
  return active !== 'none';
}

export function refreshSettingsUI(next) {
  if (!built) return;
  settings = mergeSettings(next || settings);
  syncing = true;

  const sliderKeys = Object.keys(sliderInputs);
  for (let i = 0; i < sliderKeys.length; i++) {
    const key = sliderKeys[i];
    const value = Number(settings[key]);
    const percent = Math.round(Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0)) * 20) * 5;
    sliderInputs[key].value = String(percent);
    sliderInputs[key].dispatchEvent(new Event('input'));
  }

  const switchKeys = Object.keys(switchButtons);
  for (let i = 0; i < switchKeys.length; i++) {
    const key = switchKeys[i];
    setSwitchValue(switchButtons[key], settings[key] === true);
  }

  setRadioValue('difficulty', normalizeDifficulty(settings.difficulty));
  setRadioValue('palette', settings.palette);
  setRadioValue('touchControls', settings.touchControls);
  setRadioValue('renderScale', settings.renderScale);

  syncing = false;
  settings.difficulty = readRadioValue('difficulty', 'normale');
  settings.palette = readRadioValue('palette', 'neon');
  settings.touchControls = readRadioValue('touchControls', 'auto');
  settings.renderScale = readRadioValue('renderScale', 'auto');
  applyChrome();
}

export function toast(message, seconds) {
  if (!toastLayer) return;
  const node = el('div', 'toast', String(message));
  toastLayer.append(node);
  while (toastLayer.childElementCount > MAX_TOASTS) toastLayer.firstElementChild.remove();
  const life = Math.max(600, (Number(seconds) || 2.4) * 1000);
  setTimeout(() => {
    node.classList.add('is-out');
    setTimeout(() => node.remove(), 220);
  }, life);
}
