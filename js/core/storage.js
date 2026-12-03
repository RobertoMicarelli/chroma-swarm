// Persistenza locale di CHROMA SWARM: impostazioni, classifica e profilo.
// Usa solo localStorage con prefisso 'chroma-swarm:' e degrada su una copia in
// memoria quando lo storage non e' disponibile (modalita' privata, quota piena).
// Nessuna dipendenza da altri moduli; nessun dato personale lascia il browser.

const PREFIX = 'chroma-swarm:';
const KEY_SETTINGS = PREFIX + 'settings';
const KEY_SCORES = PREFIX + 'scores';
const KEY_PROFILE = PREFIX + 'profile';
const KEY_PROBE = PREFIX + 'probe';

const MAX_SCORES = 10;
const MAX_NAME = 12;
const MAX_DATE = 40;
const BIG = 1e9;

export const DEFAULT_SETTINGS = {
  master: 0.8, music: 0.6, sfx: 0.9,
  palette: 'neon', reducedMotion: false, highContrast: false,
  shake: 1, bloom: 0.75, scanlines: true, grain: 0.3, trails: 0.6,
  showFps: false, touchControls: 'auto', renderScale: 'auto',
  difficulty: 'normale', seenTutorial: false,
};

/** Valori ammessi per i campi a dominio chiuso. */
const PALETTE_VALUES = ['neon', 'deuteranopia', 'tritanopia', 'highContrast'];
const TOUCH_VALUES = ['auto', 'on', 'off'];
const RENDER_SCALE_VALUES = ['auto', 'alta', 'prestazioni'];
// Le chiavi sono quelle di DIFFICULTIES in game/state.js e dei radio della UI.
const DIFFICULTY_VALUES = ['facile', 'normale', 'veterano'];

/** Schema di validazione: tipo e dominio di ogni impostazione. */
const SETTINGS_SCHEMA = {
  master: { type: 'number', min: 0, max: 1 },
  music: { type: 'number', min: 0, max: 1 },
  sfx: { type: 'number', min: 0, max: 1 },
  palette: { type: 'enum', values: PALETTE_VALUES },
  reducedMotion: { type: 'boolean' },
  highContrast: { type: 'boolean' },
  shake: { type: 'number', min: 0, max: 1 },
  bloom: { type: 'number', min: 0, max: 1 },
  scanlines: { type: 'boolean' },
  grain: { type: 'number', min: 0, max: 1 },
  trails: { type: 'number', min: 0, max: 1 },
  showFps: { type: 'boolean' },
  touchControls: { type: 'enum', values: TOUCH_VALUES },
  renderScale: { type: 'enum', values: RENDER_SCALE_VALUES },
  difficulty: { type: 'enum', values: DIFFICULTY_VALUES },
  seenTutorial: { type: 'boolean' },
};

const DEFAULT_PROFILE = { runs: 0, bestWave: 0, totalKills: 0, totalTime: 0 };

/** Copia in memoria: tiene in piedi la sessione anche senza localStorage. */
const memory = new Map();
/** Chiavi la cui ultima scrittura e' fallita: per quelle la memoria vince. */
const memoryWins = new Set();

let probed = false;
let available = false;
let store = null;

// --- accesso grezzo -------------------------------------------------------

function probeStorage() {
  probed = true;
  available = false;
  store = null;
  try {
    const ls = globalThis.localStorage;
    if (!ls) return;
    ls.setItem(KEY_PROBE, '1');
    ls.removeItem(KEY_PROBE);
    store = ls;
    available = true;
  } catch {
    available = false;
    store = null;
  }
}

function readRaw(key) {
  if (!memoryWins.has(key) && isStorageAvailable()) {
    try {
      const value = store.getItem(key);
      if (typeof value === 'string') return value;
    } catch {
      memoryWins.add(key);
    }
  }
  const cached = memory.get(key);
  return typeof cached === 'string' ? cached : null;
}

function writeRaw(key, value) {
  memory.set(key, value);
  if (!isStorageAvailable()) return false;
  try {
    store.setItem(key, value);
    memoryWins.delete(key);
    return true;
  } catch {
    // Quota piena o permessi negati: la sessione continua sulla copia in memoria.
    memoryWins.add(key);
    return false;
  }
}

function removeRaw(key) {
  memory.delete(key);
  memoryWins.delete(key);
  if (!isStorageAvailable()) return;
  try {
    store.removeItem(key);
  } catch {
    memoryWins.add(key);
  }
}

function parseJson(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// --- validazione ----------------------------------------------------------

function validNumber(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value < min || value > max) return fallback;
  return value;
}

function validCount(value, fallback) {
  const n = validNumber(value, 0, BIG, fallback);
  return Math.floor(n);
}

