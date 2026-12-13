// A játék logikája: állapot, fizika, szabályok.
// Nem tud semmit a megjelenítésről (Three.js) – ettől tesztelhető és cserélhető.

import {
  BALL_DISTANCE,
  BALL_RADIUS,
  BOUNCE_HEIGHT,
  EDGE_RADIUS,
  LEVEL_SPACING,
  PLATFORM_HEIGHT,
  ROT_ACCEL,
  ROT_BRAKE,
  ROT_MAX_SPEED,
} from './config';
import { arcContains, generateLevel, norm, type LevelData } from './levels';
import { createRng, type Rng } from './rng';

/** Amit a játék a felvevőtől vár (a replay.ts Recorder-e valósítja meg). */
export interface StepRecorder {
  beforeStep(game: Game, dir: number, dragQ: number): void;
  finish(game: Game): void;
}

export type GameStatus = 'playing' | 'dead';
export type DeathReason = 'danger';

// ---------- Labda fizika ----------
export const GRAVITY = 22; // gravitációs gyorsulás (egység/s²), minden szinten ugyanaz
const RESTITUTION = 0.6; // visszapattanási tényező: pattanáskor a sebesség ennyied része marad meg
// A lyuk függőleges fala nem rugóz, csak tolja a labdát: különben a mozgó fal "ellőné" a labdát,
// gyorsabbra, mint amilyen gyorsan maga a fal mozog (ettől rángatózott a torony)
const WALL_RESTITUTION = 0.1;
const REST_SPEED = 1; // ha a visszapattanás ennél lassabb, a labda megáll (különben végtelen sok apró pattanás lenne)
const IMPACT_REF = 12; // ekkora becsapódási sebesség számít "teljes erejűnek" (kb. egy szintnyi esés)
const GROUND_FRICTION = 4; // a szinten guruló/csúszó labdát ennyivel fékezi (egység/s²)
// Ha a játékos a lyuk falát a labda felé forgatja, a labda nem tolódik oldalra, hanem átcsúszik az élen:
// lépésenként legfeljebb ennyit (egység), hogy ne ugorjon
const MAX_SLIDE = 0.05;
// Fix időlépés: a fizika MINDIG pontosan ekkora lépésekben halad, a képkockák idejétől függetlenül.
// Így ugyanabból a seedből és bemenetből mindig ugyanaz jön ki (később a szerver ezzel ellenőrzi a futást),
// és elég apró ahhoz, hogy a labda ne "ugorjon át" semmin.
export const TICK = 1 / 240;
// A húzás elforgatását ennek az egész számú többszöröseként tároljuk és alkalmazzuk.
// 2^-12 radián: kettő hatványa, ezért a q × DRAG_QUANTUM szorzás mindig pontos (nincs kerekítés).
export const DRAG_QUANTUM = 1 / 4096;
const LEVELS_AHEAD = 20; // ennyi szintet generálunk előre
const GOD_MAX_FALL = LEVEL_SPACING * 6; // God módban legfeljebb ~6 szint/másodperc (hogy követni lehessen)

/** A szint tetejének magassága (a szintek lefelé, -y irányba követik egymást). */
export function platformTop(level: number): number {
  return -level * LEVEL_SPACING + PLATFORM_HEIGHT / 2;
}

export class Game {
  readonly seed: number;
  status: GameStatus = 'playing';
  deathReason: DeathReason | null = null;
  /** Alulról, a fölötte lévő szint aljához érve halt meg (oda nem kerül festék). */
  diedFromBelow = false;

  level = 0; // a szint, amelyik felett a labda éppen van
  score = 0; // szintenként 1 pont
  bounces = 0; // hányat pattant a labda a jelenlegi szinten
  /** A labda megállt a szinten (már nem pattog): ha a lyuk alá kerül, beleesik. */
  resting = false;

  /** Tesztelő mód: a labda halhatatlan, és minden szinten átesik. */
  godMode = false;
  /** Volt-e God mód ebben a játékban (ilyenkor a rekord nem számít). */
  usedGodMode = false;

  /** Eddig lefutott fizikai lépések száma (a játékidő: ticks × TICK) */
  ticks = 0;

