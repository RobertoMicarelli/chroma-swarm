// Renderer: possiede tutti i canvas, la pipeline di post-processing e la "camera juice".
// Compone la scena logica 1280x720 in letterbox e vi applica scie, bloom, aberrazione cromatica,
// vignettatura, scanline, grana e flash; gestisce shake, hit-stop, slow-mo e degrado automatico.
// Dipende da: ../core/math.js, ./palette.js, ./draw.js, ../core/events.js.

import { clamp, lerp, VIEW_W, VIEW_H } from '../core/math.js';
import { col } from './palette.js';
import { setGlobalGlow, setGlowPixelScale } from './draw.js';
import { bus } from '../core/events.js';

/** Stato della vista: aggiornato in place da resizeRenderer(), mai riallocato. */
export const view = {
  w: VIEW_W,
  h: VIEW_H,
  cssW: VIEW_W,
  cssH: VIEW_H,
  scale: 1,
  dpr: 1,
  offsetX: 0,
  offsetY: 0,
};

// Scala di rendering: k = pixel interni per unita' logica. 1.5 -> area di gioco 1920x1080,
// 1.0 -> 1280x720. E' la leva principale del costo: ogni passata a schermo pieno costa k^2.
const SCALE_LADDER = [1.50, 1.25, 1.00];
// Tetto assoluto ai pixel del backing store: oltre questo non si va, qualunque sia la finestra.
const PIXEL_BUDGET = 2.30e6;
let ladderIdx = 0;
let renderK = 1;
// 'auto' lascia decidere al governatore; 'alta' e 'prestazioni' fissano un gradino e lui
// non tocca piu' la risoluzione (continua pero' a regolare gli effetti).
let scaleMode = 'auto';

// Moltiplicatori per i tre livelli di degrado automatico (autoQuality 0, 1, 2).
const BLOOM_MUL = [1, 0.62, 0];
const GRAIN_MUL = [1, 0.5, 0];
const ABER_MUL = [1, 0.5, 0];
const GLOW_MUL = [1, 0.75, 0.5];
const BLUR_A = [3.4, 2.6, 1.9];
const BLUR_B = [2.8, 2.2, 1.6];
// Riferimento storico: la scena girava a supersample 2, quindi un glow 14 valeva 7 unita'
// logiche. shadowBlur NON e' trasformato dalla CTM, quindi va riscalato a mano (vedi draw.js).
const GLOW_K_REF = 2;
// Stretta artistica sull'alone: il raggio resta proporzionale alla risoluzione, ma piu'
// corto. Separato da GLOW_K_REF perche' quello e' una conversione, questo una scelta.
const GLOW_TIGHT = 0.72;
// Tetto alle scie. A 0.8 la scena conservava l'80% del frame precedente: il guadagno di
// equilibrio e' 1/(1-0.8) = 5x, ed e' quello che trasformava la nebulosa in nebbia e
// spalmava ogni cosa in movimento. A 0.6 il massimo diventa 2,5x: la scia si vede ancora.
const TRAIL_CEIL = 0.60;
// Tetto alla grana: resta una texture, smette di essere sporco.
const GRAIN_CEIL = 0.5;

// Qualita' richiesta dall'utente e qualita' effettiva (dopo reducedMotion e degrado).
const quality = {
  bloom: 1,
  aberration: 1,
  scanlines: true,
  grain: 0.35,
  trails: 0.8,
  vignette: 1,
  shakeScale: 1,
};
const effective = {
  bloom: 1,
  aberration: 1,
  scanlines: true,
  grain: 0.35,
  trails: 0.8,
  vignette: 1,
  shakeScale: 1,
};

// Canvas e contesti: creati solo quando cambia una dimensione, mai per frame.
let canvas = null;
let ctx = null;
let scene = null;
let sctx = null;
let bloomA = null;
let bctxA = null;
let bloomB = null;
let bctxB = null;
let tint = null;
let tctx = null;

let sceneW = VIEW_W;
let sceneH = VIEW_H;
let filterSupported = false;
const BLOOM_THRESHOLD = 'contrast(2.2) ';
let blurStringA = BLOOM_THRESHOLD + 'blur(3.4px)';
let blurStringB = 'blur(2.8px)';
let trailFill = 'rgba(0,0,0,0.2)';

