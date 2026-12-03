// Primitive neon condivise: ogni modulo del gioco disegna solo con queste, cosi' il
// linguaggio visivo resta uno solo. Il look e' il doppio tratto (alone largo e trasparente
// + nucleo sottile quasi bianco con shadowBlur) che fa sembrare ogni linea un tubo al neon.
// Dipende da: ../core/math.js (TAU, VIEW_W, VIEW_H, clamp) e ./palette.js (col, hsl).

import { TAU, VIEW_W, VIEW_H, clamp } from '../core/math.js';
import { col, hsl } from './palette.js';

/** Moltiplicatore globale del bagliore: 1 pieno, 0 solo nucleo (modalita' prestazioni). */
let glowScale = 1;
// Raggi di bagliore in pixel della scena: vedi setGlowPixelScale.
let glowPx = 1;

const EMPTY = {};
const NO_DASH = [];
const DASH_PAIR = [0, 0];
const HALO_ALPHA = 0.21;

const HAS_LETTER_SPACING = typeof CanvasRenderingContext2D !== 'undefined'
  && 'letterSpacing' in CanvasRenderingContext2D.prototype;

const HSL_RE = /hsl\(\s*(-?[\d.]+)(?:deg)?\s*,?\s*([\d.]+)%\s*,?\s*([\d.]+)%\s*(?:[/,]\s*([\d.]+)%?)?\s*\)/;

const parseCache = new Map();
const coreCache = new Map();
const dotCache = new Map();
const fontCache = new Map();

/** Scompone una stringa hsl() nelle sue componenti; null se il formato e' altro. */
function parseHsl(color) {
  let p = parseCache.get(color);
  if (p === undefined) {
    const m = HSL_RE.exec(color);
    p = m
      ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])]
      : null;
    if (parseCache.size > 2048) parseCache.clear();
    parseCache.set(color, p);
  }
  return p;
}

/** Variante schiarita e desaturata del colore: e' il nucleo incandescente del tubo. */
function coreColor(color) {
  let c = coreCache.get(color);
  if (c === undefined) {
    const p = parseHsl(color);
    c = p ? hsl(p[0], p[1] * 0.86, Math.min(96, p[2] + 16), p[3]) : color;
    if (coreCache.size > 2048) coreCache.clear();
    coreCache.set(color, c);
  }
  return c;
}

// Tetto della cache degli sprite: oltre si sfratta il meno recente, uno per volta.
const DOT_CACHE_MAX = 384;

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Sprite radiale del blob luminoso, cachato per colore + raggio intero. */
function dotSprite(color, r) {
  const key = color + '|' + r;
  let sprite = dotCache.get(key);
  if (sprite === undefined) {
    const size = r * 2 + 2;
    sprite = makeCanvas(size, size);
    const c2 = sprite.getContext('2d');
    const cx = r + 1;
    const grad = c2.createRadialGradient(cx, cx, 0, cx, cx, r);
    const p = parseHsl(color);
    if (p) {
      grad.addColorStop(0, hsl(p[0], p[1] * 0.45, Math.min(98, p[2] + 32), p[3]));
      grad.addColorStop(0.22, hsl(p[0], p[1], Math.min(94, p[2] + 12), p[3] * 0.82));
      grad.addColorStop(0.55, hsl(p[0], p[1], p[2], p[3] * 0.32));
      grad.addColorStop(1, hsl(p[0], p[1], p[2], 0));
    } else {
      grad.addColorStop(0, color);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
    }
    c2.fillStyle = grad;
    c2.fillRect(0, 0, size, size);
    // LRU vero. Con clear() la cache si azzerava di colpo e i 192 sprite successivi andavano
    // tutti rigenerati, ciascuno con una canvas e un gradiente radiale: succedeva proprio nei
    // frame di esplosione, cioe' quelli che gia' costavano di piu'. Una Map conserva l'ordine
    // di inserimento, quindi la prima chiave e' sempre la meno recente.
    while (dotCache.size >= DOT_CACHE_MAX) {
      const oldest = dotCache.keys().next().value;
      if (oldest === undefined) break;
      dotCache.delete(oldest);
    }
    dotCache.set(key, sprite);
  }
  return sprite;
}

function fontOf(weight, size, family) {
  const key = weight + '|' + size + '|' + family;
  let f = fontCache.get(key);
  if (f === undefined) {
    f = weight + ' ' + size + 'px "' + family + '", "Avenir Next", "Segoe UI", system-ui, sans-serif';
    while (fontCache.size >= 128) {
      const oldest = fontCache.keys().next().value;
      if (oldest === undefined) break;
      fontCache.delete(oldest);
    }
    fontCache.set(key, f);
  }
  return f;
}

/** Percorso rettangolare con angoli raccordati (raggio 0 = rettangolo secco). */
function roundRectPath(ctx, x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius, Math.abs(w) * 0.5, Math.abs(h) * 0.5));
  ctx.beginPath();
  if (r <= 0.01) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Dipinge il percorso gia' costruito: riempimento opzionale, poi alone largo e
 * trasparente, poi nucleo sottile. Ripristina globalAlpha e azzera shadowBlur.
 */