  rotation = 0; // a torony elfordulása (radián)
  private rotVelocity = 0;
  private input = 0; // -1: balra, 0: semmi, 1: jobbra
  private pendingDrag = 0; // egér / ujj húzásból összegyűlt, még fel nem használt elforgatás
  private acc = 0; // a képkockákból összegyűlt idő, amit még nem léptünk le (mindig < TICK)
  // Az előző fizikai lépés utáni állapot: a kirajzolás két lépés között átmenetet számol (interpolál)
  private prevRotation = 0;
  private prevBallAngle = 0;
  private prevBallY = 0;

  ballY: number; // a labda középpontjának magassága
  /** A labda szöge a világban (a torony tengelye körül). 0 = a kamera előtt. */
  ballAngle = 0;
  private ballVy = 0;
  private ballVx = 0; // oldalirányú sebesség a torony körül (ívhossz / mp)
  private rotStepVel = 0; // a torony pillanatnyi szögsebessége (húzással együtt) – a falak ennyivel mozognak
  private steer = 0; // merre forgat éppen a játékos (−1, 0, 1): nyíl vagy húzás iránya

  private source: LevelSource;
  /** A torony szintjei (előre legenerálva LEVELS_AHEAD szintnyit). */
  get levels(): readonly LevelData[] {
    return this.source.levels;
  }

  /** Ha be van állítva, minden lépés bemenetét és az ellenőrzőpontokat rögzíti (lásd replay.ts). */
  recorder?: StepRecorder;

  /** Eseményfigyelők a megjelenítéshez (hang, effekt, kijelzés) */
  /** strength: a becsapódás ereje 0..1 (a festék, a hang és az összenyomódás ehhez igazodik) */
  /** paint: hagyhat-e festékfoltot (a plafonnak ütközésnél nem) */
  onBounce?: (level: number, strength: number, paint: boolean) => void;
  /** A labda másik szintre került (lefelé vagy felfelé); a pontszám = a szint. */
  onLevelPassed?: (level: number) => void;
  onDeath?: (reason: DeathReason) => void;

  /** source: megadható egy már legenerált szintsor ugyanehhez a seedhez (visszajátszásnál szeletek között közös). */
  constructor(seed = Date.now(), source?: LevelSource) {
    this.seed = seed >>> 0; // 32 bites előjel nélküli egész (a véletlenszám-generátor is csak ennyit használ)
    if (source && source.seed !== this.seed) throw new Error('A szintforrás másik seedhez tartozik');
    this.source = source ?? new LevelSource(this.seed);
    this.ensureLevels();
    this.ballY = platformTop(0) + BALL_RADIUS + BOUNCE_HEIGHT;

    // Kezdéskor a labda a 0. szint lyukával szemben legyen, ne essen le rögtön
    const gap = this.levels[0].gap;
    this.rotation = -(gap.start + gap.length / 2 + Math.PI);
    this.savePrev();
  }

  /** Billentyű: -1 balra, 1 jobbra, 0 elengedve */
  setInput(dir: number) {
    this.input = dir;
  }

  /** Húzás: közvetlen elforgatás (radián) */
  rotateBy(angle: number) {
    this.pendingDrag += angle;
  }

  /** God mód be/ki. Kikapcsoláskor a labda onnan folytatja, ahol éppen esik. */
  toggleGodMode() {
    this.godMode = !this.godMode;
    if (this.godMode) this.usedGodMode = true;
    this.bounces = 0; // kilépéskor tiszta lappal indul a következő szint
    this.resting = false;
    return this.godMode;
  }

  /** A labda helyzete a torony saját koordinátarendszerében (szög). */
  ballLocalAngle(): number {
    // A torony θ-val elfordult, a labda a világban β szögnél van → a toronyhoz képest β − θ.
    return norm(this.ballAngle - this.rotation);
  }