// Overlay CSS: vignettatura e scanline sono contenuto STATICO, la grana cambia solo di
// posizione. Tenerli fuori dal canvas li fa rasterizzare una volta dal compositore invece
// che 60 volte al secondo su milioni di pixel.
let fxLayer = null;
let grainLayer = null;
let grainInner = null;
let grainUrl = '';

// Risorse cachate dipendenti dalla dimensione a schermo.
let grainCanvas = null;
let grainSeed = 0x6d2b79f5;

// Rettangolo di destinazione in pixel dispositivo (ricalcolato al resize).
let destX = 0;
let destY = 0;
let destW = VIEW_W;
let destH = VIEW_H;
let rectLeft = 0;
let rectTop = 0;

// Camera juice.
let shakeTrauma = 0;
let flashStrength = 0;
let flashColor = '#ffffff';
let hitStop = 0;
let slowFrom = 1;
let slowLeft = 0;
let slowTotal = 1;
let reducedMotion = false;

// Misura delle prestazioni e degrado automatico.
const FRAME_WINDOW = 90;
const frameSamples = new Float64Array(FRAME_WINDOW);
let frameIdx = 0;
let frameFilled = 0;
let govCooldown = 1.5;
let pendingResize = false;
let warmup = 4;
let strikesSlow = 0;
let strikesFast = 0;
let lastFrameTime = 0;
let frameAvg = 16.7;
let autoQuality = 0;

const resizeCallbacks = [];
const busUnsubs = [];
let resizeObserver = null;
let listenersReady = false;

/** Crea il canvas visibile, le risorse cachate e le sottoscrizioni al bus. */
export function initRenderer(canvasEl) {
  canvas = canvasEl;
  // Opaco: niente fusione per frame di un layer trasparente da milioni di pixel contro la
  // pagina, e il clearRect sparisce perche' il blit della scena copre gia' tutta l'area utile.
  ctx = canvas.getContext('2d', { alpha: false });
  ctx.imageSmoothingEnabled = true;

  buildGrainCanvas();
  grainUrl = grainCanvas.toDataURL('image/png');
  ensureOverlays();

  for (let i = 0; i < busUnsubs.length; i++) busUnsubs[i]();
  busUnsubs.length = 0;
  busUnsubs.push(bus.on('shake', onShakeEvent));
  busUnsubs.push(bus.on('flash', onFlashEvent));
  busUnsubs.push(bus.on('hitstop', onHitStopEvent));

  if (!listenersReady) {
    listenersReady = true;
    window.addEventListener('resize', resizeRenderer);
    window.addEventListener('orientationchange', resizeRenderer);
  }
  if (resizeObserver) resizeObserver.disconnect();
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(onObserverResize);
    resizeObserver.observe(canvas.parentElement || canvas);
  }

  recomputeEffective();
  resizeRenderer();
}

function onObserverResize() {
  resizeRenderer();
}

function onShakeEvent(payload) {
  if (payload) addShake(payload.trauma);
}

function onFlashEvent(payload) {
  if (payload) addFlash(payload.color, payload.strength);
}

function onHitStopEvent(payload) {
  if (payload) addHitStop(payload.seconds);
}

