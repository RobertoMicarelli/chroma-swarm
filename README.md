# CHROMA SWARM

Sparatutto spaziale neon che fonde **Space Invaders**, **Galaga** e **Asteroids**.
Canvas 2D, JavaScript vanilla con ES module nativi, **zero dipendenze npm e nessun asset**:
ogni forma e' disegnata a vettori e ogni suono e' sintetizzato a runtime nel browser. L'unica
risorsa esterna sono i due font, caricati da Google Fonts — senza rete il gioco funziona
ugualmente, con i font di sistema dichiarati come ripiego.

Costruito interamente con **Claude Code**, in gran parte da agenti in parallelo. Il processo
è raccontato nella sezione 6, con i numeri e gli errori.

### ▶ [Gioca ora](https://chroma-swarm.vercel.app)

Si apre nel browser, non c'e' niente da installare.

![Schermata titolo](schermate/01-titolo.jpg)

---

## Indice

1. [Cos'è](#1-cosè) · 2. [Le schermate](#2-le-schermate) · 3. [I tre DNA](#3-i-tre-dna)
4. [Come si gioca](#4-come-si-gioca) · 5. [Accessibilità](#5-accessibilità)
6. [Come è stato costruito](#6-come-è-stato-costruito) · 7. [Architettura](#7-architettura)
8. [Avviare in locale](#8-avviare-in-locale) · 9. [Revisioni e incidenti](#9-revisioni-e-incidenti)
10. [Cosa è verificato e cosa no](#10-cosa-è-verificato-e-cosa-no) · 11. [Licenza](#11-licenza-e-marchi)

---

## 1. Cos'è

Un arcade a ondate infinite in cui i tre classici non si alternano: convivono nello stesso
schermo. Guidi una nave con inerzia alla Asteroids dentro un'arena toroidale, contro una
formazione che marcia e accelera alla Space Invaders, da cui partono picchiate coreografate
alla Galaga — mentre gli asteroidi si frantumano attorno a te.

Niente immagini, niente file audio, niente librerie: ogni forma è disegnata a vettori su
canvas e ogni suono è sintetizzato in WebAudio al momento. L'intero gioco è il testo che
trovi in questa repo.

**Numeri:** 26 moduli JavaScript, ~14.600 righe fra JS e CSS, 0 dipendenze npm,
31 effetti sonori e un sequencer a 4 strati, 4 palette, ondate infinite.

## 2. Le schermate

| | |
|---|---|
| ![Ondata](schermate/02-ondata.jpg) | ![Mischia](schermate/03-mischia.jpg) |
| La formazione entra e marcia: Space Invaders che accelera, Galaga che picchia | Esplosioni, onde d'urto e scie. Le scie sono persistenza del fotogramma, non sprite |
| ![Boss](schermate/04-boss.jpg) | ![Come si gioca](schermate/05-come-si-gioca.jpg) |
| Boss modulare a 3 fasi con parti distruttibili, una ogni 5 ondate | Comandi e legenda delle capsule, navigabili da tastiera e gamepad |

## 3. I tre DNA

| Da | Cosa | Dove nel codice |
|---|---|---|
| **Asteroids** | Nave con inerzia (spinta + rotazione, attrito), arena toroidale con wrap su entrambi gli assi, asteroidi che si frantumano in pezzi più piccoli, iperspazio con rischio | `js/game/player.js`, `js/game/asteroids.js` |
| **Galaga** | Ingressi coreografati su spline Catmull-Rom, picchiate individuali su Bezier con rientro nello slot, raggio traente del `captor` che rapisce la nave e navetta doppia dopo il salvataggio | `js/game/formation.js`, `js/game/enemies.js` |
| **Space Invaders** | La formazione marcia lateralmente, scende di uno scalino al bordo e accelera man mano che restano meno nemici; se supera la linea di fondo la partita finisce | `js/game/formation.js` |

**Come si alternano le ondate** (`kindOf()` in `js/game/waves.js`, letto nel codice e non a memoria):
un **boss** ogni 5ª ondata; una **coreografia bonus** a punti doppi alla 3ª e poi ogni dieci
(3, 13, 23…); una **tempesta di asteroidi** ogni 4ª, *tranne* quando cade su un boss — l'ondata
20 è un boss, non una tempesta, perché il boss è valutato per primo. Tutto il resto è sciame,
crescente.

## 4. Come si gioca

| Azione | Tastiera | Mouse | Gamepad |
|---|---|---|---|
| Ruota | `A` / `D` o `←` / `→` | — | stick sinistro |
| Spinta / retro | `W` / `S` o `↑` / `↓` | — | stick sinistro |
| Mira | — | muovi il puntatore | stick destro |
| Fuoco | `Spazio` | clic | grilletto / `A` |
| Iperspazio | `Shift` o `H` | — | `X` |
| Bomba | `B` | — | `Y` |
| Pausa | `Esc` o `P` | — | Start |

Touch: stick virtuale a sinistra, metà destra per mira e fuoco, doppio tocco per l'iperspazio.

Le capsule che cadono dai nemici danno le armi (ventaglio, laser, cercatori, onda), lo scudo,
la raffica, la bomba, il gregario in formazione e la calamita. La legenda completa è dentro il
gioco, in **COME SI GIOCA**.

## 5. Accessibilità

Non è una dichiarazione: è stata provata aprendo il gioco.

- **4 palette**, fra cui due per daltonismo che rimappano l'intera scena differenziando anche
  per **luminosità**, non solo per tinta, e una ad alto contrasto.
- **Movimento ridotto**: disattiva scossa, flash, aberrazione, grana e riduce particelle e scie.
- Menu navigabili interamente da tastiera e da gamepad, focus trap sugli overlay, `aria-modal`,
  slider con `aria-valuetext`, `aria-live` su punteggio e banner, nessun testo sotto i 14 px.
- Pausa automatica quando la finestra perde il focus.

![Le quattro palette allo stesso istante di gioco](schermate/06-palette.jpg)

*Le quattro immagini sono lo **stesso identico istante di partita** — stessa formazione, stessi
proiettili, stesse posizioni, a 16 ms di distanza l'una dall'altra. Per ottenerlo il ciclo di
gioco è stato congelato e fatto avanzare di un fotogramma alla volta: quattro momenti diversi
avrebbero mostrato quattro scene diverse e non avrebbero dimostrato niente.*

## 6. Come è stato costruito

Il brief, per intero: *«un videogioco che fonda Space Invaders, Galaga e Asteroids, con
standard moderni di UX e UI, multicolore con effetto fluo, progettato ed eseguito in autonomia
usando agenti paralleli»*. Nessun vincolo di stack, nessun brand da applicare.

### Il contratto prima del codice

Il primo file scritto non è stato codice ma `ARCHITETTURA.md`: 591 righe con la firma di ogni
modulo, la forma esatta dell'oggetto `world` e — la parte che conta — il **catalogo degli
eventi**. È il meccanismo con cui 26 moduli scritti da agenti che non si parlano fra loro
riescono a comporsi: nessuno importa nessuno, tutti emettono e ascoltano sullo stesso bus.

Poi sono stati scritti a mano `index.html`, `css/base.css` e `js/game/state.js`: l'ossatura
condivisa, perché ogni agente doveva ancorarsi agli stessi id e alle stesse entità.

### I due workflow di costruzione

| | Agenti | Token | Esito |
|---|---|---|---|
| **1 — costruzione** | 18 (6 fondamenta → 9 in parallelo su gameplay e UI → 3 revisori di conformità) | ~3,2M | 14.176 righe, sintassi pulita, **37 non conformità, 7 bloccanti** |
| **2 — riparazione** | 12 (10 su file distinti + 2 verificatori avversariali) | ~1,3M | 2 soli problemi residui, entrambi minori |

In mezzo, 11 patch scritte a mano su `js/main.js`: era l'unico file non assegnato a un agente,
ed è esattamente lì che si erano accumulati i problemi di raccordo.

### La lezione che vale più del codice

**Tutti e 7 i difetti bloccanti erano di integrazione, non di logica.** Ogni singolo modulo era
corretto, ben scritto e avrebbe superato una revisione fatta sul suo file. Mancava ciò che
stava *fra* i moduli. Due agenti che si citano a vicenda nei commenti — «quello lo fa lui» —
producono codice che compila, passa la revisione e non funziona: nessuno emetteva `kill:enemy`,
quindi uccidere un nemico non dava punti, né esplosioni, né suono.

Il contratto scritto prima ha evitato il peggio (zero import rotti su 26 moduli, nessun ciclo
pericoloso), ma da solo non basta: **serve una passata di revisori che guardino solo le
giunzioni**, e poi una verifica eseguendo. Il dettaglio dei 13 difetti trovati e dei 5 falsi
allarmi è nella sezione 9.

### I due giri di rifinitura, guidati da chi ci ha giocato

Il gioco "finito" girava a **15 fps** sulla macchina vera, e la misura che diceva il contrario
era sbagliata in tre modi diversi. Il secondo giro è nato da un giudizio di due righe — *«troppo
sfocato, meno fluo»* — che si è rivelato una diagnosi esatta: su tutto lo schermo lo **0,03% dei
pixel era davvero nero**. Un gioco ambientato nello spazio profondo senza un pixel di spazio
profondo.

Entrambi i giri sono raccontati per intero nella sezione 9, con le misure prima e dopo. Sono
la parte più istruttiva del progetto, perché in tutti e due i casi **il problema non era il
codice ma il modo in cui lo stavo misurando**.

### Il metodo, in una riga

Contratto prima del codice · agenti in parallelo su file disgiunti · revisori dedicati alle
giunzioni · verificatori avversariali istruiti a demolire, non a confermare · e soprattutto
**si verifica eseguendo, non rileggendo il codice**.

Quest'ultima regola è costata cara ogni volta che è stata saltata, e ha pagato ogni volta che
è stata applicata: il bloom senza soglia, il governatore che degradava la risoluzione, la
nebulosa additiva e il tranello dei valori già salvati in `localStorage` sono stati trovati
tutti guardando i pixel di un fotogramma, non il sorgente.

## 7. Architettura

`ARCHITETTURA.md` è il **contratto**: firme di ogni modulo, forma di `world`, e soprattutto il
catalogo degli eventi (sezione 5). È il file da leggere per primo prima di toccare il codice.

```
index.html  artifact.html  avvia.command  package.json  ARCHITETTURA.md
css/       base.css  hud.css  ui.css
js/core/   math rng events pool input audio storage
js/render/ palette draw renderer starfield particles
js/game/   state player bullets enemies formation asteroids powerups boss collisions scoring waves
js/ui/     screens hud
schermate/ le immagini di questo README
```

**Pipeline grafica** (`js/render/renderer.js`): scena su canvas offscreen → bloom **con soglia**
a due passate su copia ridotta → aberrazione cromatica solo sui fotogrammi con impatto →
vignettatura, scanline CRT e grana come layer CSS fuori dal canvas, con degrado automatico
della qualità se il frame time peggiora. Le scie sono persistenza (riempimento nero parziale
invece di `clearRect`).

**Audio** (`js/core/audio.js`): tutto sintetizzato in WebAudio, 31 effetti e un sequencer
musicale a 4 strati che entrano con l'intensità (menu → azione → boss). Nessun campione,
nessun file.

## 8. Avviare in locale

Il gioco usa ES module nativi, che da `file://` il browser blocca: **serve un server**.

Su macOS, **doppio clic su `avvia.command`**: fa partire un server locale con la cache
disattivata e apre il browser. Per fermarlo, chiudi la finestra del Terminale.

Da riga di comando, in qualunque sistema:

```bash
python3 -m http.server 8123
```

poi apri `http://localhost:8123`. Attenzione: questo server **non** manda `Cache-Control:
no-store`, quindi dopo una modifica il browser può continuare a servire i moduli vecchi — è
il tranello che in sviluppo ha fatto perdere più tempo (sezione 9). `avvia.command` lo evita.

`npm start` fa partire lo stesso server base di cui sopra; `npm run check` valida i 26 moduli
con `node --check`. **Non serve `npm install`:** `package.json` non ha dipendenze ed esiste
solo per dichiarare `"type": "module"`.

## 9. Revisioni e incidenti

> La sezione più utile del file: sono gli errori che non vanno ripetuti.

### Difetti veri, trovati e corretti

| # | Problema | Causa | Correzione |
|---|---|---|---|
| 1 | **Nessuno emetteva `kill:enemy` e `hit:enemy`** | `enemies.js` e `collisions.js` si rimpallavano la responsabilità nei commenti: ciascuno dichiarava che lo faceva l'altro. Uccidere un nemico non dava punti, né esplosioni, né suono, né combo | Emissione in `damageEnemy()`, unico punto attraversato sia dalle collisioni sia dalla bomba |
| 2 | **Le capsule non comparivano mai** | `maybeDropPowerup()` non era chiamata da nessun file: l'intero sistema di potenziamenti era irraggiungibile | `powerups.js` ascolta `kill:enemy` e `split:asteroid` |
| 3 | **Potenziamento applicato due volte** | `collisions.js` chiamava `applyPowerup()` e poi emetteva `pickup`; `powerups.js` ascoltava `pickup` e lo richiamava. Bus sincrono: due vite invece di una | Rimossa la seconda chiamata |
| 4 | **Le parti del boss erano incolpibili** | Il test di collisione usava solo il cerchio del nucleo; torrette e ali stanno fuori. Col 65% di riduzione danno finché restano parti vive, il boss era quasi immortale | Test sulle parti prima del nucleo |
| 5 | **`Esc` apriva e chiudeva la pausa nello stesso frame** | Lo stesso tasto alimentava sia `pause` sia `back`, letti in sequenza nello stesso giro di loop | Rami resi mutuamente esclusivi |
| 6 | **In pausa l'input era morto** | `pollInput()` veniva chiamato solo dentro `updateWorld`, saltato in pausa: si usciva solo col mouse | Lettura input anche nel ramo in pausa |
| 7 | **Morte in 3 secondi senza sparare un colpo** | La nave nasceva a (640, 360), il centro esatto dell'arena, dove convergono traiettorie d'ingresso e picchiate | Spawn e rientro spostati nella fascia bassa (`SPAWN_Y_RATIO = 0.79`), come nei tre originali |
| 8 | **Etichette e valori scambiati nella pausa** | `.recap` è una `<dl>` con 6 figli alternati in una griglia a 3 colonne riempita per righe | `grid-auto-flow: column` su 2 righe |
| 9 | Precisione salvata come `0,42` invece di `42%` | `scoring.js` produceva 0..1, classifica e UI si aspettavano 0..100 | Conversione una sola volta, al confine, in `main.js` |
| 10 | `touchControls: 'always'` non esisteva | Tre file con tre domini di valori diversi; scegliendo SEMPRE i controlli touch non si attivavano | Allineato a `'on'` |
| 11 | `reducedMotion` non arrivava a particelle e starfield | Leggevano `world.reducedMotion`, proprietà che nessuno assegnava | Propagata da `main.js` |
| 12 | La bomba perdeva proiettili dal pool | `world.ebullets.length = 0` tronca l'array `active` del pool senza rilasciare gli oggetti | Marcatura `dead` e rilascio regolare |
| 13 | Arma ONDA implementata ma irraggiungibile | `bullets.js` la implementava per intero, ma nessuna capsula e nessuna voce in `WEAPONS` la assegnavano | Aggiunte capsula e arma |

### Falsi allarmi: cose che sembravano bug e non lo erano

Vanno registrate quanto i bug veri, perché costano tempo due volte se si ripetono.

- **"Il gioco gira a 6-12 fps."** Falso. Il browser incorporato del pannello strozza
  `requestAnimationFrame` a **esattamente 100 ms** quando la finestra di Claude non è in primo
  piano. La prova: il frame time era identico (100,1 ms) in tutte e cinque le configurazioni
  grafiche, anche con **zero** post-processing. Misurato il costo CPU reale: **0,55 ms per frame**
  (post-processing completo 0,11 ms, starfield 0,28 ms) su un budget di 16,7 ms.
  **Lezione: in questo pannello non si misurano le prestazioni dal frame rate, ma dal tempo CPU.**
- **"Le catene di nemici sono un bug grafico."** Erano 6 soli nemici disegnati con la persistenza
  delle scie a 6 fps: conseguenza del punto precedente, non un difetto.
- **"L'ondata 1 è troppo difficile."** Misurata: 0,37 colpi nemici al secondo e al massimo 11
  proiettili a schermo. È gentile. Una nave *ferma* che muore è il comportamento corretto.
- **"La barra del boss appare senza boss."** Artefatto del mio banco di prova, che scavalcava
  `newGame()` e quindi `resetHud()`. Nel flusso reale è `hidden: true`.
- **"La precisione resta a 0%."** Artefatto: chiamavo `firePlayerBullet()` direttamente, saltando
  `registerShot()` che sta in `player.js`. Dal percorso reale: 236 colpi, 64 a segno, 27,1%.

### Lezione di metodo sugli agenti paralleli

Tutti e 7 i bloccanti erano **difetti di integrazione, non di logica**: ogni singolo modulo era
corretto e ben scritto: a mancare era ciò che stava *fra* i moduli. Due agenti che si citano a
vicenda nei commenti ("lo fa lui") producono codice che compila, passa la revisione del singolo
file, e non funziona. Il contratto scritto prima ha evitato il peggio (zero import rotti su 26
moduli, nessun ciclo pericoloso), ma non basta da solo: **serve una passata di revisori che
guardino solo le giunzioni**, e poi una verifica eseguendo.

### Il gioco era ingiocabile sulla macchina vera (2026-12-02)

Il collaudo di fine costruzione diceva 0,55 ms per frame. Alla prova sulla macchina di sviluppo il gioco
girava a **15 fps**, mediana 65,8 ms, con picchi a 300 ms. Il divario fra le due cifre è la cosa
più istruttiva di tutto il progetto.

**Perché la prima misura era sbagliata.** L'avevo presa nel pannello browser incorporato, che
strozza `requestAnimationFrame` a 100 ms quando la finestra non è a fuoco, e soprattutto senza
forzare il completamento del lavoro grafico: cronometravo l'*emissione* delle chiamate di disegno,
non la loro *esecuzione*. Il lavoro vero restava in coda nel compositore e non finiva nel
cronometro. Due lezioni: **la misura va presa nel browser vero, a finestra attiva**, e la
strumentazione va scelta con la stessa diffidenza del codice — il mio secondo tentativo, con un
`getImageData` per frame come flush, gonfiava i tempi di cinque volte perché quel pattern fa
degradare il canvas a rendering software in Chrome. Tre misure, tre numeri diversi, due sbagliati.

**La causa radice.** Il costo di un frame è `area x numero di passate`, e il gioco pagava questo
conto due volte. Un canvas da 6,68 megapixel (Retina a dpr 2) attraversato da 9-10 passate a
schermo pieno, di cui le tre più care — vignettatura, scanline e grana — erano contenuto
**statico** ridipinto 60 volte al secondo. In più la scena girava a supersample 2x nel peggiore
dei due mondi: pagava 4x il disegno e poi veniva comunque *stirata in su*, perché la sorgente
(2560x1440) era più piccola della destinazione (3342x1880). La soglia che decideva il supersample
(`scale * dpr >= 1.6`) era sbagliata in partenza: il supersampling rende solo se la scena è più
grande della destinazione.

**Il degrado automatico degradava le cose sbagliate.** Scartava i campioni oltre i 250 ms, cioè
esattamente i frame peggiori, quelli per cui esisteva. Decideva su una media mobile, che un solo
stallo da memoria falsa per secondi. E quando interveniva spegneva grana e aberrazione — misurate:
**1,6 ms in due** — lasciando intatte vignettatura e scanline, che ne costavano **80**, e senza
mai toccare la risoluzione, che è la leva che conta perché pesa `k²`.

**Cosa è stato fatto.**

| Intervento | Effetto |
|---|---|
| Budget di pixel (2,3 Mpx) disaccoppiato dal `devicePixelRatio` | da 6,68 a 2,2 Mpx |
| Scena dimensionata esattamente come la destinazione, supersample via | blit 1:1 senza filtro, 1/4 del disegno |
| Vignettatura, scanline e grana fuori dal canvas, in due layer CSS | 3 passate a schermo pieno in meno |
| Contesto `alpha: false`, `clearRect` per frame eliminato | un layer trasparente in meno da comporre |
| Niente `shadowBlur` sulla seconda stroke (il nucleo) | metà delle superfici sfocate per frame |
| Cache degli sprite: LRU vero al posto di `clear()` | niente più rigenerazione di 192 sprite in blocco |
| Governatore riscritto: mediana, soglia a 1000 ms, risoluzione come prima leva | degrada ciò che costa, non la firma neon |
| Controllo "Risoluzione" nelle opzioni (AUTO / ALTA / FLUIDA) | la scelta torna all'utente |

**Risultato misurato in Chrome, a finestra attiva:** mediana da **65,8 a 17,8 ms**, p90 da 249 a
67, p99 da ~300 a 102. A quel punto il gioco è agganciato al vsync: 17,8 ms su uno schermo a
60 Hz *sono* il budget, non un residuo da limare.

**Due errori miei nel correggere, entrambi scoperti misurando.** Primo: avevo dato al governatore
soglie assolute, per cui una mediana di 16,5 ms — 60 fps esatti — veniva letta come "lento" e la
risoluzione scendeva mentre il gioco andava perfettamente. Ora il metro di paragone è il ritmo
migliore che quella macchina ha dimostrato di reggere, e servono due conferme di fila prima di
muoversi. Secondo: ero convinto che il layer della grana in `mix-blend-mode: plus-lighter` fosse
costoso. Misurato in A/B: i tre layer insieme costano **0,5 ms**. Non erano loro.

**La trappola che ha fatto perdere più tempo.** Il browser serviva i moduli ES dalla cache: per un
giro intero ho misurato codice che non era quello che avevo appena scritto, e una modifica alla
schermata Opzioni sembrava non avere effetto. Per il collaudo serve un server che mandi
`Cache-Control: no-store`; `python3 -m http.server`, quello di `avvia.command`, non lo fa.

**La parte che non è codice.** La misura è stata presa su una macchina di sviluppo già sotto
carico — memoria quasi esaurita, decine di processi del browser aperti — e con il display in
modalità Retina *scalata*, che fa ricampionare ogni fotogramma al sistema operativo. I picchi
oltre i 100 ms sono in buona parte quello, non il gioco: nessuna riga di codice li toglie.
Va detto, non nascosto dentro la media.

### Era troppo sfocato e troppo fluo (2026-12-02, secondo giro)

Rimessa in piedi la velocità, il giudizio è stato: *"ancora lentino ma meglio di prima, troppo
sfocato come effetto, rendimi più nitido l'effetto. Meno fluo."*

**Guardare l'immagine è stato più utile di rileggere il codice.** Catturato un fotogramma di
gioco e misurato: su tutta l'area di gioco **lo 0,03% dei pixel era davvero nero**, il livello
del nero stava a 27/255 e la luminanza media a 110. Un gioco ambientato nello spazio profondo
non aveva un pixel di spazio profondo: era una nebbia rosa-arancio con dentro delle forme
chiare. Le navi nemiche non si distinguevano più come sagome.

**Le cause, in ordine di peso.** Tutte misurate accendendo e spegnendo una cosa alla volta e
rimisurando il fotogramma, non dedotte:

| Causa | Perché | Luminanza media |
|---|---|---|
| partenza | | 110,5 |
| **Scie a 0,80** | la scena non veniva pulita: conservava l'80% del fotogramma prima. Il guadagno di equilibrio è 1/(1−0,8) = **5x**, e vale anche per il fondo | da sole: −53 |
| **Bloom senza soglia** | sfocava e risommava in additivo *tutta* la scena, fondo compreso: ogni pixel scuro riceveva una copia sfocata di sé stesso | da solo: −30 |
| Nebulosa additiva fino a 0,92 | alzava il livello del nero a monte di tutto | |
| Aberrazione cromatica sempre attiva | due copie sfalsate a 0,77 px: a riposo non si nota, ma sfoca tutto il fotogramma | |

Il bloom senza soglia è il difetto concettuale: un bloom serve a far brillare **le parti
luminose**. Senza soglia è solo una copia sfocata dell'immagine risommata sopra sé stessa, cioè
la definizione di velo.

**Gli otto interventi.**

| Dove | Prima | Dopo | Effetto |
|---|---|---|---|
| `renderer.js` soglia del bloom | `blur(3.4px)` | `contrast(2.2) blur(3.4px)` | sotto il 27% di luminosità non fiorisce più niente: il fondo resta nero, i nuclei neon diventano più saturi |
| `renderer.js` `TRAIL_CEIL` | scie fino a 0,80 | tetto a 0,60 | il guadagno scende da 5x a 2,5x: la scia si vede ancora, la nebbia no |
| `renderer.js` alpha del bloom | 0,80 e 0,55 | 0,78 e 0,46 | quasi invariate: con la soglia davanti non serviva tagliarle |
| `renderer.js` aberrazione | sempre, alpha 0,18 fissa | solo con `punch > 0,02`, alpha proporzionale | due passate a schermo pieno in meno sui fotogrammi calmi, e nessuno scatto all'accensione |
| `renderer.js` `GRAIN_CEIL` | grana fino a 0,35 | tetto a 0,5 del cursore | resta una texture, smette di essere sporco |
| `draw.js` alone | largo 3,4x il tratto, alpha 0,26 | largo 2,7x, alpha 0,21 | il tubo al neon si assottiglia invece di spegnersi |
| `draw.js` `coreColor` | +26 di luminosità, −28% di saturazione | +16, −14% | il nucleo smette di virare al bianco: si capisce di che colore è il neon |
| `starfield.js` nebulosa | alpha 0,62→0,92 | 0,34→0,46 | torna a leggersi come profondità invece che come foschia |

**Il risultato, allo stesso identico istante di gioco** (t = 7,0 s dell'ondata 1, stessi valori
dei cursori nelle Opzioni — il confronto è in `confronto-nitidezza.jpg`):

| | prima | dopo |
|---|---|---|
| luminanza media | 110,7 /255 | **9,1** |
| livello del nero (5° percentile) | 25,5 | **0,6** |
| schermo davvero nero | 0,04% | **79,6%** |
| saturazione media | 0,389 | **0,557** |
| bordi netti | 4,10% | **14,21%** |
| acutanza (nitidezza, indipendente dall'esposizione) | 0,172 | **0,241** |

La saturazione che **sale** del 43% è il punto: togliendo il velo i colori non si sono spenti,
si sono puliti. "Meno fluo" non ha voluto dire meno colore.

![Prima e dopo, stesso istante di gioco](confronto-nitidezza.jpg)

*Sopra: lo stesso fotogramma prima e dopo gli otto interventi.*

**Il governatore degradava la cosa sbagliata.** Scoperto per caso leggendo `perf()` durante una
prova: il gioco girava a `renderK 0.75`, cioè il gradino più basso della scala — una scena
960x540 ingrandita quasi 3 volte su uno schermo Retina. *Quella* era la sfocatura. Il giro
precedente aveva messo la risoluzione come prima leva di degrado, ragionando sul costo: la scala
pesa k², la grana frazioni di millisecondo. Il conto era giusto e la conclusione sbagliata,
perché **l'utente non guarda i millisecondi**: abbassare la risoluzione è l'unico degrado che si
vede come sfocatura. Ora l'ordine è invertito — prima gli effetti (al livello 2 il bloom si
spegne del tutto, quattro passate in meno), poi la risoluzione — e il fondo della scala è stato
alzato da 0,75 a **1,00**: sotto un pixel interno per unità logica non si scende mai più.
Di conseguenza "FLUIDA" nelle Opzioni ora vale 1,00 invece di 0,75: un po' meno veloce, molto
meno sfocata.

**Tre errori miei, tutti scoperti misurando.**

1. **Il tranello dei valori salvati.** La prima stesura abbassava i valori in
   `DEFAULT_SETTINGS`. Sarebbe stato un cambiamento invisibile: `loadSettings()` consulta i
   default solo per i campi *assenti* dall'oggetto salvato, e le impostazioni erano già in
   `localStorage` dalla prima partita. Le manopole vere vanno messe nel motore — i tetti
   `TRAIL_CEIL` e `GRAIN_CEIL` e le alpha del bloom — non nei default. I default sono stati
   allineati lo stesso, ma per chi parte da zero.
2. **La soglia "morbida" costa dieci volte quella secca.** Un verificatore ha proposto
   `brightness(0.77) contrast(1.86)` al posto di `contrast(2.2)`: matematicamente più elegante,
   rimappa 30%–100% su 0–100% senza bruciare le alte luci. Misurata su un banco di prova:
   **+3,05 ms a fotogramma contro +0,30**. In Chrome un filtro di canvas con tre funzioni prende
   una strada molto più lenta di uno con due. Scartata: a chi ha detto "ancora lentino" non si
   regalano 3 ms per una sfumatura sulle alte luci.
3. **Il primo banco di prova mentiva.** Due misure consecutive dello stesso identico codice
   davano 0,4 ms e 4,9 ms per la soglia. Il difetto era nel metodo: una sola esecuzione per
   variante, sempre nello stesso ordine, e un `getImageData` di riscaldamento che faceva
   degradare la canvas a rasterizzazione software *prima* di far partire il cronometro. Rifatto
   alternando le varianti a giri e prendendo la mediana di nove giri.

**Quanto costavano davvero le passate** (banco isolato, scena 1920x1080, mediana di 9 giri da 14
iterazioni — non dipende da `requestAnimationFrame`, quindi la misura non è falsata dallo
strozzamento di una scheda non a fuoco):

| catena di post-processing | mediana |
|---|---|
| prima: blur + aberrazione a ogni frame | 11,81 ms |
| dopo: soglia + niente aberrazione a riposo | 8,71 ms |
| (solo blur, niente aberrazione) | 6,18 ms |

L'aberrazione cromatica da sola costava **circa 6 ms a fotogramma**, ogni fotogramma, per un
fantasma di 0,77 px che a riposo non si vede. La soglia del bloom ne costa 0,3. Netto: circa
**3 ms in meno a fotogramma** sui fotogrammi calmi, oltre a tutto il guadagno visivo.

## 10. Cosa è verificato e cosa no

**Verificato eseguendo:**
- Avvio pulito, zero errori in console, 26 moduli caricati (un verificatore ha linkato ed
  *eseguito* l'intero grafo con un DOM finto: nessun errore di inizializzazione).
- Partita completa: ondate 1→8, boss che nasce, perde le 4 parti, cambia fase due volte e muore.
- Punteggio, combo (max 16), vita extra a 25.000, precisione 27,1% su 236 colpi.
- Capsule che cadono, si raccolgono e applicano l'effetto una sola volta.
- Schermate titolo, come si gioca, opzioni, pausa, con markup accessibile reale.
- Palette per daltonismo applicata a schermo.
- Motore audio: 71 oscillatori e 18 sorgenti di rumore creati **e avviati** in 1,5 s.
- Prestazioni: vedi la sezione 9. Il "0,55 ms per frame" della prima stesura era una misura
  sbagliata ed è stato ritirato.
- **Nitidezza e dosaggio del neon (secondo giro).** Confronto fotogramma contro fotogramma allo
  stesso istante di gioco, con gli stessi valori dei cursori, misurato sui pixel:
  `confronto-nitidezza.jpg`. Costo delle passate di post-processing misurato su banco isolato.
- Schermata titolo e pannello Opzioni ricontrollati a schermo dopo le modifiche: leggibili,
  nessun elemento spento dalle nuove costanti.
- 26 moduli, `node --check` pulito dopo ogni modifica.

**NON verificato:**
- **Come suona.** Il motore audio e' stato verificato a livello di segnale (71 oscillatori e
  18 sorgenti di rumore creati **e avviati**), ma nessuno l'ha ancora ascoltato: come suoni
  davvero, musica compresa, resta da giudicare a orecchio.
- **Gamepad e controlli touch**: nessun dispositivo disponibile. Il codice c'è, non è stato provato.
- **La giocabilità con un essere umano ai comandi**, a 60 fps reali. Tutte le prove di gioco sono
  simulazioni headless o con nave ferma.
- **Safari e Firefox**: provato solo sul motore del pannello (Chromium). In particolare la soglia
  del bloom usa `ctx.filter`, che i Safari vecchi non hanno: lì il ramo senza filtro resta quello
  di prima, quindi il velo tornerebbe. Non provato su un Safari vero.
- **I fotogrammi al secondo dopo questo giro, sulla macchina di sviluppo.** Il pannello del
  browser e una scheda di Chrome non a fuoco vengono entrambi strozzati, e tutte le misure di
  tempo fatte lì sono inutilizzabili (lo erano anche nel giro precedente: è lo stesso tranello,
  caduto due volte). Il guadagno di circa 3 ms è misurato su banco isolato, non in partita.
  Il verdetto sul ritmo reale ce l'ha solo chi gioca con la finestra davanti.

## 11. Licenza e marchi

Codice rilasciato con licenza **MIT**: vedi [LICENSE](LICENSE). In pratica puoi usarlo,
modificarlo e ridistribuirlo, anche commercialmente, tenendo la nota di copyright; è fornito
così com'è, senza garanzie.

**Space Invaders**, **Galaga** e **Asteroids** sono marchi registrati dei rispettivi titolari.
Questo progetto non è affiliato, sponsorizzato né autorizzato da loro: li cita come ispirazione
dichiarata e non contiene loro grafica, suoni, codice, livelli o nomi di personaggi. Tutte le
forme e tutti i suoni di CHROMA SWARM sono generati a runtime dal codice di questa repo.

I font **Orbitron** e **Rajdhani** sono caricati da Google Fonts con licenza SIL Open Font
License. Se Google Fonts non risponde, il gioco resta leggibile: i CSS dichiarano un fallback
sans-serif.

## 12. Appendice — nota di sessione

> Checkpoint di lavoro, non documentazione del gioco. Resta qui perché è il ponte fra una
> sessione di sviluppo e la successiva.

**Cosa non è stato toccato:**

- Nessun file fuori dalla cartella del progetto.
- I file originali prima delle modifiche di nitidezza sono in `_backup_nitidezza/`
  (`renderer.js`, `draw.js`, `storage.js`, `starfield.js`); quelli del giro sulle prestazioni
  in `_backup_perf/`; le schermate precedenti alle correzioni grafiche in `_backup_schermate/`.
  Niente è stato cancellato. Queste cartelle sono escluse dalla repo con `.gitignore`.
- Nessuna dipendenza installata: `package.json` non richiede `npm install`.
- Nessuna credenziale e nessun dato personale. L'unica richiesta di rete in uscita è quella ai
  font di Google; impostazioni e classifica restano in `localStorage` del browser di chi gioca,
  non vengono inviate da nessuna parte.

---

*Costruito con [Claude Code](https://claude.com/claude-code) il 2 dicembre 2026, rifinito il 3.
30 agenti in due workflow paralleli per la costruzione (~4,5M token), più due giri di messa a
punto guidati da chi ci ha giocato davvero.*