  /**
   * Egy képkocka. A képkocka ideje (dt) képernyőnként és pillanatonként más (60 Hz, 144 Hz, akadozás),
   * ezért nem ezzel léptetünk: összegyűjtjük az időt, és annyi fix TICK lépést teszünk, amennyi belefér.
   * A maradék a következő képkockára marad ("akkumulátoros" ciklus, Glenn Fiedler: Fix Your Timestep!).
   */
  update(dt: number) {
    if (this.status !== 'playing') return;
    this.acc += dt;
    const ticks = Math.floor(this.acc / TICK);
    this.acc -= ticks * TICK;

    for (let i = 0; i < ticks && this.status === 'playing'; i++) {
      // A húzást szétosztjuk a képkocka lépései között (ne egyetlen lépésben rántsa meg a falat a labdán),
      // és kvantáljuk: csak a DRAG_QUANTUM egész többszörösét használjuk el, a maradék megy tovább
      const q = Math.round(this.pendingDrag / (ticks - i) / DRAG_QUANTUM);
      this.pendingDrag -= q * DRAG_QUANTUM;
      this.step(this.input, q);
    }
  }

  /**
   * Egy lépés pontosan megadott bemenettel. Az élő játék és a visszajátszás is ezen megy át,
   * ezért a kettő bitre ugyanazt számolja.
   * dir: −1 / 0 / 1 (nyilak), dragQ: a húzás ebben a lépésben, DRAG_QUANTUM egységben (egész szám)
   */
  step(dir: number, dragQ: number) {
    if (this.status !== 'playing') return;
    this.recorder?.beforeStep(this, dir, dragQ);
    this.input = dir;
    this.tick(dragQ * DRAG_QUANTUM);
    if (this.status !== 'playing') this.recorder?.finish(this);
  }

  // ---------- Állapot mentése és visszatöltése (ellenőrzőpontok) ----------
  // Csak az kell bele, ami a következő lépések kiszámolásához szükséges. A szinteket nem mentjük:
  // azok a seedből mindig ugyanúgy újragenerálódnak. (A bemenet nem állapot: minden lépés megkapja.)

  snapshot(): Float64Array {
    return Float64Array.of(
      this.ticks,
      this.rotation,
      this.rotVelocity,
      this.ballAngle,
      this.ballY,
      this.ballVx,
      this.ballVy,
      this.level,
      this.status === 'playing' ? 1 : 0,
    );
  }

  /** Egy játék a mentett állapotból folytatva (ugyanazzal a seeddel). */
  static fromSnapshot(seed: number, s: Float64Array, source?: LevelSource): Game {
    const g = new Game(seed, source);
    [g.ticks, g.rotation, g.rotVelocity, g.ballAngle, g.ballY, g.ballVx, g.ballVy, g.level] = s;
    g.score = g.level;
    g.status = s[8] === 1 ? 'playing' : 'dead';
    g.ensureLevels();
    g.savePrev();
    return g;
  }

  /** Egy fix fizikai lépés: a torony forgatása és a labda együtt. */
  private tick(drag: number) {
    this.ticks++;
    this.savePrev();
    const turn = this.updateRotationSpeed(TICK, drag); // ennyit fordul a torony ebben a lépésben
    this.rotStepVel = turn / TICK;
    this.rotation += turn;
    this.stepBall(TICK);
  }

  /** Folyamatos forgatás gyorsulással; visszaadja, mennyit fordul a torony `h` idő alatt. */
  private updateRotationSpeed(h: number, drag: number): number {
    const targetVel = this.input * ROT_MAX_SPEED;
    // Gyorsításnál ROT_ACCEL, fékezésnél (elengedés vagy irányváltás) az erősebb ROT_BRAKE
    const braking = this.input === 0 || Math.sign(this.input) !== Math.sign(this.rotVelocity);
    const maxChange = (braking ? ROT_BRAKE : ROT_ACCEL) * h;
    const diff = targetVel - this.rotVelocity;
    this.rotVelocity += Math.max(-maxChange, Math.min(maxChange, diff));

    // A játékos szándéka: a nyíl iránya, vagy ha nem nyom nyilat, a húzás iránya
    this.steer = this.input !== 0 ? this.input : Math.sign(drag);

    return this.rotVelocity * h + drag;
  }

  private savePrev() {
    this.prevRotation = this.rotation;
    this.prevBallAngle = this.ballAngle;
    this.prevBallY = this.ballY;
  }

  // ---------- Kirajzoláshoz: két fizikai lépés közötti állapot ----------
  // A képernyő nem pont a fizikai lépések pillanatában rajzol. Ha mindig a legutolsó lépést
  // mutatnánk, a mozgás apró rángásokkal haladna (pl. 144 Hz-en hol 1, hol 2 lépés esik egy képkockára).
  // Ezért az előző és a mostani lépés között arányosan átmenetet számolunk.