/** Ricalcola dimensioni, letterbox e risorse cachate. Idempotente. */
export function resizeRenderer() {
  if (!canvas || !ctx) return;
  const host = canvas.parentElement || document.documentElement;
  const cssW = Math.max(1, Math.floor(canvas.clientWidth || host.clientWidth || window.innerWidth));
  const cssH = Math.max(1, Math.floor(canvas.clientHeight || host.clientHeight || window.innerHeight));
  const dpr = Math.max(0.5, window.devicePixelRatio || 1);
  const scale = Math.min(cssW / VIEW_W, cssH / VIEW_H);

  // Quanti pixel interni per unita' logica: il piu' piccolo fra il gradino di qualita'
  // richiesto, cio' che il display puo' davvero mostrare, e il tetto di pixel.
  // Rendere piu' pixel di quanti ne ha lo schermo e' lavoro pagato e buttato.
  const kByDevice = scale * dpr;
  const kByBudget = scale * Math.sqrt(PIXEL_BUDGET / (cssW * cssH));
  const prevK = renderK;
  renderK = Math.min(SCALE_LADDER[ladderIdx], kByDevice, kByBudget);
  const rdpr = renderK / scale;

  const changed = cssW !== view.cssW || cssH !== view.cssH || renderK !== prevK || !scene;

  view.cssW = cssW;
  view.cssH = cssH;
  view.dpr = rdpr;
  // scale e offset restano in px CSS: li legge screenToWorld, e da li' tutto core/input.js.
  view.scale = scale;
  view.offsetX = (cssW - VIEW_W * scale) / 2;
  view.offsetY = (cssH - VIEW_H * scale) / 2;

  // Un solo arrotondamento indipendente: due introdurrebbero un'anisotropia che su un
  // upscale si legge come stiramento.
  const pixelW = Math.max(1, Math.round(cssW * rdpr));
  const pixelH = Math.max(1, Math.round(pixelW * cssH / cssW));
  if (canvas.width !== pixelW) canvas.width = pixelW;
  if (canvas.height !== pixelH) canvas.height = pixelH;
  ctx.imageSmoothingEnabled = true;

  destW = Math.max(1, Math.round(VIEW_W * renderK));
  destH = Math.max(1, Math.round(VIEW_H * renderK));
  // Calcolati dal backing store, non da offsetX*dpr: evita una banda sfasata di 1 px.
  destX = Math.round((pixelW - destW) / 2);
  destY = Math.round((pixelH - destH) / 2);

  // La scena ha esattamente la dimensione della destinazione: il blit finale e' una copia
  // 1:1 senza filtro. Il supersample 2x di prima pagava 4x il disegno per poi farsi
  // comunque stirare in su: era il peggiore dei due mondi.
  ensureSceneCanvases(destW, destH);
  setGlowPixelScale(renderK / GLOW_K_REF * GLOW_TIGHT);
  layoutOverlays();

  // Bande di letterbox: dipinte qui una volta sola. Il contesto e' opaco e nessuna passata
  // per frame esce dal rettangolo di gioco, quindi restano valide finche' non si ridimensiona.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = col('bg0');
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const rect = canvas.getBoundingClientRect();
  rectLeft = rect.left;
  rectTop = rect.top;

  if (changed) flushResizeCallbacks();
}

/**
 * Dimensiona i canvas offscreen sulla destinazione. I canvas vengono RIUSATI: riassegnare
 * width/height evita di lasciare al GC backing store da diversi MB a ogni ridimensionamento.
 */
function ensureSceneCanvases(dW, dH) {
  if (scene && dW === sceneW && dH === sceneH) return;
  sceneW = dW;
  sceneH = dH;

  if (!scene) {
    scene = document.createElement('canvas');
    bloomA = document.createElement('canvas');
    bloomB = document.createElement('canvas');
    tint = document.createElement('canvas');
  }

  scene.width = sceneW;
  scene.height = sceneH;
  sctx = scene.getContext('2d', { alpha: false });
  sctx.imageSmoothingEnabled = true;
  filterSupported = testFilter(sctx);

  const aw = Math.max(1, Math.round(sceneW / 4));
  const ah = Math.max(1, Math.round(sceneH / 4));
  bloomA.width = aw;
  bloomA.height = ah;
  bctxA = bloomA.getContext('2d', { alpha: false });
  bctxA.imageSmoothingEnabled = true;

  bloomB.width = Math.max(1, Math.round(aw / 2));
  bloomB.height = Math.max(1, Math.round(ah / 2));
  bctxB = bloomB.getContext('2d', { alpha: false });
  bctxB.imageSmoothingEnabled = true;

  tint.width = aw;
  tint.height = ah;
  tctx = tint.getContext('2d', { alpha: false });
  tctx.imageSmoothingEnabled = true;

  updateBlurStrings();
}

/** Verifica una volta se il contesto supporta ctx.filter (Safari vecchi non lo fanno). */
function testFilter(target) {
  try {
    target.filter = 'contrast(2) blur(2px)';
    const ok = target.filter.indexOf('blur(2px)') >= 0;
    target.filter = 'none';
    return ok;
  } catch (err) {
    return false;
  }
}

function updateBlurStrings() {
  // Il raggio va espresso nei pixel del buffer di bloom, che e' 1/4 della scena: cosi'
  // l'alone mantiene la stessa larghezza apparente a qualunque scala di rendering.
  const f = bloomA ? bloomA.width / (VIEW_W / 4) : 1;
  blurStringA = BLOOM_THRESHOLD + 'blur(' + (BLUR_A[autoQuality] * f).toFixed(2) + 'px)';
  blurStringB = 'blur(' + (BLUR_B[autoQuality] * f).toFixed(2) + 'px)';
}

