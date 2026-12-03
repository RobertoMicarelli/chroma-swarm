// Sorgente unica del colore di CHROMA SWARM: quattro palette (neon fluo e tre varianti
// accessibili), risoluzione dei token in stringhe hsl() memoizzate e pubblicazione su CSS.
// Ogni token e' una tripletta [tinta, saturazione, luminosita'] in gradi/percentuali.
// Nessuna dipendenza: e' il modulo piu' in basso della catena di rendering.

export const PALETTE_NAMES = ['neon', 'deuteranopia', 'tritanopia', 'highContrast'];

/** Elenco completo dei token: ordine usato per scrivere le variabili CSS. */
const TOKENS = [
  'bg0', 'bg1', 'bg2', 'grid', 'star', 'nebula',
  'player', 'playerGlow', 'thrust', 'shield', 'wing',
  'bulletP', 'bulletLaser', 'bulletHoming', 'bulletE', 'mine',
  'enemy1', 'enemy2', 'enemy3', 'enemy4', 'enemy5', 'enemy6',
  'captor', 'boss', 'bossCore', 'asteroid', 'asteroidHot', 'powerup',
  'ui', 'uiDim', 'uiAccent', 'uiWarn', 'danger', 'combo', 'gold', 'white',
];

/** Token di fondo: il boost di contrasto li scurisce invece di schiarirli. */
const BG_TOKENS = new Set(['bg0', 'bg1', 'bg2', 'grid', 'nebula']);

const FALLBACK = [0, 0, 100];

