# CHROMA SWARM — Contratto di architettura

> **Questo file è il contratto.** Ogni modulo va implementato ESATTAMENTE contro le firme qui
> descritte. Nessun agente può cambiare una firma, aggiungere parametri, rinominare un export o
> introdurre dipendenze diverse da quelle elencate nella propria scheda. Se qualcosa sembra
> mancare, si risolve DENTRO il proprio modulo, non cambiando il contratto.

## 0. Cos'è il gioco

Fusione di tre classici:

- **Asteroids** — la nave ha inerzia reale (spinta + rotazione, attrito basso), l'arena è un toro
  (wrap su entrambi gli assi), gli asteroidi derivano e si frantumano in pezzi più piccoli.
- **Galaga** — i nemici entrano in volo su traiettorie curve (spline Catmull-Rom), si dispongono in
  formazione, e da lì partono in picchiata individuale o a gruppi rientrando poi nello slot. Il
  `captor` ha il raggio traente che cattura la nave; recuperandola si ottiene la nave doppia.
- **Space Invaders** — la formazione marcia lateralmente e scende di uno scalino quando tocca il
  bordo; se raggiunge la linea di fondo è game over.

Estetica: **neon fluo multicolore** su nero profondo, vettoriale, con bloom, scie, aberrazione
cromatica e scanline CRT. Tutto generato a runtime: nessun file immagine, nessun file audio.

## 1. Regole tecniche non negoziabili

1. **Vanilla JavaScript, ES modules nativi.** Nessun bundler, nessuna dipendenza npm, nessun
   framework. Nessuna `<script src>` esterna.
2. **Canvas 2D**, niente WebGL.
3. **Risoluzione logica fissa `1280x720`.** Tutte le coordinate di gioco sono in pixel logici.
   Lo scaling a schermo lo gestisce solo `render/renderer.js`.
4. **Unità di tempo: secondi.** Ogni `update(world, dt)` riceve `dt` in secondi, già clampato dal
   loop principale a `[1/240, 1/30]`. Nessun modulo deve assumere 60 fps.
5. **Nessun accesso diretto al DOM** fuori da `ui/*.js`, `core/input.js` e `render/renderer.js`.
6. **Niente `Math.random()` nella logica di gioco**: si usa `world.rng` (vedi `core/rng.js`).
   `Math.random()` è ammesso solo in `render/particles.js` e `render/starfield.js`.
7. **Niente `console.log` residui**, niente codice morto, niente opzioni speculative.
8. **Commenti in italiano**, nomi di variabili e funzioni in inglese.
9. Ogni file inizia con un commento di 2-4 righe che dice cosa fa e da cosa dipende.
10. **Nessun `export default`**: solo export nominali.
11. Zero `alert`, `prompt`, `confirm`.
12. **Accessibilità**: rispettare sempre `settings.reducedMotion` (niente shake/flash/grana/
    aberrazione) e `settings.palette` (varianti per daltonismo).

## 2. Albero dei file

```
index.html            (già scritto - NON modificare)
css/base.css          (già scritto - NON modificare)
css/ui.css            -> agente "screens"
css/hud.css           -> agente "hud"
js/main.js            (integrazione - scritto dal coordinatore)
js/core/math.js       js/core/rng.js      js/core/events.js   js/core/pool.js
js/core/input.js      js/core/audio.js    js/core/storage.js
js/render/palette.js  js/render/draw.js   js/render/renderer.js
js/render/starfield.js js/render/particles.js
js/game/state.js      (già scritto - NON modificare)
js/game/player.js     js/game/bullets.js  js/game/enemies.js  js/game/formation.js
js/game/asteroids.js  js/game/powerups.js js/game/boss.js
js/game/collisions.js js/game/scoring.js  js/game/waves.js
js/ui/screens.js      js/ui/hud.js
```

## 3. `core/math.js`