/** Crea una volta sola i due layer CSS sopra il canvas, in ordine: scena, fx, grana, HUD. */
function ensureOverlays() {
  const host = canvas && canvas.parentElement;
  if (!host) return;
  if (!fxLayer) {
    fxLayer = document.createElement('div');
    fxLayer.className = 'fx-layer';
    fxLayer.setAttribute('aria-hidden', 'true');
    host.insertBefore(fxLayer, canvas.nextSibling);
  }
  if (!grainLayer) {
    grainLayer = document.createElement('div');
    grainLayer.className = 'fx-grain';
    grainLayer.setAttribute('aria-hidden', 'true');
    grainInner = document.createElement('div');
    grainInner.className = 'fx-grain-inner';
    if (grainUrl) grainInner.style.backgroundImage = 'url(' + grainUrl + ')';
    grainLayer.appendChild(grainInner);
    host.insertBefore(grainLayer, fxLayer.nextSibling);
  }
}

/**
 * Posiziona i layer sul rettangolo di gioco e vi ridipinge vignettatura e scanline.
 * Si chiama al resize e a ogni cambio di qualita' o di palette: mai per frame.
 */
function layoutOverlays() {
  ensureOverlays();
  if (!fxLayer || !grainLayer) return;

  const w = VIEW_W * view.scale;
  const h = VIEW_H * view.scale;
  const box = 'position:absolute;pointer-events:none;left:' + view.offsetX.toFixed(2) + 'px;top:'
    + view.offsetY.toFixed(2) + 'px;width:' + w.toFixed(2) + 'px;height:' + h.toFixed(2) + 'px;';

  const layers = [];
  // Scanline: una riga scura ogni 4 pixel DI SCHERMO, come quando stavano sul canvas.
  if (effective.scanlines) {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const period = 4 / dpr;
    const line = period / 4;
    const a = (period - line).toFixed(3);
    layers.push('repeating-linear-gradient(to bottom,rgba(0,0,0,0) 0,rgba(0,0,0,0) ' + a
      + 'px,rgba(0,0,0,0.12) ' + a + 'px,rgba(0,0,0,0.12) ' + period.toFixed(3) + 'px)');
  }
  // Vignettatura: stessi stop del gradiente che stava sul canvas. Il bordo interno cadeva a
  // 0.36 del raggio e lo stop intermedio a 0.36 + 0.62*0.64 = 0.7568: con 62% si chiuderebbe
  // troppo presto e tutta l'immagine si scurirebbe.
  const v = clamp(effective.vignette, 0, 1);
  if (v > 0.01) {
    const r = Math.max(8, Math.hypot(w, h) * 0.56);
    layers.push('radial-gradient(circle ' + r.toFixed(1) + 'px at 50% 50%,'
      + col('bg0', 0) + ' 36%,' + col('bg0', 0.3 * v) + ' 75.68%,'
      + col('bg0', 0.92 * v) + ' 100%)');
  }

  fxLayer.style.cssText = box + (layers.length ? 'background-image:' + layers.join(',') + ';' : '');
  grainLayer.style.cssText = box + 'overflow:hidden;opacity:'
    + clamp(effective.grain, 0, 1).toFixed(3) + ';';
}

/** Rumore 128x128 generato una volta con un LCG interno (niente Math.random qui). */
function buildGrainCanvas() {
  grainCanvas = document.createElement('canvas');
  grainCanvas.width = 128;
  grainCanvas.height = 128;
  const c = grainCanvas.getContext('2d');
  const img = c.createImageData(128, 128);
  const data = img.data;
  let s = 0x9e3779b9 >>> 0;
  for (let i = 0; i < data.length; i += 4) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const v = s >>> 24;
    data[i] = 255;
    data[i + 1] = 255;
    data[i + 2] = 255;
    data[i + 3] = (v * 110) >> 8;
  }
  c.putImageData(img, 0, 0);
}

/** Fonde qualita' utente, reducedMotion e livello di degrado in `effective`. */
function recomputeEffective() {
  effective.scanlines = quality.scanlines;
  effective.vignette = quality.vignette;
  effective.bloom = quality.bloom * BLOOM_MUL[autoQuality];
  effective.grain = reducedMotion ? 0 : quality.grain * GRAIN_MUL[autoQuality] * GRAIN_CEIL;
  effective.aberration = reducedMotion ? 0 : quality.aberration * ABER_MUL[autoQuality];
  effective.trails = reducedMotion ? Math.min(quality.trails, 0.25) : quality.trails * TRAIL_CEIL;
  effective.shakeScale = reducedMotion ? 0 : quality.shakeScale;
  trailFill = 'rgba(0,0,0,' + (1 - effective.trails).toFixed(3) + ')';
  setGlobalGlow(GLOW_MUL[autoQuality]);
  updateBlurStrings();
  if (fxLayer) layoutOverlays();
}