const PALETTES = {
  // Neon: tutto fluo su viola-nero. Le sei classi nemiche sono separate in tinta
  // (magenta, azzurro, lime, ambra, violetto, rosso) e il giocatore tiene un ciano
  // piu' chiaro e piu' verde di enemy2 per non confondersi con lo sciame.
  neon: {
    bg0: [265, 60, 3], bg1: [275, 55, 7], bg2: [282, 52, 12],
    grid: [288, 70, 26], star: [200, 45, 88], nebula: [305, 85, 20],
    player: [186, 100, 64], playerGlow: [182, 100, 78], thrust: [28, 100, 60],
    shield: [160, 100, 62], wing: [205, 100, 66],
    bulletP: [184, 100, 86], bulletLaser: [300, 100, 68], bulletHoming: [96, 100, 62],
    bulletE: [8, 100, 62], mine: [50, 100, 58],
    enemy1: [320, 100, 62], enemy2: [196, 100, 56], enemy3: [90, 100, 56],
    enemy4: [40, 100, 58], enemy5: [265, 100, 66], enemy6: [0, 100, 60],
    captor: [286, 100, 66], boss: [332, 100, 56], bossCore: [352, 100, 68],
    asteroid: [232, 88, 62], asteroidHot: [18, 100, 60], powerup: [45, 100, 62],
    ui: [0, 0, 96], uiDim: [265, 25, 62], uiAccent: [320, 100, 62], uiWarn: [40, 100, 60],
    danger: [0, 100, 62], combo: [90, 100, 60], gold: [45, 100, 62], white: [0, 0, 100],
  },

  // Deuteranopia: niente opposizione rosso/verde. Tre famiglie (blu, giallo, neutro)
  // incrociate con due livelli di luminosita', cosi' i sei nemici restano distinti
  // anche a tinta non percepita.
  deuteranopia: {
    bg0: [225, 45, 3], bg1: [228, 42, 7], bg2: [230, 40, 12],
    grid: [225, 50, 24], star: [215, 30, 88], nebula: [228, 70, 18],
    player: [200, 60, 88], playerGlow: [200, 40, 96], thrust: [48, 100, 62],
    shield: [205, 100, 74], wing: [212, 100, 72],
    bulletP: [205, 45, 94], bulletLaser: [52, 100, 78], bulletHoming: [212, 100, 74],
    bulletE: [40, 100, 58], mine: [50, 100, 56],
    enemy1: [210, 100, 74], enemy2: [220, 100, 50], enemy3: [52, 100, 70],
    enemy4: [38, 100, 46], enemy5: [220, 16, 92], enemy6: [222, 12, 58],
    captor: [42, 100, 60], boss: [40, 100, 54], bossCore: [55, 100, 78],
    asteroid: [222, 22, 66], asteroidHot: [48, 100, 62], powerup: [52, 100, 66],
    ui: [0, 0, 96], uiDim: [222, 18, 66], uiAccent: [210, 100, 70], uiWarn: [48, 100, 62],
    danger: [45, 100, 58], combo: [55, 100, 70], gold: [52, 100, 66], white: [0, 0, 100],
  },

  // Tritanopia: niente opposizione blu/giallo. Famiglie rosa-rosso, ciano-teal e
  // neutro, sempre con due livelli di luminosita'.
  tritanopia: {
    bg0: [350, 35, 3], bg1: [352, 32, 7], bg2: [355, 30, 12],
    grid: [350, 40, 24], star: [0, 0, 88], nebula: [348, 60, 18],
    player: [180, 45, 90], playerGlow: [180, 30, 97], thrust: [352, 100, 64],
    shield: [180, 100, 76], wing: [186, 100, 60],
    bulletP: [0, 0, 96], bulletLaser: [350, 100, 74], bulletHoming: [180, 100, 70],
    bulletE: [0, 100, 56], mine: [352, 100, 58],
    enemy1: [350, 100, 72], enemy2: [180, 100, 66], enemy3: [0, 0, 94],
    enemy4: [0, 100, 48], enemy5: [186, 100, 44], enemy6: [0, 0, 60],
    captor: [348, 100, 64], boss: [352, 100, 54], bossCore: [0, 0, 96],
    asteroid: [190, 18, 64], asteroidHot: [0, 100, 58], powerup: [350, 100, 76],
    ui: [0, 0, 96], uiDim: [190, 14, 66], uiAccent: [348, 100, 70], uiWarn: [0, 100, 62],
    danger: [0, 100, 60], combo: [180, 100, 74], gold: [0, 0, 94], white: [0, 0, 100],
  },

  // Alto contrasto: quattro sole tinte (ciano, magenta, giallo, bianco) a luminosita'
  // alta su nero pieno, nessun fondo colorato.
  highContrast: {
    bg0: [0, 0, 0], bg1: [0, 0, 3], bg2: [0, 0, 7],
    grid: [0, 0, 26], star: [0, 0, 96], nebula: [0, 0, 8],
    player: [180, 100, 88], playerGlow: [180, 100, 96], thrust: [55, 100, 80],
    shield: [180, 100, 94], wing: [180, 100, 76],
    bulletP: [0, 0, 100], bulletLaser: [300, 100, 84], bulletHoming: [300, 100, 70],
    bulletE: [55, 100, 78], mine: [55, 100, 68],
    enemy1: [300, 100, 78], enemy2: [185, 100, 62], enemy3: [55, 100, 82],
    enemy4: [0, 0, 96], enemy5: [300, 100, 56], enemy6: [48, 100, 58],
    captor: [300, 100, 74], boss: [300, 100, 72], bossCore: [0, 0, 100],
    asteroid: [0, 0, 76], asteroidHot: [55, 100, 80], powerup: [55, 100, 88],
    ui: [0, 0, 100], uiDim: [0, 0, 74], uiAccent: [55, 100, 86], uiWarn: [55, 100, 86],
    danger: [300, 100, 76], combo: [55, 100, 86], gold: [55, 100, 88], white: [0, 0, 100],
  },
};

// Parametri dell'arcobaleno animato per palette: null = rotazione libera della tinta,
// altrimenti [tinta fissa, saturazione, luminosita' minima, luminosita' massima].
const CYCLE_MODE = {
  neon: null,
  deuteranopia: [50, 100, 50, 82],
  tritanopia: [352, 100, 52, 86],
  highContrast: [55, 100, 62, 96],
};

const BOOST_FLOOR = 70;

let paletteName = 'neon';
let active = PALETTES.neon;
let contrastBoost = false;

/** Cache token+alpha -> stringa css. Azzerata a ogni cambio di palette o di boost. */
const tokenCache = new Map();
/** Cache delle triplette hsl quantizzate, condivisa con hsl()/shift()/cycle(). */
const rawCache = new Map();