  private lerp(prev: number, cur: number): number {
    if (this.status !== 'playing') return cur; // halál után a pontos végállapot látszik
    return prev + (cur - prev) * (this.acc / TICK);
  }

  viewRotation(): number {
    return this.lerp(this.prevRotation, this.rotation);
  }

  viewBallAngle(): number {
    return this.lerp(this.prevBallAngle, this.ballAngle);
  }

  viewBallY(): number {
    return this.lerp(this.prevBallY, this.ballY);
  }

  /**
   * Egy apró fizikai lépés. A hengerpalástot gondolatban kiterítjük: így a labda egy korong,
   * ami vízszintesen (a torony körül, ívhosszban mérve) és függőlegesen mozoghat,
   * a szintek pedig vízszintes sávok, bennük a lyukkal.
   */
  private stepBall(h: number) {
    // Mozgás: gravitáció lefelé, oldalirányban megy, amerre lökték
    this.ballVy -= GRAVITY * h;
    if (this.godMode) this.ballVy = Math.max(this.ballVy, -GOD_MAX_FALL);
    this.ballY += this.ballVy * h;
    this.ballAngle += (this.ballVx / BALL_DISTANCE) * h;

    // Átért a szinten (a közepe a szint alja alá került) → következő szint
    while (this.ballY < platformTop(this.level) - PLATFORM_HEIGHT) this.passLevel();
    // Visszarepült a felső szint lyukán (a közepe a felső szint alja fölé került) → egy szinttel feljebb
    while (this.level > 0 && this.ballY >= platformTop(this.level - 1) - PLATFORM_HEIGHT) this.climbLevel();
    if (this.godMode) return; // God módban semmivel nem ütközik

    // A kormányzás mindig felülírja a pattanásokat. A kamera a labdát követi, ezért a képen a torony így forog:
    //   a torony forgása − a labda oldalirányú mozgása
    // Amíg a játékos kormányoz, a labdának nincs saját oldalirányú sebessége, így a képen látott forgás
    // pontosan a bemenete. (Ha a torony még a nyíllal szemben forgott, az is azonnal megáll.)
    if (this.steer !== 0) {
      this.ballVx = 0;
      if (this.rotVelocity * this.steer < 0) this.rotVelocity = 0;
    }

    this.resting = false;
    this.collidePlatform(this.level); // az alatta lévő szint (teteje, sarkai, falai)
    if (this.level > 0 && this.status === 'playing') this.collidePlatform(this.level - 1); // a fölötte lévő (alja)
    if (this.steer !== 0) this.ballVx = 0; // az ütközés se adjon neki oldalirányú sebességet

    // Ha a szinten fekszik/gurul, a súrlódás lassan megállítja (a világhoz képest:
    // a torony forog alatta, de nem viszi magával – így lehet alá forgatni a lyukat)
    if (this.resting) {
      const slow = GROUND_FRICTION * h;
      this.ballVx = Math.abs(this.ballVx) <= slow ? 0 : this.ballVx - Math.sign(this.ballVx) * slow;
    }
  }