```js
export const TAU = Math.PI * 2;
export const VIEW_W = 1280;
export const VIEW_H = 720;
export function clamp(v, min, max)
export function lerp(a, b, t)
export function damp(a, b, lambda, dt)            // smoothing frame-rate independent
export function wrapValue(v, min, max)
export function wrapPosition(e, w = VIEW_W, h = VIEW_H)   // muta e.x / e.y, ritorna e
export function wrappedDelta(ax, ay, bx, by, w = VIEW_W, h = VIEW_H)  // -> {dx, dy} piu' corto sul toro
export function wrappedDist(ax, ay, bx, by, w, h)         // -> number
export function angleTo(ax, ay, bx, by)                   // atan2(by-ay, bx-ax)
export function shortestAngle(from, to)                   // differenza in [-PI, PI]
export function approachAngle(from, to, maxStep)
export function circleHit(ax, ay, ar, bx, by, br)         // -> bool, SENZA wrap
export function wrappedCircleHit(ax, ay, ar, bx, by, br, w, h)  // -> bool, CON wrap
export function catmullRom(p0, p1, p2, p3, t)             // punti {x,y} -> {x,y}
export function sampleSpline(points, t)                   // points: array {x,y} (>=2) -> {x,y}
export function splineLength(points, steps = 64)
export function bezier3(p0, p1, p2, p3, t)
export function pointInPoly(px, py, verts)                // verts: [{x,y}...]
export const Ease = {
  linear, inQuad, outQuad, inOutQuad, inCubic, outCubic, inOutCubic,
  outBack, outElastic, outBounce, inOutSine, outExpo
}   // ogni funzione: (t:0..1) -> number
```

## 4. `core/rng.js`

```js
export function makeRng(seed = 1)   // mulberry32
// ritorna: { seed, next(), range(a,b), int(a,b), pick(arr), chance(p), sign(), angle(), gauss() }
// next() -> [0,1) ; int(a,b) incluso a, incluso b ; sign() -> -1|1 ; angle() -> [0,TAU)
export function hashSeed(str)       // string -> uint32
```

## 5. `core/events.js`

Bus sincrono, nessuna dipendenza.

```js
export const bus = {
  on(name, fn),          // -> funzione di unsubscribe
  once(name, fn),
  off(name, fn),
  emit(name, payload),   // payload opzionale
  clear(name)            // senza argomenti: svuota tutto
}
export function emit(name, payload)   // scorciatoia
```

### Catalogo eventi (nomi esatti, nessun altro)

| Evento | Payload | Emesso da | Ascoltato da |
|---|---|---|---|
| `sfx` | `{name, opts?}` | tutti | audio |
| `shake` | `{trauma}` 0..1 | tutti | renderer |
| `flash` | `{color, strength}` 0..1 | tutti | renderer |
| `hitstop` | `{seconds}` | tutti | renderer |
| `shoot` | `{x, y, kind}` | player/bullets | audio, particles |
| `hit:enemy` | `{enemy, damage, x, y}` | enemies (damageEnemy) | particles, audio |
| `kill:enemy` | `{enemy, x, y, points}` | enemies (damageEnemy) | scoring, particles, powerups, audio |
| `hit:asteroid` | `{asteroid, x, y}` | collisions | particles, audio |
| `split:asteroid` | `{asteroid, children, x, y}` | asteroids | particles, scoring, powerups, audio |
| `hit:player` | `{x, y, shielded}` | player (solo colpi assorbiti) | particles, audio, hud |
| `death:player` | `{x, y}` | player | particles, audio, hud, waves |
| `respawn:player` | `{x, y}` | player | particles, audio |
| `hyperspace` | `{fromX, fromY, toX, toY}` | player | particles, audio |
| `pickup` | `{kind, x, y}` | collisions | powerups, scoring, audio, hud |
| `weapon:change` | `{type, level, timer}` | powerups/player | hud, audio |
| `capture:player` | `{x, y, enemy}` | enemies | particles, audio, hud |
| `rescue:player` | `{x, y}` | collisions | particles, audio, hud |
| `combo:up` | `{combo, multiplier}` | scoring | hud, audio |
| `combo:reset` | `{combo}` | scoring | hud |
| `score:add` | `{points, x, y, label?}` | scoring | hud |
| `wave:start` | `{n, kind, name}` | waves | hud, audio, screens |
| `wave:clear` | `{n, bonus}` | waves | hud, audio, scoring |
| `boss:spawn` | `{boss}` | boss | hud, audio |
| `boss:phase` | `{boss, phase}` | boss | hud, audio |
| `boss:dead` | `{boss, x, y}` | boss | hud, audio, waves |
| `lives:change` | `{lives}` | player/scoring | hud, audio |
| `extra:life` | `{lives}` | scoring | hud, audio |
| `gameover` | `{stats}` | main | screens, audio |
| `music:intensity` | `{level}` 0..3 | waves/main | audio |