/**
 * Governatore della qualita'. Due difetti del primo tentativo, entrambi corretti qui:
 * scartava i campioni oltre i 250 ms, cioe' esattamente i frame peggiori, ed era una media
 * mobile che quegli stalli li trascinava per secondi. Ora decide sulla MEDIANA di una
 * finestra, che e' robusta agli stalli da memoria.
 * La prima leva e' la risoluzione, non gli effetti: la scala costa k^2 e non tocca la firma
 * neon, mentre grana e aberrazione costano frazioni di millisecondo e SONO la firma neon.
 */
/**
 * Mediana della finestra. E' la misura onesta del ritmo: una media mobile viene trascinata
 * per secondi da un singolo stallo di memoria, la mediana no.
 */
function frameMedian() {
  if (frameFilled === 0) return 16.7;
  const tmp = [];
  for (let i = 0; i < frameFilled; i++) tmp.push(frameSamples[i]);
  tmp.sort(function (a, b) { return a - b; });
  return tmp[frameFilled >> 1];
}

function resetFrameWindow() {
  frameIdx = 0;
  frameFilled = 0;
}

/**
 * Governatore della qualita'.
 *
 * Tre errori, tutti commessi e tutti corretti misurando invece che ragionando:
 * 1. scartava i campioni oltre i 250 ms, cioe' esattamente i frame peggiori;
 * 2. decideva su una media mobile, che un singolo stallo da swap falsa per secondi;
 * 3. giudicava con soglie assolute, per cui 16,7 ms - che su uno schermo a 60 Hz sono la
 *    perfezione - venivano letti come "lento" e la risoluzione scendeva mentre il gioco
 *    girava gia' a 60 fps.
 *
 * Il riferimento sono soglie assolute sul bersaglio dichiarato (60 fps), con una zona morta
 * fra le due e una conferma su due valutazioni di fila prima di muoversi: su una macchina
 * carica un singolo campione cattivo e' rumore, non un verdetto.
 */
function updatePerf(sampleMs, dt) {
  // Soglia a 1000 ms: sulla macchina di riferimento esistono stalli da swap sopra i 500,
  // e con un filtro piu' stretto resterebbero invisibili proprio come prima.
  if (sampleMs > 0 && sampleMs < 1000) {
    frameAvg += (sampleMs - frameAvg) * 0.08;
    frameSamples[frameIdx] = sampleMs;
    frameIdx = (frameIdx + 1) % FRAME_WINDOW;
    if (frameFilled < FRAME_WINDOW) frameFilled++;
  }

  // Una scheda in secondo piano viene strozzata dal browser: i suoi frame time non dicono
  // niente sulle prestazioni vere, e senza questa guardia il governatore degraderebbe tutto
  // mentre nessuno sta guardando.
  if (typeof document !== 'undefined' && document.hidden) {
    resetFrameWindow();
    return;
  }

  // Avvio: moduli, audio e font rendono i primi secondi non rappresentativi. Degradare qui
  // significherebbe partire sfocati per sempre a causa di un paio di frame di caricamento.
  if (warmup > 0) {
    warmup -= dt;
    resetFrameWindow();
    return;
  }

  govCooldown -= dt;
  if (govCooldown > 0 || frameFilled < 40) return;

  // Soglie assolute, tarate sul bersaglio dichiarato: 60 fps, cioe' 16,7 ms.
  // Sopra 22 ms si scende sotto i 45 fps e si vede; sotto 18,5 si e' agganciati al vsync e
  // c'e' margine per tornare nitidi. Fra le due c'e' una zona morta che assorbe l'oscillazione.
  //
  // Un tentativo precedente ricavava il riferimento dal frame piu' veloce osservato. Sembra
  // piu' elegante e invece e' fragile: una singola finestra anomala da 5,5 ms (182 fps su uno
  // schermo a 60 Hz: impossibile) diventava il metro di paragone, e da li' in poi ogni
  // mediana sana veniva letta come lenta. Il gioco scendeva di gradino all'infinito.
  const med = frameMedian();

  if (med > 22) {
    strikesSlow++;
    strikesFast = 0;
  } else if (med < 18.5) {
    strikesFast++;
    strikesSlow = 0;
  } else {
    strikesSlow = 0;
    strikesFast = 0;
  }

  govCooldown = 1.5;
  resetFrameWindow();

  // Due conferme di fila: la prima puo' sempre essere un contrattempo della macchina.
  if (strikesSlow >= 2) {
    strikesSlow = 0;
    // PRIMA gli effetti, POI la risoluzione. La versione precedente faceva l'opposto,
    // ragionando sul costo: la scala pesa k^2, la grana frazioni di millisecondo. Il conto
    // era giusto e la conclusione sbagliata, perche' l'utente non guarda i millisecondi:
    // abbassare la risoluzione e' l'unico degrado che si vede come sfocatura, ed e' la cosa
    // di cui si e' lamentato. Al livello 2 il bloom si spegne, e sono quattro passate in meno.
    if (autoQuality < 2) {
      autoQuality++;
      recomputeEffective();
      govCooldown = 3;
    } else if (scaleMode === 'auto' && ladderIdx < SCALE_LADDER.length - 1) {
      ladderIdx++;
      pendingResize = true;
      govCooldown = 3;
    }
  } else if (strikesFast >= 2) {
    strikesFast = 0;
    // Si recupera in ordine inverso: prima si torna nitidi, poi si riaccendono gli effetti.
    if (scaleMode === 'auto' && ladderIdx > 0) {
      ladderIdx--;
      pendingResize = true;
      govCooldown = 4;
    } else if (autoQuality > 0) {
      autoQuality--;
      recomputeEffective();
      govCooldown = 4;
    }
  }
}