function clampNum(v, min, max) {
  return v < min ? min : (v > max ? max : v);
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

/** Costruisce (e memoizza) la stringa css per una tripletta gia' quantizzata. */
function buildColor(h, s, l, a) {
  let hh = h % 360;
  if (hh < 0) hh += 360;
  hh = Math.round(hh);
  const ss = Math.round(clampNum(s, 0, 100));
  const ll = Math.round(clampNum(l, 0, 100));
  const aa = clampNum(a, 0, 1);
  const key = hh + ',' + ss + ',' + ll + ',' + aa;
  let out = rawCache.get(key);
  if (out === undefined) {
    out = aa >= 1
      ? 'hsl(' + hh + ' ' + ss + '% ' + ll + '%)'
      : 'hsl(' + hh + ' ' + ss + '% ' + ll + '% / ' + round1(aa * 100) / 100 + ')';
    if (rawCache.size > 4096) rawCache.clear();
    rawCache.set(key, out);
  }
  return out;
}

/** Applica il boost di contrasto alla luminosita' di un token, preservando l'ordine. */
function boostL(token, l) {
  if (!contrastBoost) return l;
  if (BG_TOKENS.has(token)) return l * 0.45;
  return l < BOOST_FLOOR ? l + (BOOST_FLOOR - l) * 0.65 : l;
}

function entryOf(token) {
  return active[token] || FALLBACK;
}

function quantAlpha(alpha) {
  if (!(alpha > 0)) return 0;
  if (alpha >= 1) return 1;
  return Math.round(alpha * 100) / 100;
}

/** Cambia palette attiva; un nome sconosciuto ricade su 'neon'. */
export function setPaletteByName(name) {
  const next = PALETTE_NAMES.indexOf(name) >= 0 ? name : 'neon';
  if (next === paletteName) return;
  paletteName = next;
  active = PALETTES[next];
  tokenCache.clear();
}

export function getPaletteName() {
  return paletteName;
}

/** Colore di un token: memoizzato su chiave token+alpha, chiamabile migliaia di volte. */
export function col(token, alpha = 1) {
  const a = quantAlpha(alpha);
  const key = token + '|' + a;
  let out = tokenCache.get(key);
  if (out === undefined) {
    const e = entryOf(token);
    out = buildColor(e[0], e[1], boostL(token, e[2]), a);
    tokenCache.set(key, out);
  }
  return out;
}

/** Stringa hsl() arbitraria, con la stessa memoizzazione di col(). */
export function hsl(h, s, l, a = 1) {
  return buildColor(h, s, l, quantAlpha(a));
}

/** Tinta del token in gradi 0..360. */
export function hueOf(token) {
  return entryOf(token)[0];
}

/** Stesso token con la tinta ruotata: usato per varianti di uno stesso nemico. */
export function shift(token, deltaHue, alpha = 1) {
  const e = entryOf(token);
  return buildColor(e[0] + deltaHue, e[1], boostL(token, e[2]), quantAlpha(alpha));
}

/**
 * Arcobaleno animato dei power-up e dei titoli. Nella palette neon la tinta oscilla di
 * +/- span attorno a baseHue; nelle palette accessibili la tinta resta fissa e a variare
 * e' la luminosita', cosi' l'effetto resta leggibile senza inventare colori ingannevoli.
 */
export function cycle(baseHue, t, span = 60, alpha = 1) {
  const mode = CYCLE_MODE[paletteName];
  const a = quantAlpha(alpha);
  if (mode === null) {
    const h = baseHue + Math.sin(t) * span;
    const l = boostL('powerup', 62 + Math.sin(t * 2.3) * 6);
    return buildColor(h, 100, l, a);
  }
  const k = (Math.sin(t * 1.6) + 1) * 0.5;
  return buildColor(mode[0], mode[1], mode[2] + (mode[3] - mode[2]) * k, a);
}

/** Pubblica ogni token come --c-<token> sulla radice del documento. */
export function applyPaletteToCSS(root = document.documentElement) {
  if (!root || !root.style) return;
  for (let i = 0; i < TOKENS.length; i++) {
    const token = TOKENS[i];
    root.style.setProperty('--c-' + token, col(token, 1));
  }
}

/** Alza la luminosita' minima dei token (e scurisce i fondi) per l'alto contrasto. */
export function setContrastBoost(on) {
  const next = !!on;
  if (next === contrastBoost) return;
  contrastBoost = next;
  tokenCache.clear();
}