`kind` di `wave:start`: `'swarm' | 'storm' | 'boss' | 'bonus'`.

## 6. `core/pool.js`

```js
export function makePool(factory, reset, initial = 64)
// -> { get(), release(obj), active, releaseAll(), size }
// get(): prende un oggetto libero (o ne crea uno con factory()) e lo aggiunge a `active` (array)
// release(obj): lo toglie da `active` e lo rimette fra i liberi dopo reset(obj)
// L'array `active` e' sempre compattato (swap-remove), l'ordine non e' garantito.
export function sweep(array, isDead, onDead)   // rimozione in-place swap-remove, O(n)
```

## 7. `render/palette.js`

Sorgente unica del colore. Ogni token è una stringa CSS `hsl(...)`.

```js
export const PALETTE_NAMES = ['neon', 'deuteranopia', 'tritanopia', 'highContrast'];
export function setPaletteByName(name)       // default 'neon'
export function getPaletteName()
export function col(token, alpha = 1)        // -> 'hsl(h s% l% / a)'
export function hsl(h, s, l, a = 1)
export function hueOf(token)                 // -> gradi 0..360
export function shift(token, deltaHue, alpha = 1)   // stesso token, tinta ruotata
export function cycle(baseHue, t, span = 60, alpha = 1)  // arcobaleno animato
export function applyPaletteToCSS(root = document.documentElement)
   // scrive --c-<token> su :root per ogni token (es. --c-player, --c-enemy1)
export function setContrastBoost(on)         // alza la luminosita' minima dei token
```

### Token obbligatori
`bg0 bg1 bg2 grid star nebula player playerGlow thrust shield wing bulletP bulletLaser bulletHoming bulletE mine enemy1 enemy2 enemy3 enemy4 enemy5 enemy6 captor boss bossCore asteroid asteroidHot powerup ui uiDim uiAccent uiWarn danger combo gold white`

Nella palette `neon` i colori devono essere saturi e fluo (saturazione >= 85%, luminosità 55-70%)
e le sei classi `enemy1..6` devono essere ben distinte in tinta (es. 320, 190, 90, 40, 265, 0).

## 8. `render/draw.js`

Primitive neon condivise. **Tutti** disegnano solo con queste (niente `ctx.stroke()` grezzo nei
moduli di gioco) per avere un linguaggio visivo coerente.

Dipende da: `../core/math.js`, `./palette.js`.

```js
export function setGlobalGlow(multiplier)   // 0..1, il renderer lo abbassa in modalita' performance
export function neonLine(ctx, x1, y1, x2, y2, color, width = 2, glow = 12)
export function neonPath(ctx, pts, color, opts)
   // pts: [{x,y}...]; opts: {width=2, glow=12, close=false, fill=null, fillAlpha=0.15}
export function neonPoly(ctx, x, y, radius, sides, angle, color, opts)
export function neonCircle(ctx, x, y, r, color, opts)   // opts: {width, glow, fill, fillAlpha, dash}
export function neonArc(ctx, x, y, r, a0, a1, color, opts)
export function neonRect(ctx, x, y, w, h, color, opts)  // opts aggiunge {radius}
export function neonDot(ctx, x, y, r, color, intensity = 1)   // blob radiale additivo
export function neonText(ctx, text, x, y, opts)
   // opts: {size=24, color, glow=14, align='center', baseline='middle', weight=700,
   //        font='Orbitron', letterSpacing=0, alpha=1}
export function neonBar(ctx, x, y, w, h, fill01, color, opts)  // barra con cornice
export function wrapDraw(ctx, x, y, radius, drawFn)
   // chiama drawFn(px, py) 1..4 volte alle posizioni specchiate vicino ai bordi del toro.
   // OBBLIGATORIO per ogni entita' che fa wrap (nave, proiettili, asteroidi, nemici liberi).
export function withAdditive(ctx, fn)       // imposta globalCompositeOperation='lighter' e ripristina
export function shakeOffset(amount, t)      // helper deterministico per micro-jitter locale
```