/** Fa decadere shake, flash, hit-stop e slow-mo con tempo reale. */
function updateEffects(dt) {
  if (hitStop > 0) hitStop = Math.max(0, hitStop - dt);
  if (slowLeft > 0) slowLeft = Math.max(0, slowLeft - dt);
  if (shakeTrauma > 0) shakeTrauma = Math.max(0, shakeTrauma - 1.4 * dt);
  if (flashStrength > 0) {
    flashStrength *= Math.exp(-6 * dt);
    if (flashStrength < 0.002) flashStrength = 0;
  }
}

/**
 * Prepara la scena per il frame e restituisce il contesto su cui disegnare il mondo
 * in coordinate logiche 1280x720. Applica persistenza delle scie e shake di camera.
 */
export function beginScene(dt) {
  if (!sctx) return null;
  // Il governatore puo' chiedere un cambio di risoluzione: si esegue QUI, a frame fermo,
  // mai in mezzo a un disegno, perche' rialloca i canvas e notifica i moduli.
  if (pendingResize) {
    pendingResize = false;
    resizeRenderer();
  }
  const now = performance.now();
  const seconds = lastFrameTime > 0 ? (now - lastFrameTime) / 1000 : (dt > 0 ? dt : 1 / 60);
  const sampleMs = lastFrameTime > 0 ? now - lastFrameTime : 16.7;
  lastFrameTime = now;
  const real = clamp(seconds, 0, 0.1);
  updatePerf(sampleMs, real);
  updateEffects(real);

  sctx.setTransform(1, 0, 0, 1, 0, 0);
  sctx.globalAlpha = 1;
  sctx.globalCompositeOperation = 'source-over';
  if (filterSupported) sctx.filter = 'none';

  if (effective.trails <= 0.01) {
    sctx.fillStyle = '#000000';
  } else {
    sctx.fillStyle = trailFill;
  }
  sctx.fillRect(0, 0, sceneW, sceneH);

  // Due rapporti separati: evitano mezzo pixel di gioco ai bordi. Una trasformata
  // frazionaria va benissimo, tutto il gioco disegna in unita' logiche.
  sctx.setTransform(sceneW / VIEW_W, 0, 0, sceneH / VIEW_H, 0, 0);
  const shake = shakeTrauma * shakeTrauma * effective.shakeScale;
  if (shake > 0.0005) {
    const tt = now * 0.001;
    const amp = 17 * shake;
    const ox = (Math.sin(tt * 37.1) * 0.65 + Math.sin(tt * 71.3) * 0.35) * amp;
    const oy = (Math.cos(tt * 41.7) * 0.65 + Math.cos(tt * 83.9) * 0.35) * amp;
    const rot = Math.sin(tt * 29.3) * 0.022 * shake;
    sctx.translate(VIEW_W * 0.5 + ox, VIEW_H * 0.5 + oy);
    sctx.rotate(rot);
    sctx.translate(-VIEW_W * 0.5, -VIEW_H * 0.5);
  }
  return sctx;
}