function paintPath(ctx, color, width, glow, fill, fillAlpha) {
  const g = glowScale;
  const baseAlpha = ctx.globalAlpha;
  if (fill) {
    ctx.globalAlpha = baseAlpha * fillAlpha;
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.globalAlpha = baseAlpha;
  }
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.shadowColor = color;
  if (g > 0.01) {
    ctx.globalAlpha = baseAlpha * HALO_ALPHA * (0.45 + 0.55 * g);
    ctx.lineWidth = width * (1 + 1.7 * g);
    ctx.strokeStyle = color;
    ctx.shadowBlur = glow * g * glowPx;
    ctx.stroke();
    ctx.globalAlpha = baseAlpha;
    ctx.lineWidth = width;
    ctx.strokeStyle = coreColor(color);
    ctx.shadowBlur = 0;
    ctx.stroke();
  } else {
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.shadowBlur = 0;
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
}

/** Imposta il tratteggio; ritorna true se andra' ripristinato dopo il disegno. */
function applyDash(ctx, dash) {
  if (dash === undefined || dash === null || dash === false) return false;
  if (typeof dash === 'number') {
    DASH_PAIR[0] = dash;
    DASH_PAIR[1] = dash;
    ctx.setLineDash(DASH_PAIR);
  } else {
    ctx.setLineDash(dash);
  }
  return true;
}

/** Testo in due passate: alone colorato + nucleo chiaro. */
function textPass(ctx, str, x, y, color, glow, g) {
  if (g > 0.01) {
    const baseAlpha = ctx.globalAlpha;
    ctx.shadowColor = color;
    ctx.globalAlpha = baseAlpha * 0.85;
    ctx.fillStyle = color;
    ctx.shadowBlur = glow * g * glowPx;
    ctx.fillText(str, x, y);
    ctx.globalAlpha = baseAlpha;
    ctx.fillStyle = coreColor(color);
    ctx.shadowBlur = 0;
    ctx.fillText(str, x, y);
  } else {
    ctx.fillStyle = color;
    ctx.shadowBlur = 0;
    ctx.fillText(str, x, y);
  }
  ctx.shadowBlur = 0;
}

/** 0..1: scala shadowBlur e la larghezza dell'alone. A 0 resta solo il nucleo. */
export function setGlobalGlow(multiplier) {
  glowScale = clamp(multiplier, 0, 1);
}

/**
 * Converte i raggi di bagliore nei pixel della scena corrente. shadowBlur, per specifica,
 * NON e' trasformato dalla matrice del contesto: senza questa correzione, cambiando la
 * risoluzione di rendering gli aloni cambierebbero larghezza apparente di nascosto.
 * Il riferimento e' la vecchia scena a supersample 2, dove un glow 14 valeva 7 unita' logiche.
 */
export function setGlowPixelScale(s) {
  glowPx = clamp(s, 0.2, 4);
}

export function neonLine(ctx, x1, y1, x2, y2, color, width = 2, glow = 12) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  paintPath(ctx, color, width, glow, null, 0);
}

export function neonPath(ctx, pts, color, opts) {
  const n = pts.length;
  if (n < 2) return;
  const o = opts || EMPTY;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < n; i++) ctx.lineTo(pts[i].x, pts[i].y);
  if (o.close) ctx.closePath();
  paintPath(ctx, color, o.width ?? 2, o.glow ?? 12, o.fill ?? null, o.fillAlpha ?? 0.15);
}

export function neonPoly(ctx, x, y, radius, sides, angle, color, opts) {
  const n = Math.max(3, sides | 0);
  const o = opts || EMPTY;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const a = angle + (i / n) * TAU;
    const px = x + Math.cos(a) * radius;
    const py = y + Math.sin(a) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  paintPath(ctx, color, o.width ?? 2, o.glow ?? 12, o.fill ?? null, o.fillAlpha ?? 0.15);
}

export function neonCircle(ctx, x, y, r, color, opts) {
  const o = opts || EMPTY;
  const dashed = applyDash(ctx, o.dash);
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.1, r), 0, TAU);
  paintPath(ctx, color, o.width ?? 2, o.glow ?? 12, o.fill ?? null, o.fillAlpha ?? 0.15);
  if (dashed) ctx.setLineDash(NO_DASH);
}

export function neonArc(ctx, x, y, r, a0, a1, color, opts) {
  const o = opts || EMPTY;
  const dashed = applyDash(ctx, o.dash);
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.1, r), a0, a1);
  paintPath(ctx, color, o.width ?? 2, o.glow ?? 12, null, 0);
  if (dashed) ctx.setLineDash(NO_DASH);
}

export function neonRect(ctx, x, y, w, h, color, opts) {
  const o = opts || EMPTY;
  const dashed = applyDash(ctx, o.dash);
  roundRectPath(ctx, x, y, w, h, o.radius ?? 0);
  paintPath(ctx, color, o.width ?? 2, o.glow ?? 12, o.fill ?? null, o.fillAlpha ?? 0.15);
  if (dashed) ctx.setLineDash(NO_DASH);
}