## 9. `render/renderer.js`

Possiede tutti i canvas, la pipeline di post-processing e la "camera juice".
Dipende da: `../core/math.js`, `./palette.js`, `./draw.js`, `../core/events.js`.

```js
export function initRenderer(canvasEl)      // canvasEl = #scene
export function resizeRenderer()            // da chiamare su resize/orientationchange
export const view = { w: 1280, h: 720, cssW, cssH, scale, dpr, offsetX, offsetY }
export function beginScene(dt)   // -> CanvasRenderingContext2D su cui disegnare il MONDO.
   // Applica: persistenza scie (o clear se trails off), shake di camera, flash.
export function endScene()       // post-processing + composizione sul canvas visibile
export function sceneCtx()       // il ctx corrente della scena (dopo beginScene)
export function addShake(trauma) // 0..1, cumulativo, decadimento ~1.4/s, ignorato se reducedMotion
export function addFlash(color, strength)
export function addHitStop(seconds)          // max cumulativo 0.25 s
export function getTimeScale()   // 1 normalmente; 0 durante hit-stop; <1 in slow-mo
export function setSlowMo(scale, seconds)
export function setQuality(q)
   // q: {bloom:0..1, aberration:0..1, scanlines:bool, grain:0..1, trails:0..1,
   //     vignette:0..1, shakeScale:0..2}
export function getQuality()
export function setReducedMotion(on)
export function getPerf()        // -> {fps, frameMs, autoQuality:0..2}
export function screenToWorld(clientX, clientY)   // -> {x, y} in coordinate logiche
export function flushResizeCallbacks()
export function onResize(fn)     // -> unsubscribe
```

Pipeline in `endScene()` (allineata al codice il 2026-12-03; la versione precedente di questo
contratto descriveva sei passate, tre delle quali non sono più dentro il canvas):

1. **Bloom con soglia**: copia della scena ridotta (1/4), `filter: 'contrast(2.2) blur(Npx)'`,
   ricomposta con `'lighter'`. La soglia è ciò che impedisce al bloom di risommare anche il
   fondo: senza, un bloom è solo una copia sfocata dell'immagine risommata sopra sé stessa, e
   il nero smette di essere nero.
2. **Aberrazione cromatica**: due ricomposizioni del bloom con offset tinte rosso/ciano
   (`globalCompositeOperation = 'lighter'`, alpha bassa), **solo** quando c'è impatto
   (`punch > 0.02`). A riposo costava circa 6 ms a fotogramma per un fantasma di 0,77 px
   che non si vede.
3. **Flash** a schermo pieno.

**Vignettatura, scanline e grana non stanno in `endScene()`**: sono tre layer CSS sopra il
canvas. Erano tre passate a schermo pieno su contenuto *statico*, ridipinte 60 volte al secondo.

Degrado automatico: il governatore lavora sulla **mediana** del frame-time — non sulla media
mobile, che un solo stallo falsa per secondi — con soglie a 22 e 18,5 ms e due conferme di fila
prima di muoversi. Degrada **prima gli effetti, poi la risoluzione**: abbassare la risoluzione è
l'unico degrado che l'utente percepisce come sfocatura. Il fondo della scala è 1,00 pixel interni
per unità logica, mai meno.

## 10. `render/starfield.js`

Dipende da `./draw.js`, `./palette.js`, `../core/math.js`.

```js
export function initStarfield(seed = 7)
export function updateStarfield(dt, world)   // parallasse legata a world.player (vx,vy) e a world.t
export function drawStarfield(ctx, world)    // sfondo: nebulosa + 3 strati di stelle + griglia prospettica
export function setStarfieldIntensity(v)     // 0..1, alzata durante i boss
export function pulseStarfield(strength)     // onda radiale sullo sfondo (esplosioni grosse)
```

## 11. `render/particles.js`

Sistema a pool, disegna solo con `draw.js`. Dipende da `./draw.js`, `./palette.js`,
`../core/math.js`, `../core/pool.js`, `../core/events.js`.

