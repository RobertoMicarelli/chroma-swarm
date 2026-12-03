// Primitive matematiche condivise da tutto il gioco: clamp/lerp/damp, wrap sul toro 1280x720,
// angoli, collisioni a cerchi (con e senza wrap), spline Catmull-Rom, Bezier cubica,
// test punto-poligono e curve di easing.
// Modulo base: non dipende da nessun altro file.

export const TAU = Math.PI * 2;
export const VIEW_W = 1280;
export const VIEW_H = 720;

const PI = Math.PI;

/** Punto di appoggio interno: evita allocazioni nei calcoli ripetuti (es. splineLength). */
const scratch = { x: 0, y: 0 };

export function clamp(v, min, max) {
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** Smoothing esponenziale indipendente dal frame-rate: lambda = velocita' di avvicinamento. */
export function damp(a, b, lambda, dt) {
  return b + (a - b) * Math.exp(-lambda * dt);
}

/** Riporta v dentro l'intervallo [min, max) anche se e' fuori di piu' giri. */
export function wrapValue(v, min, max) {
  const span = max - min;
  if (span <= 0) return min;
  let r = (v - min) % span;
  if (r < 0) r += span;
  return min + r;
}

/** Muta e.x / e.y portandoli dentro il toro e ritorna la stessa entita'. */
export function wrapPosition(e, w = VIEW_W, h = VIEW_H) {
  e.x = wrapValue(e.x, 0, w);
  e.y = wrapValue(e.y, 0, h);
  return e;
}

/** Componente piu' corta di uno spostamento su un asse ciclico di lunghezza size. */
function shortestSpan(d, size) {
  if (!(size > 0)) return d;
  const half = size * 0.5;
  let r = d % size;
  if (r > half) r -= size;
  else if (r < -half) r += size;
  return r;
}

/** Vettore piu' corto da A a B sul toro: attraversa i bordi quando conviene. */
export function wrappedDelta(ax, ay, bx, by, w = VIEW_W, h = VIEW_H) {
  return { dx: shortestSpan(bx - ax, w), dy: shortestSpan(by - ay, h) };
}

export function wrappedDist(ax, ay, bx, by, w = VIEW_W, h = VIEW_H) {
  const dx = shortestSpan(bx - ax, w);
  const dy = shortestSpan(by - ay, h);
  return Math.sqrt(dx * dx + dy * dy);
}

export function angleTo(ax, ay, bx, by) {
  return Math.atan2(by - ay, bx - ax);
}

/** Differenza angolare minima, risultato in [-PI, PI]. */
export function shortestAngle(from, to) {
  return wrapValue(to - from + PI, 0, TAU) - PI;
}

/** Ruota da `from` verso `to` di al massimo maxStep radianti; risultato normalizzato. */
export function approachAngle(from, to, maxStep) {
  const d = shortestAngle(from, to);
  if (Math.abs(d) <= maxStep) return wrapValue(to + PI, 0, TAU) - PI;
  const next = from + (d > 0 ? maxStep : -maxStep);
  return wrapValue(next + PI, 0, TAU) - PI;
}

export function circleHit(ax, ay, ar, bx, by, br) {
  const dx = bx - ax;
  const dy = by - ay;
  const r = ar + br;
  return dx * dx + dy * dy <= r * r;
}

export function wrappedCircleHit(ax, ay, ar, bx, by, br, w = VIEW_W, h = VIEW_H) {
  const dx = shortestSpan(bx - ax, w);
  const dy = shortestSpan(by - ay, h);
  const r = ar + br;
  return dx * dx + dy * dy <= r * r;
}

/** Catmull-Rom uniforme sul segmento p1->p2, scrivendo il risultato in out. */
function catmullRomInto(p0, p1, p2, p3, t, out) {
  const t2 = t * t;
  const t3 = t2 * t;
  out.x = 0.5 * (2 * p1.x + (-p0.x + p2.x) * t
    + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2
    + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
  out.y = 0.5 * (2 * p1.y + (-p0.y + p2.y) * t
    + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2
    + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
  return out;
}

export function catmullRom(p0, p1, p2, p3, t) {
  return catmullRomInto(p0, p1, p2, p3, t, { x: 0, y: 0 });
}

/** Campiona la polilinea come spline Catmull-Rom duplicando gli estremi; t in 0..1. */
function sampleSplineInto(points, t, out) {
  const n = points.length;
  if (n === 0) {
    out.x = 0;
    out.y = 0;
    return out;
  }
  if (n === 1) {
    out.x = points[0].x;
    out.y = points[0].y;
    return out;
  }
  const segs = n - 1;
  const u = clamp(t, 0, 1) * segs;
  let i = Math.floor(u);
  if (i >= segs) i = segs - 1;
  const local = u - i;
  const p0 = points[i > 0 ? i - 1 : 0];
  const p1 = points[i];
  const p2 = points[i + 1];
  const p3 = points[i + 2 < n ? i + 2 : n - 1];
  return catmullRomInto(p0, p1, p2, p3, local, out);
}

export function sampleSpline(points, t) {
  return sampleSplineInto(points, t, { x: 0, y: 0 });
}

/** Lunghezza approssimata della spline, campionata in `steps` tratti. */
export function splineLength(points, steps = 64) {
  if (!points || points.length < 2) return 0;
  const s = steps > 1 ? Math.floor(steps) : 1;
  sampleSplineInto(points, 0, scratch);
  let px = scratch.x;
  let py = scratch.y;
  let total = 0;
  for (let i = 1; i <= s; i++) {
    sampleSplineInto(points, i / s, scratch);
    const dx = scratch.x - px;
    const dy = scratch.y - py;
    total += Math.sqrt(dx * dx + dy * dy);
    px = scratch.x;
    py = scratch.y;
  }
  return total;
}

/** Bezier cubica su quattro punti di controllo. */
export function bezier3(p0, p1, p2, p3, t) {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

/** Ray casting orizzontale: true se il punto cade dentro il poligono. */
export function pointInPoly(px, py, verts) {
  const n = verts.length;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = verts[i].x;
    const yi = verts[i].y;
    const xj = verts[j].x;
    const yj = verts[j].y;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Clamp di comodo per le curve di easing. */
function c01(t) {
  if (t < 0) return 0;
  if (t > 1) return 1;
  return t;
}

function bounceOut(t) {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (t < 1 / d1) return n1 * t * t;
  if (t < 2 / d1) {
    const u = t - 1.5 / d1;
    return n1 * u * u + 0.75;
  }
  if (t < 2.5 / d1) {
    const u = t - 2.25 / d1;
    return n1 * u * u + 0.9375;
  }
  const u = t - 2.625 / d1;
  return n1 * u * u + 0.984375;
}

/** Curve di easing: ogni funzione prende t in 0..1 e ritorna un numero. */
export const Ease = {
  linear(t) {
    return c01(t);
  },
  inQuad(t) {
    t = c01(t);
    return t * t;
  },
  outQuad(t) {
    t = c01(t);
    return t * (2 - t);
  },
  inOutQuad(t) {
    t = c01(t);
    if (t < 0.5) return 2 * t * t;
    const u = -2 * t + 2;
    return 1 - (u * u) / 2;
  },
  inCubic(t) {
    t = c01(t);
    return t * t * t;
  },
  outCubic(t) {
    t = c01(t);
    const u = 1 - t;
    return 1 - u * u * u;
  },
  inOutCubic(t) {
    t = c01(t);
    if (t < 0.5) return 4 * t * t * t;
    const u = -2 * t + 2;
    return 1 - (u * u * u) / 2;
  },
  outBack(t) {
    t = c01(t);
    const c1 = 1.70158;
    const c3 = c1 + 1;
    const u = t - 1;
    return 1 + c3 * u * u * u + c1 * u * u;
  },
  outElastic(t) {
    t = c01(t);
    if (t === 0 || t === 1) return t;
    const p = TAU / 3;
    return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * p) + 1;
  },
  outBounce(t) {
    return bounceOut(c01(t));
  },
  inOutSine(t) {
    t = c01(t);
    return -(Math.cos(PI * t) - 1) / 2;
  },
  outExpo(t) {
    t = c01(t);
    if (t === 1) return 1;
    return 1 - Math.pow(2, -10 * t);
  },
};