function validField(value, rule, fallback) {
  if (rule.type === 'boolean') return typeof value === 'boolean' ? value : fallback;
  if (rule.type === 'number') return validNumber(value, rule.min, rule.max, fallback);
  if (typeof value === 'string' && rule.values.indexOf(value) !== -1) return value;
  return fallback;
}

/** Ripulisce il nome: niente controlli, niente '<' o '>', al massimo 12 caratteri. */
function cleanName(value) {
  let name = typeof value === 'string' ? value : '';
  name = name.replace(/[<>]/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (name.length > MAX_NAME) name = name.slice(0, MAX_NAME).trim();
  return name.length > 0 ? name : 'ANONIMO';
}

function cleanDate(value, useNow) {
  if (typeof value === 'string' && value.length > 0 && value.length <= MAX_DATE) return value;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value).toISOString();
  }
  return useNow ? new Date().toISOString() : '';
}

/** Normalizza una voce di classifica; null se il punteggio non e' utilizzabile. */
function cleanEntry(raw, isNew) {
  if (!raw || typeof raw !== 'object') return null;
  const score = validNumber(raw.score, 0, BIG, -1);
  if (score < 0) return null;
  return {
    name: cleanName(raw.name),
    score: Math.floor(score),
    wave: validCount(raw.wave, 0),
    accuracy: validNumber(raw.accuracy, 0, 100, 0),
    date: cleanDate(raw.date, isNew === true),
  };
}

function byScoreDesc(a, b) {
  return b.score - a.score;
}

function readSettingsObject() {
  const data = parseJson(readRaw(KEY_SETTINGS));
  return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
}

function normalizeSettings(source) {
  const out = {};
  const keys = Object.keys(DEFAULT_SETTINGS);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const value = source ? source[key] : undefined;
    out[key] = validField(value, SETTINGS_SCHEMA[key], DEFAULT_SETTINGS[key]);
  }
  return out;
}

// --- API ------------------------------------------------------------------

export function isStorageAvailable() {
  if (!probed) probeStorage();
  return available;
}

export function loadSettings() {
  return normalizeSettings(readSettingsObject());
}

export function saveSettings(settings) {
  const clean = normalizeSettings(settings && typeof settings === 'object' ? settings : null);
  writeRaw(KEY_SETTINGS, JSON.stringify(clean));
  return clean;
}

export function resetSettings() {
  removeRaw(KEY_SETTINGS);
  return normalizeSettings(null);
}

export function loadScores() {
  const data = parseJson(readRaw(KEY_SCORES));
  const list = [];
  if (Array.isArray(data)) {
    for (let i = 0; i < data.length; i++) {
      const entry = cleanEntry(data[i], false);
      if (entry) list.push(entry);
    }
  }
  list.sort(byScoreDesc);
  if (list.length > MAX_SCORES) list.length = MAX_SCORES;
  return list;
}

export function addScore(entry) {
  const list = loadScores();
  const clean = cleanEntry(entry, true);
  if (!clean) return { rank: -1, list };
  list.push(clean);
  // Sort stabile: a parita' di punteggio la voce nuova resta sotto le precedenti.
  list.sort(byScoreDesc);
  if (list.length > MAX_SCORES) list.length = MAX_SCORES;
  const index = list.indexOf(clean);
  writeRaw(KEY_SCORES, JSON.stringify(list));
  return { rank: index === -1 ? -1 : index + 1, list };
}

export function clearScores() {
  removeRaw(KEY_SCORES);
  return [];
}

export function loadProfile() {
  const data = parseJson(readRaw(KEY_PROFILE));
  const source = data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  return {
    runs: validCount(source ? source.runs : undefined, DEFAULT_PROFILE.runs),
    bestWave: validCount(source ? source.bestWave : undefined, DEFAULT_PROFILE.bestWave),
    totalKills: validCount(source ? source.totalKills : undefined, DEFAULT_PROFILE.totalKills),
    totalTime: validNumber(source ? source.totalTime : undefined, 0, BIG, DEFAULT_PROFILE.totalTime),
  };
}

export function updateProfile(patch) {
  const profile = loadProfile();
  if (patch && typeof patch === 'object') {
    if ('runs' in patch) profile.runs = validCount(patch.runs, profile.runs);
    if ('bestWave' in patch) profile.bestWave = validCount(patch.bestWave, profile.bestWave);
    if ('totalKills' in patch) profile.totalKills = validCount(patch.totalKills, profile.totalKills);
    if ('totalTime' in patch) profile.totalTime = validNumber(patch.totalTime, 0, BIG, profile.totalTime);
  }
  writeRaw(KEY_PROFILE, JSON.stringify(profile));
  return profile;
}