/** Post-processing e composizione sul canvas visibile. */
export function endScene() {
  if (!ctx || !scene) return;
  sctx.setTransform(1, 0, 0, 1, 0, 0);
  sctx.globalAlpha = 1;
  sctx.globalCompositeOperation = 'source-over';
  if (filterSupported) sctx.filter = 'none';

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  // Copia 1:1: sorgente e destinazione coincidono, niente ricampionamento.
  // Le bande di letterbox sono gia' dipinte dal resize e nessuna passata le tocca.
  ctx.drawImage(scene, destX, destY);
  ctx.save();
  ctx.beginPath();
  ctx.rect(destX, destY, destW, destH);
  ctx.clip();

  const shake = shakeTrauma * shakeTrauma * effective.shakeScale;
  const punch = clamp(shake + flashStrength, 0, 1);
  const hasBloom = effective.bloom > 0.01;

  if (hasBloom) {
    // 1. Bloom: due riduzioni sfocate ricomposte in additivo.
    bctxA.globalCompositeOperation = 'source-over';
    bctxA.globalAlpha = 1;
    bctxA.clearRect(0, 0, bloomA.width, bloomA.height);
    if (filterSupported) bctxA.filter = blurStringA;
    bctxA.drawImage(scene, 0, 0, sceneW, sceneH, 0, 0, bloomA.width, bloomA.height);
    if (filterSupported) bctxA.filter = 'none';

    bctxB.globalCompositeOperation = 'source-over';
    bctxB.globalAlpha = 1;
    bctxB.clearRect(0, 0, bloomB.width, bloomB.height);
    if (filterSupported) bctxB.filter = blurStringB;
    bctxB.drawImage(bloomA, 0, 0, bloomA.width, bloomA.height, 0, 0, bloomB.width, bloomB.height);
    if (filterSupported) bctxB.filter = 'none';

    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = effective.bloom * 0.78;
    ctx.drawImage(bloomA, 0, 0, bloomA.width, bloomA.height, destX, destY, destW, destH);
    ctx.globalAlpha = effective.bloom * 0.46;
    ctx.drawImage(bloomB, 0, 0, bloomB.width, bloomB.height, destX, destY, destW, destH);

    // 2. Aberrazione cromatica: lo stesso bloom tinto rosso e ciano, sfalsato in senso opposto.
    if (effective.aberration > 0.01 && punch > 0.02) {
      const off = 0.766 * (1 + 2 * punch) * (destW / VIEW_W);
      const alpha = 0.30 * punch * effective.aberration;
      ctx.globalAlpha = alpha;
      tintBloom('#ff0033');
      ctx.drawImage(tint, 0, 0, tint.width, tint.height, destX - off, destY, destW, destH);
      tintBloom('#00ffe6');
      ctx.drawImage(tint, 0, 0, tint.width, tint.height, destX + off, destY, destW, destH);
    }
  }

  ctx.globalCompositeOperation = 'source-over';

  // 3-5. Vignettatura, scanline e grana: non sono piu' qui. Vivono in due layer CSS sopra
  // il canvas (vedi ensureOverlays/layoutOverlays). La grana si limita a traslare.
  if (grainInner) {
    grainSeed = (Math.imul(grainSeed, 1664525) + 1013904223) >>> 0;
    const ox = grainSeed % 128;
    const oy = (grainSeed >>> 9) % 128;
    grainInner.style.transform = 'translate3d(' + (-ox) + 'px,' + (-oy) + 'px,0)';
  }

  // 6. Flash a schermo pieno.
  if (flashStrength > 0.002) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = clamp(flashStrength, 0, 1) * 0.85;
    ctx.fillStyle = flashColor;
    ctx.fillRect(destX, destY, destW, destH);
  }

  ctx.restore();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
}

/** Copia il bloom nel canvas di tinta e lo moltiplica per un colore puro. */
function tintBloom(color) {
  tctx.globalCompositeOperation = 'source-over';
  tctx.globalAlpha = 1;
  tctx.drawImage(bloomA, 0, 0);
  tctx.globalCompositeOperation = 'multiply';
  tctx.fillStyle = color;
  tctx.fillRect(0, 0, tint.width, tint.height);
  tctx.globalCompositeOperation = 'source-over';
}

/** Contesto corrente della scena (valido dopo beginScene). */
export function sceneCtx() {
  return sctx;
}

