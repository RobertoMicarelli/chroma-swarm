// Integrazione: avvio, impostazioni, macchina a stati (titolo/gioco/pausa/fine) e ciclo principale.
// E' l'unico file che conosce tutti gli altri; nessun modulo di gioco importa main.js.
// Dipende da: tutti i moduli core/render/game/ui.

import { clamp } from './core/math.js';
import { bus } from './core/events.js';
import {
  initRenderer, resizeRenderer, beginScene, endScene, setRenderScaleMode,
  getTimeScale, setQuality, setReducedMotion, addShake, addFlash, getPerf,
} from './render/renderer.js';
import { setPaletteByName, applyPaletteToCSS, setContrastBoost } from './render/palette.js';
import { initStarfield, updateStarfield, drawStarfield, setStarfieldIntensity } from './render/starfield.js';
import { initParticles, updateParticles, drawParticles, clearParticles, setParticleBudget } from './render/particles.js';
import {
  initInput, pollInput, endFrameInput, setTouchEnabled, isTouchDevice,
  setInputEnabled, drawTouchControls,
} from './core/input.js';
import { initAudio, resumeAudio, setVolumes, startMusic, stopMusic, setMusicIntensity } from './core/audio.js';
import { loadSettings, saveSettings, addScore as storeScore, updateProfile } from './core/storage.js';

import { createWorld, resetWorld } from './game/state.js';
import { createPlayer, updatePlayer, drawPlayer } from './game/player.js';
import { initBullets, updateBullets, drawBullets, clearBullets } from './game/bullets.js';
import { updateEnemies, drawEnemies, damageEnemy } from './game/enemies.js';
import { updateFormation } from './game/formation.js';
import { updateAsteroids, drawAsteroids, spawnAsteroidField, clearAsteroids } from './game/asteroids.js';
import { updatePowerups, drawPowerups, clearPowerups } from './game/powerups.js';
import { updateBoss, drawBoss } from './game/boss.js';
import { initCollisions, resolveCollisions } from './game/collisions.js';
import { initScoring, updateScoring, finalStats } from './game/scoring.js';
import { initWaves, updateWaves, startWave } from './game/waves.js';
import { initScreens, showScreen, currentScreen, setGameOverData, setPauseData, handleInput, isOverlayOpen, refreshSettingsUI, toast } from './ui/screens.js';
import { initHud, updateHud, showHud, setHudFps, resetHud } from './ui/hud.js';

const MIN_DT = 1 / 240;
const MAX_DT = 1 / 30;

let settings = loadSettings();
let world = null;
let mode = 'title';          // 'title' | 'playing' | 'paused' | 'gameover'
let lastTime = 0;
let audioStarted = false;
let gameOverDelay = 0;

/* ---------------------------------------------------------------- impostazioni */

function applySettings(s) {
  settings = s;
  setPaletteByName(s.palette);
  setContrastBoost(s.highContrast);
  applyPaletteToCSS();
  setReducedMotion(s.reducedMotion);
  if (world) world.reducedMotion = !!s.reducedMotion;
  setQuality({
    bloom: s.bloom,
    aberration: s.reducedMotion ? 0 : 1,
    scanlines: s.scanlines,
    grain: s.reducedMotion ? 0 : s.grain,
    trails: s.trails,
    vignette: 1,
    shakeScale: s.shake,
  });
  setVolumes({ master: s.master, music: s.music, sfx: s.sfx });
  setHudFps(s.showFps);
  setRenderScaleMode(s.renderScale);
  const touch = s.touchControls === 'on' || (s.touchControls === 'auto' && isTouchDevice());
  setTouchEnabled(touch);
  setParticleBudget(s.reducedMotion ? 600 : 1400);
}

function onSettingsChange(next) {
  saveSettings(next);
  applySettings(next);
  resizeRenderer();   // rigenera vignettatura e scanline con la palette nuova
}

/* ------------------------------------------------------------- stati di gioco */

function newGame(difficulty) {
  if (!world) {
    world = createWorld({ difficulty });
  } else {
    resetWorld(world, { difficulty });
  }
  clearParticles();
  clearBullets(world);
  clearAsteroids(world);
  clearPowerups(world);   // assegna activeWorld prima del primo frame: senza, le capsule non cadrebbero
  initBullets(world);
  initCollisions(world);
  initScoring(world);
  initWaves(world);
  createPlayer(world);
  resetHud();
  showHud(true);
  showScreen('none');
  setInputEnabled(true);
  setMusicIntensity(1);
  startMusic();
  mode = 'playing';
  gameOverDelay = 0;
  startWave(world, 1);
}

function pauseGame() {
  if (mode !== 'playing') return;
  mode = 'paused';
  setPauseData(world);
  showScreen('pause');
  setInputEnabled(false);
  setMusicIntensity(0);
}

function resumeGame() {
  if (mode !== 'paused') return;
  mode = 'playing';
  showScreen('none');
  setInputEnabled(true);
  setMusicIntensity(world.flags.bossActive ? 3 : 2);
}

function quitToTitle() {
  mode = 'title';
  showHud(false);
  showScreen('title');
  setInputEnabled(false);
  setMusicIntensity(0);
  startAttract();
}