```js
export function initParticles()
export function updateParticles(dt, world)
export function drawParticles(ctx, world)
export function clearParticles()
export function particleCount()
export function setParticleBudget(max)       // default 1400; il renderer lo abbassa in degrado
// generatori
export function spark(x, y, angle, speed, color, opts)
export function burst(x, y, count, color, opts)         // opts: {speed, spread, angle, life, size, gravity, drag}
export function explosion(x, y, color, power = 1)       // sparks + ring + debris
export function ring(x, y, color, r0, r1, duration, width = 3)
export function shockwave(x, y, color, maxR, duration)
export function debris(x, y, color, count, opts)        // segmenti che ruotano
export function trailPuff(x, y, angle, color, strength)
export function floatText(x, y, text, color, opts)      // opts: {size, rise, life, glow}
export function beam(x1, y1, x2, y2, color, duration, width)
export function sparkle(x, y, color, count)
```
`initParticles()` sottoscrive gli eventi `kill:enemy`, `hit:enemy`, `hit:asteroid`,
`split:asteroid`, `hit:player`, `death:player`, `hyperspace`, `pickup`, `shoot`, `rescue:player`
e genera da solo gli effetti: i moduli di gioco **non** chiamano i generatori per questi casi.

## 12. `core/input.js`

Dipende da `./math.js`, `../render/renderer.js` (solo `screenToWorld`), piu' `../render/draw.js`
e `../render/palette.js`, necessari a `drawTouchControls`.

```js
export function initInput(canvasEl, uiRoot)
export function pollInput()      // -> InputState (oggetto riusato, non allocare per frame)
export function endFrameInput()  // azzera i fronti di salita (`*Pressed`)
export function setTouchEnabled(on)
export function isTouchDevice()
export function getScheme()      // 'keyboard' | 'mouse' | 'gamepad' | 'touch'
export function getBindings()    // -> [{action, keys:[...], label}] per la schermata Comandi
export function setInputEnabled(on)   // off quando un overlay DOM ha il focus
export function drawTouchControls(ctx) // stick virtuali, solo se touch attivo
```

```
InputState = {
  turn: -1..1,          // rotazione (A/D, frecce, stick sinistro X)
  thrust: 0..1,         // W / freccia su / grilletto / stick sinistro Y
  reverse: 0..1,
  strafe: -1..1,        // Q/E opzionale, 0 se non usato
  aimX, aimY,           // bersaglio in coordinate logiche (mouse/stick destro)
  aimActive: bool,      // true se mouse/stick destro stanno guidando la mira
  fire: bool, firePressed: bool,
  hyperspacePressed: bool,
  bombPressed: bool,
  pausePressed: bool,
  upPressed, downPressed, leftPressed, rightPressed, confirmPressed, backPressed,
  anyPressed: bool,
  scheme: string
}
```

Mappature obbligatorie: `A/D` + `←/→` rotazione, `W/↑` spinta, `S/↓` retro, `Spazio`/click fuoco,
`Shift`/`H` iperspazio, `B` bomba, `Esc`/`P` pausa, `Invio` conferma. Gamepad standard mapping.
Touch: stick sinistro = movimento, metà destra = mira+fuoco.

## 13. `core/audio.js`

Tutto sintetizzato in WebAudio. Nessun file audio. Dipende da `./events.js`, `./math.js`.

```js
export function initAudio()           // crea AudioContext sospeso + grafo
export function resumeAudio()         // da chiamare al primo gesto utente
export function isAudioReady()
export function setVolumes({master, music, sfx})   // 0..1 ciascuno
export function getVolumes()
export function playSfx(name, opts)   // opts: {pitch=1, gain=1, pan=0}
export function startMusic()
export function stopMusic()
export function setMusicIntensity(level)   // 0 menu, 1 calmo, 2 azione, 3 boss
export function duckMusic(seconds, amount) // abbassa la musica per un colpo grosso
export function disposeAudio()
```

`initAudio()` sottoscrive da solo `sfx`, `music:intensity` e gli eventi principali
(`kill:enemy`, `hit:player`, `pickup`, `wave:start`, `boss:spawn`, `gameover`, ...).