/** Blob radiale additivo: sprite cachato, nessun gradiente ricreato per frame. */
export function neonDot(ctx, x, y, r, color, intensity = 1) {
  const rr = Math.max(1, Math.min(160, Math.round(r)));
  const sprite = dotSprite(color, rr);
  const prevOp = ctx.globalCompositeOperation;
  const prevAlpha = ctx.globalAlpha;
  const a = clamp(prevAlpha * intensity * (0.55 + 0.45 * glowScale), 0, 1);
  if (a > 0.004) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = a;
    ctx.drawImage(sprite, x - rr - 1, y - rr - 1);
    ctx.globalAlpha = prevAlpha;
    ctx.globalCompositeOperation = prevOp;
  }
}

export function neonText(ctx, text, x, y, opts) {
  const str = String(text);
  if (str.length === 0) return;
  const o = opts || EMPTY;
  const size = o.size ?? 24;
  const color = o.color ?? col('ui');
  const glow = o.glow ?? 14;
  const align = o.align ?? 'center';
  const spacing = o.letterSpacing ?? 0;
  const g = glowScale;
  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * clamp(o.alpha ?? 1, 0, 1);
  ctx.font = fontOf(o.weight ?? 700, size, o.font ?? 'Orbitron');
  ctx.textBaseline = o.baseline ?? 'middle';
  if (spacing === 0) {
    ctx.textAlign = align;
    textPass(ctx, str, x, y, color, glow, g);
  } else if (HAS_LETTER_SPACING) {
    ctx.letterSpacing = spacing + 'px';
    ctx.textAlign = align;
    textPass(ctx, str, x, y, color, glow, g);
    ctx.letterSpacing = '0px';
  } else {
    // Senza supporto nativo si misura e si disegna carattere per carattere.
    let total = -spacing;
    for (let i = 0; i < str.length; i++) total += ctx.measureText(str[i]).width + spacing;
    let px = x;
    if (align === 'center') px = x - total * 0.5;
    else if (align === 'right' || align === 'end') px = x - total;
    ctx.textAlign = 'left';
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      textPass(ctx, ch, px, y, color, glow, g);
      px += ctx.measureText(ch).width + spacing;
    }
  }
  ctx.globalAlpha = prevAlpha;
}

export function neonBar(ctx, x, y, w, h, fill01, color, opts) {
  const o = opts || EMPTY;
  const width = o.width ?? 2;
  const glow = o.glow ?? 10;
  const radius = o.radius ?? Math.min(4, h * 0.5);
  roundRectPath(ctx, x, y, w, h, radius);
  paintPath(ctx, color, width, glow * 0.6, null, 0);
  const pad = width + 1;
  const inner = (w - pad * 2) * clamp(fill01, 0, 1);
  if (inner > 0.6) {
    roundRectPath(ctx, x + pad, y + pad, inner, h - pad * 2, Math.max(0, radius - pad));
    const prevAlpha = ctx.globalAlpha;
    ctx.globalAlpha = prevAlpha * 0.82;
    ctx.fillStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = glow * glowScale * glowPx;
    ctx.fill();
    ctx.globalAlpha = prevAlpha * 0.9;
    ctx.fillStyle = coreColor(color);
    ctx.shadowBlur = 0;
    ctx.fillRect(x + pad, y + pad, inner, Math.max(1, (h - pad * 2) * 0.22));
    ctx.globalAlpha = prevAlpha;
  }
}

const wrapXs = new Float64Array(2);
const wrapYs = new Float64Array(2);

/**
 * Chiama drawFn(px, py) da 1 a 4 volte con le coordinate assolute delle repliche
 * necessarie vicino ai bordi del toro. E' la funzione piu' chiamata del gioco:
 * riusa due buffer interni e non alloca nulla.
 */
export function wrapDraw(ctx, x, y, radius, drawFn) {
  let nx = 1;
  let ny = 1;
  wrapXs[0] = x;
  wrapYs[0] = y;
  if (x - radius < 0) { wrapXs[1] = x + VIEW_W; nx = 2; }
  else if (x + radius > VIEW_W) { wrapXs[1] = x - VIEW_W; nx = 2; }
  if (y - radius < 0) { wrapYs[1] = y + VIEW_H; ny = 2; }
  else if (y + radius > VIEW_H) { wrapYs[1] = y - VIEW_H; ny = 2; }
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) drawFn(wrapXs[i], wrapYs[j]);
  }
}

export function withAdditive(ctx, fn) {
  const prev = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = 'lighter';
  try {
    fn(ctx);
  } finally {
    ctx.globalCompositeOperation = prev;
  }
}

const shakeVec = { x: 0, y: 0 };

/** Micro-jitter deterministico. Ritorna un oggetto riusato: leggerlo subito, non tenerlo. */
export function shakeOffset(amount, t) {
  shakeVec.x = Math.sin(t * 37.1) * Math.sin(t * 11.7) * amount;
  shakeVec.y = Math.cos(t * 29.3) * Math.sin(t * 13.9) * amount;
  return shakeVec;
}