function endGame() {
  if (mode === 'gameover') return;
  mode = 'gameover';
  const stats = finalStats(world);
  bus.emit('gameover', { stats });
  const accPct = Math.round((stats.accuracy ?? world.stats.accuracy ?? 0) * 100);
  const placement = storeScore({
    name: '',
    score: world.score,
    wave: world.wave,
    accuracy: accPct,
  });
  updateProfile({
    runs: 1,
    bestWave: world.wave,
    totalKills: world.stats.kills,
    totalTime: world.stats.timeAlive,
  });
  setGameOverData({ ...stats, accuracy: accPct, score: world.score, wave: world.wave, placement });
  showHud(false);
  showScreen('gameover');
  setInputEnabled(false);
  setMusicIntensity(0);
  stopMusic();
}

/** Sfondo animato del menu: solo stelle e qualche asteroide alla deriva. */
function startAttract() {
  if (!world) world = createWorld({ difficulty: settings.difficulty });
  clearBullets(world);
  clearAsteroids(world);
  clearParticles();
  world.player = null;
  world.enemies.length = 0;
  world.powerups.length = 0;
  world.boss = null;
  spawnAsteroidField(world, 5);
}

/* -------------------------------------------------------------- ciclo di gioco */

function updateWorld(dt) {
  const input = pollInput();

  if (input.pausePressed) {
    if (mode === 'playing') pauseGame();
    else if (mode === 'paused') resumeGame();
  } else if (isOverlayOpen()) {
    handleInput(input);
  }

  if (mode === 'playing') {
    world.dt = dt;
    world.t += dt;

    if (input.bombPressed && world.bombs > 0) fireBomb();

    updatePlayer(world, input, dt);
    updateBullets(world, dt);
    updateFormation(world, dt);
    updateEnemies(world, dt);
    updateAsteroids(world, dt);
    updateBoss(world, dt);
    updatePowerups(world, dt);
    resolveCollisions(world, dt);
    updateScoring(world, dt);
    updateWaves(world, dt);

    if (world.over || world.flags.formationLanded) {
      gameOverDelay += dt;
      if (gameOverDelay > 1.4) endGame();
    }
  } else if (mode === 'title') {
    world.t += dt;
    updateAsteroids(world, dt);
  }

  world.reducedMotion = !!settings.reducedMotion;
  updateParticles(dt, world);
  updateStarfield(dt, world);
  endFrameInput();
}

function fireBomb() {
  world.bombs -= 1;
  addFlash('white', 0.7);
  addShake(0.8);
  bus.emit('sfx', { name: 'explodeBig' });
  for (let i = world.ebullets.length - 1; i >= 0; i--) world.ebullets[i].dead = true;
  for (let i = world.enemies.length - 1; i >= 0; i--) {
    const e = world.enemies[i];
    damageEnemy(world, e, 3, e.x, e.y);
  }
}

function drawWorld(dt) {
  const ctx = beginScene(dt);
  drawStarfield(ctx, world);
  drawAsteroids(ctx, world);
  drawPowerups(ctx, world);
  drawEnemies(ctx, world);
  drawBoss(ctx, world);
  drawBullets(ctx, world);
  if (world.player) drawPlayer(ctx, world);
  drawParticles(ctx, world);
  if (mode === 'playing') drawTouchControls(ctx);
  endScene();
}

function frame(now) {
  requestAnimationFrame(frame);
  if (!lastTime) lastTime = now;
  let dt = (now - lastTime) / 1000;
  lastTime = now;
  dt = clamp(dt, MIN_DT, MAX_DT);

  const scaled = dt * getTimeScale();

  if (mode !== 'paused') {
    updateWorld(scaled);
  } else {
    const input = pollInput();
    if (input.pausePressed && currentScreen() === 'pause') resumeGame();
    else if (isOverlayOpen()) handleInput(input);
    endFrameInput();
  }

  drawWorld(dt);

  if (mode === 'playing') updateHud(world, dt);
}

/* ------------------------------------------------------------------ avvio */

function boot() {
  const canvas = document.getElementById('scene');
  const uiRoot = document.getElementById('ui-root');

  initRenderer(canvas);
  initInput(canvas, uiRoot);
  initParticles();
  initStarfield();
  initAudio();
  initHud();
  initScreens({
    settings,
    onStart: (difficulty) => { settings.difficulty = difficulty; saveSettings(settings); newGame(difficulty); },
    onResume: resumeGame,
    onQuit: quitToTitle,
    onRestart: () => newGame(settings.difficulty),
    onSettingsChange,
  });

  world = createWorld({ difficulty: settings.difficulty });
  applySettings(settings);
  resizeRenderer();
  refreshSettingsUI(settings);

  startAttract();
  showHud(false);
  showScreen('title');
  setInputEnabled(false);

  // L'audio puo' partire solo dopo un gesto dell'utente.
  const unlock = () => {
    if (audioStarted) return;
    audioStarted = true;
    resumeAudio();
    startMusic();
    setMusicIntensity(0);
  };
  window.addEventListener('pointerdown', unlock, { once: true });
  window.addEventListener('keydown', unlock, { once: true });

  window.addEventListener('resize', resizeRenderer);
  window.addEventListener('orientationchange', resizeRenderer);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && mode === 'playing') pauseGame();
  });

  bus.on('boss:spawn', () => setMusicIntensity(3));
  bus.on('boss:dead', () => setMusicIntensity(2));
  bus.on('wave:start', ({ n }) => { setStarfieldIntensity(clamp(0.4 + n * 0.04, 0.4, 1)); });

  requestAnimationFrame(frame);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}

// Esposto solo per la diagnostica manuale dalla console del browser.
window.CHROMA = { get world() { return world; }, get mode() { return mode; }, perf: getPerf, toast };