Nomi sfx obbligatori: `shoot shootLaser shootHoming shootSpread explodeSmall explodeMed explodeBig
asteroidBreak metalHit shieldHit playerDeath respawn powerup weaponUp hyperspace waveStart waveClear
bossWarn bossHit bossPhase bossDeath comboUp extraLife captureBeam rescue enemyDive mineBeep
uiMove uiConfirm uiBack gameover tick`.

Musica: sequencer a `setTimeout`/lookahead con scheduling su `audioContext.currentTime`, 4 strati
(basso arpeggiato, pad, lead, percussioni da rumore filtrato) che entrano/escono con l'intensità.
Scala minore armonica, tempo 128 BPM, nessuna nota campionata.

## 14. `core/storage.js`

Solo `localStorage`, nessun dato personale esce dal browser. Prefisso chiavi: `chroma-swarm:`.

```js
export const DEFAULT_SETTINGS = {
  master: 0.8, music: 0.6, sfx: 0.9,
  palette: 'neon', reducedMotion: false, highContrast: false,
  shake: 1, bloom: 0.75, scanlines: true, grain: 0.3, trails: 0.6,
  showFps: false, touchControls: 'auto', renderScale: 'auto',
  difficulty: 'normale', seenTutorial: false,
}
// Allineati al codice il 2026-12-03. bloom/grain/trails erano 1 / 0,35 / 0,80: valori che
// producevano il velo descritto nel README, sez. 9. 'difficulty' e' in italiano ('normale').
// Attenzione: cambiare questi default NON cambia nulla per chi ha gia' giocato una volta,
// perche' loadSettings() consulta i default solo per i campi assenti dall'oggetto salvato.
export function loadSettings()            // merge con i default, valori fuori range scartati
export function saveSettings(settings)
export function resetSettings()
export function loadScores()              // -> [{name, score, wave, accuracy, date}] ordinati desc, max 10
export function addScore(entry)           // -> {rank, list} ; rank -1 se fuori classifica
export function clearScores()
export function loadProfile()             // -> {runs, bestWave, totalKills, totalTime}
export function updateProfile(patch)
export function isStorageAvailable()       // false in modalita' privata: tutto deve degradare bene
```

## 15. `game/state.js` (già scritto, non modificare)

Vedi il file. Struttura di `world`:

```
world = {
  t, dt, timeScale, w, h, rng, seed,
  player, bullets, ebullets, enemies, asteroids, powerups, boss,
  wave, waveKind, waveName, waveTimer, waveState,
  score, combo, comboTimer, comboBest, multiplier,
  lives, bombs, over, paused,
  stats: {shots, hits, kills, asteroids, maxCombo, waves, timeAlive, accuracy},
  formation: {x, y, dir, step, descend, speed, cols, rows, alive, slotW, slotH, originY},
  difficulty: {name, enemyFire, enemySpeed, asteroidCount, bossHp},
  flags: {bossActive, bonusStage, formationLanded, captured}
}
```

## 16. Moduli di gioco — firme

Ogni modulo espone `updateX(world, dt)` e `drawX(ctx, world)`. Nessuno disegna fuori dal proprio
turno. Tutti usano `wrapDraw` per le entità che attraversano i bordi.

### `game/player.js`
```js
export function createPlayer(world)
export function updatePlayer(world, input, dt)
export function drawPlayer(ctx, world)
export function damagePlayer(world, amount = 1, source = null)
export function killPlayer(world)
export function respawnPlayer(world)
export function hyperspace(world)
export function setWeapon(world, type, level, timer)
export function addShield(world, seconds)
export function attachWing(world)          // nave doppia dopo il salvataggio
export function detachWing(world)
export function playerFire(world, dt)
```
Fisica: `accel 520 px/s^2`, `drag 0.62/s`, `maxSpeed 520`, `turnRate 4.4 rad/s`, `radius 13`.
Con mira attiva (mouse/stick destro) la nave punta verso `aim` con `approachAngle`.
Invulnerabilità al respawn: 2.2 s con lampeggio. Iperspazio: 8 s di ricarica, 12% di rischio di
rientro sopra un ostacolo (il rischio va mostrato, non silenzioso).

