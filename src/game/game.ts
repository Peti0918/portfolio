// A játék logikája: állapot, fizika, szabályok.
// Nem tud semmit a megjelenítésről (Three.js) – ettől tesztelhető és cserélhető.

import {
  BALL_HALF_ANGLE,
  BALL_RADIUS,
  BOUNCE_HEIGHT,
  LEVEL_SPACING,
  PLATFORM_HEIGHT,
  ROT_ACCEL,
  ROT_BRAKE,
  ROT_MAX_SPEED,
} from './config';
import { arcContains, generateLevel, norm, type LevelData } from './levels';
import { createRng, type Rng } from './rng';

export type GameStatus = 'playing' | 'dead';
export type DeathReason = 'too-many-bounces' | 'danger';

/** Ennyiedik pattanásnál ér véget a játék ugyanazon a szinten (a 0. szint kivétel). */
export const MAX_BOUNCES = 3;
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

  level = 0; // a szint, amelyik felett a labda éppen van
  score = 0; // szintenként 1 pont
  bounces = 0; // hányat pattant a labda a jelenlegi szinten

  /** Tesztelő mód: a labda halhatatlan, és minden szinten átesik. */
  godMode = false;
  /** Volt-e God mód ebben a játékban (ilyenkor a rekord nem számít). */
  usedGodMode = false;

  rotation = 0; // a torony elfordulása (radián)
  private rotVelocity = 0;
  private input = 0; // -1: balra, 0: semmi, 1: jobbra
  private dragDelta = 0; // egér / ujj húzásból összegyűlt elforgatás

  ballY: number; // a labda középpontjának magassága
  private ballVy = 0;

  readonly levels: LevelData[] = [];
  private rng: Rng;

  /** Eseményfigyelők a megjelenítéshez (hang, effekt, kijelzés) */
  onBounce?: (level: number) => void;
  onLevelPassed?: (level: number) => void;
  onDeath?: (reason: DeathReason) => void;

  constructor(seed = Date.now()) {
    this.seed = seed;
    this.rng = createRng(seed);
    this.ensureLevels();
    this.ballY = platformTop(0) + BALL_RADIUS + BOUNCE_HEIGHT;

    // Kezdéskor a labda a 0. szint lyukával szemben legyen, ne essen le rögtön
    const gap = this.levels[0].gap;
    this.rotation = -(gap.start + gap.length / 2 + Math.PI);
  }

  /** Billentyű: -1 balra, 1 jobbra, 0 elengedve */
  setInput(dir: number) {
    this.input = dir;
  }

  /** Húzás: közvetlen elforgatás (radián) */
  rotateBy(angle: number) {
    this.dragDelta += angle;
  }

  /** God mód be/ki. Kikapcsoláskor a labda onnan folytatja, ahol éppen esik. */
  toggleGodMode() {
    this.godMode = !this.godMode;
    if (this.godMode) this.usedGodMode = true;
    this.bounces = 0; // kilépéskor tiszta lappal indul a következő szint
    return this.godMode;
  }

  /** A labda helyzete a torony saját koordinátarendszerében (szög). */
  ballLocalAngle(): number {
    // A labda a világban mindig a 0 szögnél van; a torony θ-val elfordult,
    // így a toronyhoz képest a -θ szögnél van.
    return norm(-this.rotation);
  }

  update(dt: number) {
    if (this.status !== 'playing') return;
    this.updateRotation(dt);
    this.updateBall(dt);
  }

  private updateRotation(dt: number) {
    // Folyamatos forgatás gyorsulással: a sebesség a cél felé közelít
    const targetVel = this.input * ROT_MAX_SPEED;
    // Gyorsításnál ROT_ACCEL, fékezésnél (elengedés vagy irányváltás) az erősebb ROT_BRAKE
    const braking = this.input === 0 || Math.sign(this.input) !== Math.sign(this.rotVelocity);
    const maxChange = (braking ? ROT_BRAKE : ROT_ACCEL) * dt;
    const diff = targetVel - this.rotVelocity;
    this.rotVelocity += Math.max(-maxChange, Math.min(maxChange, diff));

    this.rotation += this.rotVelocity * dt + this.dragDelta;
    this.dragDelta = 0;
  }

  private updateBall(dt: number) {
    const current = this.levels[this.level];

    // A pattanás magasságából és idejéből számolt gravitáció és pattanási sebesség:
    // h = g·T²/8 és v = g·T/2  →  g = 8h/T², v = 4h/T
    const T = current.bouncePeriod;
    const gravity = (8 * BOUNCE_HEIGHT) / (T * T);
    const bounceVelocity = (4 * BOUNCE_HEIGHT) / T;

    this.ballVy -= gravity * dt;
    if (this.godMode) this.ballVy = Math.max(this.ballVy, -GOD_MAX_FALL);
    this.ballY += this.ballVy * dt;

    if (this.godMode) {
      // Szabadesés: minden szinten átesik, amit elhagy, az "teljesítve"
      while (this.ballY <= platformTop(this.level) + BALL_RADIUS) this.passLevel();
      return;
    }

    const contactY = platformTop(this.level) + BALL_RADIUS;
    if (this.ballY > contactY || this.ballVy > 0) return;

    // A labda elérte a szint tetejét: lyuk, piros zóna vagy pattanás?
    const angle = this.ballLocalAngle();

    if (arcContains(current.gap, angle, -BALL_HALF_ANGLE * 0.3)) {
      // Átesik a lyukon → következő szint (és akár tovább is eshet)
      this.passLevel();
      return;
    }

    if (current.dangers.some((d) => arcContains(d, angle, BALL_HALF_ANGLE * 0.6))) {
      this.die('danger');
      return;
    }

    // Pattanás
    this.ballY = contactY;
    this.ballVy = bounceVelocity;
    this.bounces++;
    this.onBounce?.(this.level);

    // A 0. szinten végtelen idő van; utána a 3. pattanásnál vége (két pattanás belefér)
    if (this.level > 0 && this.bounces >= MAX_BOUNCES) this.die('too-many-bounces');
  }

  private passLevel() {
    this.level++;
    this.score = this.level;
    this.bounces = 0;
    this.ensureLevels();
    this.onLevelPassed?.(this.level);
  }

  private die(reason: DeathReason) {
    this.status = 'dead';
    this.deathReason = reason;
    this.onDeath?.(reason);
  }

  private ensureLevels() {
    while (this.levels.length <= this.level + LEVELS_AHEAD) {
      const above = this.levels.at(-1) ?? null;
      this.levels.push(generateLevel(this.levels.length, above, this.rng));
    }
  }
}