/** Trauma cumulativo 0..1: lo shake vero e' trauma al quadrato. */
export function addShake(trauma) {
  if (reducedMotion || !(trauma > 0)) return;
  shakeTrauma = clamp(shakeTrauma + trauma, 0, 1);
}

export function addFlash(color, strength) {
  if (reducedMotion || !(strength > 0)) return;
  flashColor = color || col('white');
  flashStrength = clamp(Math.max(flashStrength, strength), 0, 1);
}

/** Congelamento d'impatto, cumulativo fino a 0.25 s. */
export function addHitStop(seconds) {
  if (!(seconds > 0)) return;
  hitStop = Math.min(0.25, hitStop + seconds);
}

export function getTimeScale() {
  if (hitStop > 0) return 0;
  if (slowLeft > 0) return lerp(slowFrom, 1, 1 - slowLeft / slowTotal);
  return 1;
}

/** Interpola la scala del tempo da `scale` a 1 nei secondi indicati. */
export function setSlowMo(scale, seconds) {
  slowFrom = clamp(scale, 0, 1);
  slowTotal = Math.max(0.0001, seconds);
  slowLeft = slowTotal;
}

export function setQuality(q) {
  if (!q) return;
  if (typeof q.bloom === 'number') quality.bloom = clamp(q.bloom, 0, 1);
  if (typeof q.aberration === 'number') quality.aberration = clamp(q.aberration, 0, 1);
  if (typeof q.scanlines === 'boolean') quality.scanlines = q.scanlines;
  if (typeof q.grain === 'number') quality.grain = clamp(q.grain, 0, 1);
  if (typeof q.trails === 'number') quality.trails = clamp(q.trails, 0, 1);
  if (typeof q.vignette === 'number') quality.vignette = clamp(q.vignette, 0, 1);
  if (typeof q.shakeScale === 'number') quality.shakeScale = clamp(q.shakeScale, 0, 2);
  recomputeEffective();
}

/**
 * 'auto' | 'alta' | 'prestazioni'. Fuori da 'auto' la risoluzione la decide l'utente e il
 * governatore non la tocca piu': su una macchina occupata inseguirebbe il carico altrui e
 * lascerebbe il gioco sfocato anche quando la macchina si libera.
 */
export function setRenderScaleMode(mode) {
  scaleMode = (mode === 'alta' || mode === 'prestazioni') ? mode : 'auto';
  if (scaleMode === 'alta') ladderIdx = 0;
  else if (scaleMode === 'prestazioni') ladderIdx = SCALE_LADDER.length - 1;
  strikesSlow = 0;
  strikesFast = 0;
  pendingResize = true;
}

export function getQuality() {
  return {
    bloom: quality.bloom,
    aberration: quality.aberration,
    scanlines: quality.scanlines,
    grain: quality.grain,
    trails: quality.trails,
    vignette: quality.vignette,
    shakeScale: quality.shakeScale,
  };
}

/** Accessibilita': niente shake, flash, grana e aberrazione; scie al massimo 0.25. */
export function setReducedMotion(on) {
  reducedMotion = !!on;
  if (reducedMotion) {
    shakeTrauma = 0;
    flashStrength = 0;
  }
  recomputeEffective();
}

export function getPerf() {
  return {
    fps: Math.round(1000 / Math.max(frameMedian(), 0.001)),
    frameMs: frameAvg,
    autoQuality,
    renderK,
    ladderIdx,
    medianMs: frameMedian(),
    canvasMpx: canvas ? +((canvas.width * canvas.height) / 1e6).toFixed(2) : 0,
  };
}

/** Da coordinate puntatore (CSS, relative al viewport) a coordinate logiche di gioco. */
export function screenToWorld(clientX, clientY) {
  const s = view.scale || 1;
  return {
    x: (clientX - rectLeft - view.offsetX) / s,
    y: (clientY - rectTop - view.offsetY) / s,
  };
}

export function flushResizeCallbacks() {
  for (let i = 0; i < resizeCallbacks.length; i++) resizeCallbacks[i](view);
}

export function onResize(fn) {
  if (typeof fn !== 'function') return noop;
  if (resizeCallbacks.indexOf(fn) < 0) resizeCallbacks.push(fn);
  return function unsubscribe() {
    const i = resizeCallbacks.indexOf(fn);
    if (i >= 0) resizeCallbacks.splice(i, 1);
  };
}

function noop() {}