### `game/bullets.js`
```js
export function initBullets(world)
export function firePlayerBullet(world, opts)  // {x,y,angle,speed,kind,damage,hue,spread}
export function fireEnemyBullet(world, opts)   // {x,y,angle,speed,kind,damage,hue,owner}
export function updateBullets(world, dt)
export function drawBullets(ctx, world)
export function clearBullets(world)
export function bulletsNear(world, x, y, r)    // per l'IA schivata
```
`kind` giocatore: `'plasma' | 'laser' | 'homing' | 'wave'`. `kind` nemico: `'bolt' | 'spread' | 'mine' | 'beam'`.
I proiettili fanno wrap; `life` in secondi; scia di 6 punti.

### `game/enemies.js`
```js
export const ENEMY_TYPES   // mappa tipo -> {hp, radius, score, color, fireRate, speed, ...}
export function spawnEnemy(world, type, opts)   // opts: {x, y, slot, path, delay}
export function updateEnemies(world, dt)
export function drawEnemies(ctx, world)
export function clearEnemies(world)
export function enemyCount(world)
export function startDive(world, enemy)
export function damageEnemy(world, enemy, amount, x, y)
```
Tipi: `grunt dart weaver bomber shielded captor`. Ogni tipo ha una silhouette vettoriale diversa
e riconoscibile (non cerchi): 6 forme distinte disegnate con `neonPath`.
Stati: `entry` (segue `path` spline) → `formation` (segue lo slot) → `dive` (bezier verso il
giocatore, poi rientro dall'alto) → `formation`. Il `captor` in picchiata apre il raggio traente.

### `game/formation.js`
```js
export function initFormation(world, cols, rows, opts)
export function updateFormation(world, dt)
export function slotPosition(world, col, row)   // -> {x, y}
export function assignSlot(world, enemy, col, row)
export function freeSlot(world, enemy)
export function formationBounds(world)          // -> {left, right, bottom}
export function makeEntryPath(world, side, index)   // -> [{x,y}...] punti di controllo Catmull-Rom
export function pickDiver(world)                // -> enemy|null
export function formationProgress(world)        // 0..1 quanto e' scesa verso la linea di fondo
```
Marcia alla Space Invaders: velocità proporzionale ai nemici rimasti (più ne restano, più lenta),
scalino verticale di `18 px` al tocco del bordo. Linea di fondo a `y = 640`: superarla = game over.

### `game/asteroids.js`
```js
export function spawnAsteroid(world, opts)   // {x, y, size:1|2|3, vx, vy, hue}
export function spawnAsteroidField(world, count)
export function updateAsteroids(world, dt)
export function drawAsteroids(ctx, world)
export function splitAsteroid(world, asteroid, impactAngle)
export function clearAsteroids(world)
```
Forma: poligono irregolare a 9-13 vertici generato da `world.rng`, rotazione propria.
`size 3` raggio 46 hp 3, `size 2` raggio 27 hp 2, `size 1` raggio 15 hp 1. Dividendosi genera 2
figli con spinta laterale. Gli asteroidi colpiscono anche i nemici (danno 1) e rimbalzano fra loro.

### `game/powerups.js`
```js
export const POWERUP_KINDS   // 'spread'|'laser'|'homing'|'shield'|'rapid'|'life'|'bomb'|'wing'|'magnet'
export function spawnPowerup(world, x, y, kind = null)   // null = sorteggio pesato
export function maybeDropPowerup(world, x, y, chance)
export function updatePowerups(world, dt)
export function drawPowerups(ctx, world)
export function applyPowerup(world, kind)
export function clearPowerups(world)
export function powerupLabel(kind)   // etichetta italiana breve per l'HUD
```
Le armi hanno durata 18 s con barra nell'HUD; raccogliere due volte la stessa arma sale di livello
(max 3). Capsula: rombo pulsante con la lettera, tinta per tipo, lenta deriva + attrazione se `magnet`.

### `game/boss.js`
```js
export function spawnBoss(world, tier)    // tier 1,2,3...
export function updateBoss(world, dt)
export function drawBoss(ctx, world)
export function damageBoss(world, amount, x, y, part = null)
export function clearBoss(world)
export function bossHpRatio(world)        // 0..1 per la barra HUD
```
Boss modulare: nucleo + 2-4 parti distruttibili (torrette/ali) con hp proprio. 3 fasi, pattern
diversi per fase (ventaglio radiale, spirale, raffica mirata, mine, raggio spazzante). Alla morte:
sequenza di esplosioni a catena di ~1.6 s con slow-mo.

### `game/collisions.js`
```js
export function initCollisions(world)
export function resolveCollisions(world, dt)
export function queryCircle(world, x, y, r, kinds)   // kinds: ['enemy','asteroid','powerup','ebullet']
```
Broadphase a griglia uniforme (celle 80 px) ricostruita ogni frame. Coppie da testare:
bullet×enemy, bullet×asteroid, bullet×boss, ebullet×player, enemy×player, asteroid×player,
asteroid×enemy, powerup×player, bullet×mine. Emette gli eventi del catalogo; **non** assegna punti
(lo fa `scoring.js`) e **non** genera particelle (lo fa `particles.js`).

### `game/scoring.js`
```js
export function initScoring(world)
export function updateScoring(world, dt)
export function addScore(world, points, x, y, label)
export function registerShot(world)
export function registerHit(world)
export function bumpCombo(world)
export function resetCombo(world)
export function comboMultiplier(world)     // 1 + floor(combo/5), max 8
export function finalStats(world)          // -> oggetto per la schermata di fine partita
```
La combo decade in 2.6 s senza uccisioni. Vita extra a 25.000 punti e ogni 50.000 dopo.

### `game/waves.js`
```js
export function initWaves(world)
export function updateWaves(world, dt)
export function startWave(world, n)
export function waveDefinition(n)   // -> {kind, name, enemies:[{type,count}], asteroids, boss}
export function isWaveClear(world)
export function skipToWave(world, n)   // usata solo dal menu sviluppo, non esposta nell'UI
```
Ciclo: ondate 1-3 swarm crescenti, ogni 4ª `storm` (pioggia di asteroidi + pochi nemici),
ogni 5ª `boss`. Dopo l'ondata 10 le composizioni si ripetono con moltiplicatori di difficoltà.
Nomi delle ondate in italiano, brevi e teatrali ("SCIAME AZZURRO", "TEMPESTA DI ROCCIA", ...).

## 17. UI

`ui/screens.js` e `ui/hud.js` costruiscono il proprio markup dentro `#ui-root` e `#hud-root`.
Non toccano `index.html`. Ogni schermata è un `<section class="screen" hidden>`.

### `ui/screens.js` + `css/ui.css`
```js
export function initScreens(opts)
  // opts: {onStart(difficulty), onResume(), onQuit(), onRestart(), onSettingsChange(settings), settings}
export function showScreen(name)   // 'title'|'howto'|'options'|'scores'|'pause'|'gameover'|'none'
export function currentScreen()
export function setGameOverData(stats)     // riempie la schermata di fine partita
export function setPauseData(world)
export function handleInput(input)         // navigazione da tastiera/gamepad
export function isOverlayOpen()
export function refreshSettingsUI(settings)
export function toast(message, seconds)
```
Requisiti UX: focus trap sull'overlay attivo, `aria-modal`, navigazione completa da tastiera e da
gamepad, `:focus-visible` ben visibile, animazioni di entrata/uscita disattivate con
`reducedMotion`, slider con valore letto a voce (`aria-valuetext`), nessun testo sotto 14 px,
contrasto AA sui testi. Tutto in italiano.

### `ui/hud.js` + `css/hud.css`
```js
export function initHud()
export function updateHud(world, dt)
export function showHud(on)
export function hudBanner(text, subtext, seconds)
export function setHudFps(show)
export function resetHud()
```
Elementi: punteggio con odometro animato, vite come icone navetta, ondata, barra combo con
moltiplicatore, slot arma con timer, barra boss (nome + fasi), avvisi contestuali, banner ondata.
`aria-live="polite"` su punteggio e banner; nessun aggiornamento DOM se il valore non cambia.

## 18. Qualità e verifica

- 60 fps su un Mac Intel con ~900 particelle e ~60 entità.
- Nessun errore in console, nessuna allocazione per frame nei percorsi caldi (usare i pool).
- `visibilitychange` → pausa automatica, audio sospeso.
- Il gioco deve essere giocabile e leggibile anche con `reducedMotion` + `highContrast` + palette
  per daltonismo.