  /**
   * Ütközés egy szinttel. A szint egy vízszintes "lap" (teteje és alja), benne a lyuk.
   * Esetek:
   *  - a szint teteje / alja: egyenesen fel / le lök
   *  - a lyuk lekerekített sarkai (fent és lent): a saroktól a labda felé mutató irányba lök → ferdén pattan
   *  - a lyuk fala: vízszintesen lök (ha forgatás közben a fal nekimegy a labdának)
   * A piros zóna a szint teljes vastagságán át ér: a teteje, az alja, a sarkai és a fala is öl.
   */
  private collidePlatform(index: number) {
    const level = this.levels[index];
    const gap = level.gap;
    const top = platformTop(index);
    const bottom = top - PLATFORM_HEIGHT;
    const middle = (top + bottom) / 2;
    const r = BALL_RADIUS;
    const a = this.ballLocalAngle();
    const paint = index === this.level; // festék csak az alattunk lévő szint tetejére/szélére kerülhet

    // 1. Tető vagy alj (ha a labda közepe nem a lyuk fölött/alatt van)
    if (!arcContains(gap, a)) {
      if (this.ballY >= middle) {
        const pen = top + r - this.ballY;
        if (pen > 0) {
          if (this.inDanger(index, a)) return this.die('danger');
          this.resolve(0, 1, pen, paint);
        }
      } else {
        const pen = this.ballY + r - bottom; // alulról ütközik a szint aljának (plafon)
        if (pen > 0) {
          if (this.inDanger(index, a)) return this.die('danger', true); // a piros zóna alulról is öl
          this.resolve(0, -1, pen, false);
        }
      }
      return;
    }

    // 2–3. A labda közepe a lyuk vonalában van: a két szél közül a közelebbit vizsgáljuk.
    // d: a labda közepe ennyire van a szél vonalától, a lyuk belseje felé (ívhosszban)
    // dir: merre van a lyuk a szélhez képest (+1: növekvő szög felé, −1: csökkenő felé)
    const toStart = norm(a - gap.start) * BALL_DISTANCE;
    const toEnd = norm(gap.start + gap.length - a) * BALL_DISTANCE;
    const [d, dir, edgeAngle] = toStart < toEnd ? [toStart, 1, gap.start] : [toEnd, -1, gap.start + gap.length];
    const solidSide = edgeAngle - dir * 0.001; // a szél tömör oldala (piros zóna-e?)

    const R = r + EDGE_RADIUS; // a labda és a lekerekítés középpontjának legkisebb távolsága
    const topCornerY = top - EDGE_RADIUS; // a felső lekerekítés középpontja: a szél vonalán, a tető alatt
    const bottomCornerY = bottom + EDGE_RADIUS; // az alsó lekerekítésé: az alj fölött
    if (this.ballY > topCornerY || this.ballY < bottomCornerY) {
      // Sarok: körív, a középpontjától a labda felé mutat a lökés iránya
      const upper = this.ballY > topCornerY;
      const dy = this.ballY - (upper ? topCornerY : bottomCornerY);
      // (Math.hypot helyett: a gyökvonás minden böngészőben bitre ugyanazt adja, a hypot nem feltétlenül)
      const dist = Math.sqrt(d * d + dy * dy);
      if (dist < R && dist > 1e-6) {
        if (this.inDanger(index, solidSide)) return this.die('danger', !upper); // fent és lent is öl
        if (this.pushedByTower(dir)) return this.slideOverEdge(upper, topCornerY, bottomCornerY, R, d, paint);
        this.resolve((dir * d) / dist, dy / dist, R - dist, paint && upper);
      }
    } else if (d < R) {
      // Fal: vízszintesen, a lyuk belseje felé lök
      if (this.inDanger(index, solidSide)) return this.die('danger');
      if (this.pushedByTower(dir)) return this.slideOverEdge(this.ballY >= middle, topCornerY, bottomCornerY, R, d, paint);
      this.resolve(dir, 0, R - d, paint);
    }
  }

  /**
   * A lyuk széle a torony forgása miatt tolná oldalra a labdát (a játékos a falat a labda felé forgatja)?
   * nx: a lökés iránya. A fal akkor tol, ha a játékos kormányoz, és a torony a lökés irányába forog.
   */
  private pushedByTower(nx: number): boolean {
    return this.steer !== 0 && this.rotStepVel * nx > 0;
  }

  /**
   * Oldalra tolás helyett a labda a lekerekített élen felcsúszik (a tetejére), vagy ha már a lyuk
   * alsó felében volt, lecsúszik (átesik a szinten). Így a torony elfordul a labda alatt, és a képen
   * látott forgás a játékosé marad: a fal nem "viszi magával" a labdát.
   * A függőleges ütközést úgy oldjuk fel, mintha a szint tetejére (vagy aljára) érkezett volna: így
   * a labda ugyanúgy pattan, mint egy sima felületen.
   */
  private slideOverEdge(up: boolean, topCornerY: number, bottomCornerY: number, R: number, d: number, paint: boolean) {
    const lift = Math.sqrt(R * R - d * d); // ilyen magasan van a lekerekítés a labda vonalában
    // Lépésenként legfeljebb MAX_SLIDE-ot csúszik: ha a labda a fal közepénél volt, ne ugorjon egyszerre
    // a szint tetejére, hanem néhány lépés alatt, folyamatosan érjen át (közben kicsit belelóghat a falba)
    if (up) this.resolve(0, 1, Math.min(MAX_SLIDE, topCornerY + lift - this.ballY), paint);
    else this.resolve(0, -1, Math.min(MAX_SLIDE, this.ballY - (bottomCornerY - lift)), false);
  }

