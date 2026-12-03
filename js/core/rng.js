// Generatore pseudo-casuale deterministico (mulberry32) per tutta la logica di gioco:
// stesso seme, stessa partita. Sostituisce Math.random() fuori dai moduli di effetti.
// Dipende da: ./math.js (solo TAU).

import { TAU } from './math.js';

/**
 * Crea un generatore deterministico a partire da un seme intero.
 * Ritorna { seed, next, range, int, pick, chance, sign, angle, gauss }.
 */
export function makeRng(seed = 1) {
  const initial = seed >>> 0;
  let state = initial;
  // Valore gaussiano di scorta prodotto dalla coppia Box-Muller precedente.
  let spare = 0;
  let hasSpare = false;

  function next() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function range(a, b) {
    return a + (b - a) * next();
  }

  /** Intero fra a e b, estremi inclusi. */
  function int(a, b) {
    const lo = Math.ceil(Math.min(a, b));
    const hi = Math.floor(Math.max(a, b));
    if (hi < lo) return lo;
    const v = lo + Math.floor(next() * (hi - lo + 1));
    return v > hi ? hi : v;
  }

  function pick(arr) {
    if (!arr || arr.length === 0) return undefined;
    return arr[Math.floor(next() * arr.length) % arr.length];
  }

  function chance(p) {
    return next() < p;
  }

  function sign() {
    return next() < 0.5 ? -1 : 1;
  }

  function angle() {
    return next() * TAU;
  }

  /** Normale standard (media 0, deviazione 1) con la trasformata di Box-Muller. */
  function gauss() {
    if (hasSpare) {
      hasSpare = false;
      return spare;
    }
    // 1 - next() evita il log(0).
    const u = 1 - next();
    const v = next();
    const mag = Math.sqrt(-2 * Math.log(u));
    spare = mag * Math.sin(TAU * v);
    hasSpare = true;
    return mag * Math.cos(TAU * v);
  }

  return { seed: initial, next, range, int, pick, chance, sign, angle, gauss };
}

/** Converte una stringa in un seme uint32 stabile (FNV-1a). */
export function hashSeed(str) {
  const s = String(str);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h >>>= 0;
  return h === 0 ? 0x9e3779b9 : h;
}