  /**
   * Ütközés feloldása. (nx, ny): a lökés iránya (egységvektor; nx a torony körüli irány),
   * pen: ennyivel lóg bele a labda a szintbe.
   * A szint mozog (forog), ezért a sebességet a szinthez KÉPEST számoljuk:
   * a merőleges rész megfordul és csillapodik, a párhuzamos rész megmarad.
   * paint: hagyhat-e festékfoltot (a plafonon nem, mert az a szint alja, onnan nem látszana)
   */
  private resolve(nx: number, ny: number, pen: number, paint: boolean) {
    // 1. Kitoljuk a labdát a szintből
    this.ballAngle += (nx * pen) / BALL_DISTANCE;
    this.ballY += ny * pen;

    // 2. Sebesség a szinthez képest (a szint felülete a forgással együtt mozog)
    const surface = this.rotStepVel * BALL_DISTANCE;
    const rvx = this.ballVx - surface;
    const rvy = this.ballVy;
    const vn = rvx * nx + rvy * ny; // a szint felé mutató sebesség (negatív = közeledik)
    if (ny > 0.7) this.resting = true; // a szinten van (alatta a tető vagy a sarok teteje)
    if (vn >= 0) return; // már távolodik

    const impact = -vn;
    // Rugalmasság a lökés iránya szerint: függőleges (tető) = pattogós, vízszintes (fal) = csak tol,
    // a lekerekített sarkon a kettő között
    const e = WALL_RESTITUTION + (RESTITUTION - WALL_RESTITUTION) * Math.abs(ny);
    const rebound = impact * e;
    const newVn = rebound < REST_SPEED ? 0 : rebound; // túl gyenge visszapattanás → nem pattan
    // a párhuzamos rész marad, a merőleges megfordul: v' = v − (1 + e)·vn·n
    const change = newVn + impact;
    this.ballVx = surface + rvx + change * nx;
    this.ballVy = rvy + change * ny;
    if (newVn > 0) this.resting = false;

    if (rebound >= REST_SPEED) {
      this.bounces++;
      this.onBounce?.(this.level, Math.min(1, impact / IMPACT_REF), paint);
    }
  }

  private inDanger(index: number, angle: number): boolean {
    return this.levels[index].dangers.some((d) => arcContains(d, angle));
  }

  /** Visszarepült egy szinttel feljebb: a pontszám is követi. */
  private climbLevel() {
    this.level--;
    this.score = this.level;
    this.bounces = 0;
    this.onLevelPassed?.(this.level);
  }

  private passLevel() {
    this.level++;
    this.score = this.level;
    this.bounces = 0;
    this.ensureLevels();
    this.onLevelPassed?.(this.level);
  }

  private die(reason: DeathReason, fromBelow = false) {
    this.diedFromBelow = fromBelow;
    this.status = 'dead';
    this.deathReason = reason;
    this.onDeath?.(reason);
  }

  private ensureLevels() {
    this.source.ensure(this.level + LEVELS_AHEAD);
  }
}

/**
 * A torony szintjei egy seedhez. A szintek sorban generálódnak egyetlen véletlenszám-sorból
 * (és minden szint a fölötte lévőhöz igazodik), így a k. szint mindig ugyanaz, akármikor kérjük.
 * Több Game is használhatja ugyanazt (pl. a szerver egy felvétel összes szeletéhez): elég egyszer generálni.
 */
export class LevelSource {
  readonly levels: LevelData[] = [];
  private rng: Rng;

  constructor(readonly seed: number) {
    this.rng = createRng(seed);
  }

  /** Legenerálja a szinteket legalább az `index`-ig. */
  ensure(index: number) {
    while (this.levels.length <= index) {
      const above = this.levels.at(-1) ?? null;
      this.levels.push(generateLevel(this.levels.length, above, this.rng));
    }
  }
}
