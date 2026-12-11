// A játék 3D megjelenítése Three.js-szel.
// Csak kirajzolja a Game állapotát, a szabályokba nem szól bele.

import {
  AmbientLight,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Fog,
  Group,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  Shape,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import {
  BALL_DISTANCE,
  BALL_RADIUS,
  LEVEL_SPACING,
  PLATFORM_HEIGHT,
  POLE_RADIUS,
  TOWER_RADIUS,
  EDGE_RADIUS,
} from './config';
import { CaveLayer, ROOT_LEAD_LEVELS } from './cave';
import { platformTop, type Game } from './game';
import { TAU, arcContains, norm, type Arc, type LevelData } from './levels';

// Színek: lefelé haladva a háttér egyre vörösebb ("Falling to Hell")
const BG_TOP = new Color('#15120f');
const BG_HELL = new Color('#4a0d08');
const HELL_DEPTH = 150; // ennyi szint után éri el a legvörösebb árnyalatot

const COLORS = {
  platform: '#e9dcae',
  pole: '#2b2622',
  danger: '#e0322b',
  ballDead: '#e0322b',
};

// A labda a mélységgel egyre sötétebb: 0. szint = hófehér, BLACK_LEVEL = teljesen fekete.
// Logaritmikus skála: minden nagyságrend (10 → 100 → 1000 ...) ugyanannyit sötétít.
const BLACK_LEVEL = 100_000;
export function darkness(level: number): number {
  return Math.min(1, Math.log1p(Math.max(0, level)) / Math.log1p(BLACK_LEVEL));
}

const VISIBLE_ABOVE = 3; // ennyi szint látszik a labda fölött
const VISIBLE_BELOW = 14; // és ennyi alatta

export class GameRenderer {
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(45, 1, 0.1, 100);
  private tower = new Group(); // ez forog
  private pole: Mesh;
  private ball: Mesh;
  private levelMeshes = new Map<number, Group>();
  private cameraY = 0;
  private bg = BG_TOP.clone();
  private cave = new CaveLayer(); // háttér: cseppkövek, kőtornyok

  private mats = {
    platform: new MeshStandardMaterial({ color: COLORS.platform, roughness: 0.7 }),
    danger: new MeshStandardMaterial({ color: COLORS.danger, roughness: 0.5, emissive: '#5a0000' }),
    pole: new MeshStandardMaterial({ color: COLORS.pole, roughness: 0.9 }),
    // Physical anyag: ennél a fényvisszaverés (specularIntensity) külön állítható
    ball: new MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.3, metalness: 0, specularIntensity: 1 }),
  };
  // Festék anyagok szürkeárnyalatonként (64 fokozat), hogy ne kelljen minden folthoz újat létrehozni
  private paintCache = new Map<number, Paint>();
  private stains: { mesh: Mesh; age: number }[] = []; // a még szétfutó foltok
  private drops: Drop[] = []; // a levegőben lévő cseppek
  private splatCount = 0;
  private squash = 0;
  private ballDark = 0; // a labda sötétsége (0 = fehér, 1 = fekete) // a labda összenyomódása (1 = becsapódás pillanata, 0 = gömb)

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

    this.scene.background = this.bg;
    this.scene.fog = new Fog(this.bg, 12, 34); // a távoli szintek beleolvadnak a háttérbe

    // Kevesebb szórt fény + erősebb irányított fény = jobban elválnak a lapok (teteje, oldala)
    this.scene.add(new AmbientLight('#ffffff', 0.55));
    const sun = new DirectionalLight('#ffffff', 2.2);
    sun.position.set(4, 10, 8);
    this.scene.add(sun);

    // Az oszlop nem forog és a kamerával együtt mozog (végtelennek tűnik)
    this.pole = new Mesh(new CylinderGeometry(POLE_RADIUS, POLE_RADIUS, 80, 24), this.mats.pole);
    this.scene.add(this.pole);
    this.scene.add(this.tower);
    this.scene.add(this.cave.group);

    // A labda a világban mindig a 0 szögnél van: (sin 0, cos 0) · távolság = (0, 0, d)
    this.ball = new Mesh(new SphereGeometry(BALL_RADIUS, 24, 16), this.mats.ball);
    this.ball.position.set(0, 0, BALL_DISTANCE);
    this.scene.add(this.ball);

    this.cave.reset(this.cameraY, platformTop(ROOT_LEAD_LEVELS));
    this.resize();
  }

  /** Új játéknál minden régi szintet eltávolítunk. */
  reset(game: Game) {
    for (const index of [...this.levelMeshes.keys()]) this.removeLevel(index);
    this.stains = [];
    this.drops = [];
    this.squash = 0;
    this.ballDark = darkness(game.level);
    this.paintBall();
    this.cameraY = platformTop(game.level);
    this.cave.reset(this.cameraY, platformTop(game.level + ROOT_LEAD_LEVELS));
  }

  resize() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render(game: Game, dt: number) {
    this.syncLevels(game);
    this.animatePaint(dt);

    // A kamera mindig a labda mögött van: ha a labda oldalra gurul/pattan, a tornyot fordítjuk
    // ellenkező irányba ugyanennyivel – így a labda a kép közepén marad
    this.tower.rotation.y = game.viewRotation() - game.viewBallAngle();
    // Összenyomódás: laposabb és szélesebb lesz, az alja közben a szinten marad
    const sy = 1 - 0.32 * this.squash;
    const sxz = 1 + 0.2 * this.squash;
    this.ball.scale.set(sxz, sy, sxz);
    this.ball.position.y = game.viewBallY() - BALL_RADIUS * (1 - sy);
    if (game.status === 'dead') this.mats.ball.color.set(COLORS.ballDead);
    else {
      // lágyan követi a mélységet (ha sok szintet esel egyszerre, ne ugorjon)
      this.ballDark += (darkness(game.level) - this.ballDark) * Math.min(1, dt * 3);
      this.paintBall();
    }

    // A kamera lágyan követi az aktuális szintet
    const targetY = platformTop(game.level);
    this.cameraY += (targetY - this.cameraY) * Math.min(1, dt * 6);
    this.camera.position.set(0, this.cameraY + 5, 9);
    this.camera.lookAt(0, this.cameraY - 1.5, 0);
    this.pole.position.y = this.cameraY - 20;
    // a gyökerek a labda alatti szintig nőnek le ("a gyökerek követnek minket")
    this.cave.update(this.cameraY, platformTop(game.level + ROOT_LEAD_LEVELS), dt);

    // Háttérszín a mélység szerint
    this.bg.copy(BG_TOP).lerp(BG_HELL, Math.min(1, game.level / HELL_DEPTH));
    (this.scene.fog as Fog).color.copy(this.bg);

    this.renderer.render(this.scene, this.camera);
  }

  /**
   * A labda színe és anyaga a sötétség szerint.
   * Fehérből szürkén át feketébe; közben egyre mattabb és egyre kevésbé veri vissza a fényt.
   * Teljesen fekete + nulla fényvisszaverés = semmi árnyalás: lapos, "2D-s" fekete korong.
   */
  private paintBall() {
    const d = this.ballDark;
    const v = 1 - d;
    this.mats.ball.color.setRGB(v, v, v, SRGBColorSpace); // sRGB: a szemnek egyenletes szürkeskála
    this.mats.ball.roughness = 0.3 + 0.7 * d;
    this.mats.ball.specularIntensity = 1 - d;
  }

  /** Csak a labda közelében lévő szinteket tartjuk meg a jelenetben. */
  private syncLevels(game: Game) {
    const from = Math.max(0, game.level - VISIBLE_ABOVE);
    const to = Math.min(game.levels.length - 1, game.level + VISIBLE_BELOW);

    for (const index of [...this.levelMeshes.keys()]) {
      if (index < from || index > to) this.removeLevel(index);
    }
    for (let i = from; i <= to; i++) {
      if (!this.levelMeshes.has(i)) this.addLevel(game.levels[i]);
    }
  }

  private addLevel(level: LevelData) {
    const group = new Group();
    group.position.y = -level.index * LEVEL_SPACING;

    // A szint maga: a teljes kör a lyuk nélkül
    const solid: Arc = { start: level.gap.start + level.gap.length, length: TAU - level.gap.length };
    group.add(new Mesh(wedge(solid, PLATFORM_HEIGHT), this.mats.platform));

    // A piros zónák egy kicsit vastagabbak, így a szint "tetején" látszanak
    for (const d of level.dangers) {
      // (és kicsit szélesebbek, hogy a külső faluk ne essen egybe a szintével → nem villog)
      group.add(new Mesh(wedge(d, PLATFORM_HEIGHT * 1.12, TOWER_RADIUS + 0.03), this.mats.danger));
    }

    this.tower.add(group);
    this.levelMeshes.set(level.index, group);
  }

  private removeLevel(index: number) {
    const group = this.levelMeshes.get(index);
    if (!group) return;
    this.tower.remove(group);
    group.traverse((obj) => {
      // a GPU memóriát is felszabadítjuk (a cseppek közös geometriáját nem)
      if (obj instanceof Mesh && !obj.userData.shared) obj.geometry.dispose();
    });
    this.levelMeshes.delete(index);
  }

  /**
   * Festékfolt oda, ahol a labda épp a szinthez ért.
   * A folt a szint csoportjába kerül, így a toronnyal együtt forog, és a szinttel együtt törlődik.
   */
  splat(game: Game, onDanger = false, strength = 1) {
    // a labda becsapódáskor összenyomódik (festék nélkül is), a becsapódás erejével arányosan
    this.squash = Math.max(this.squash, strength);
    if (strength < 0.05) return; // egy apró koccanás nem fröcsköl
    const level = game.levels[game.level];
    const group = this.levelMeshes.get(game.level);
    if (!level || !group) return;

    let a = game.ballLocalAngle();
    // Ha a lyuk szélének csapódott (a közepe a lyuk fölött van), a folt a szél tömör oldalára kerül,
    // onnan pedig magától lefolyik a vágás falára
    const gap = level.gap;
    if (arcContains(gap, a)) {
      const nearStart = norm(a - gap.start) < norm(gap.start + gap.length - a);
      a = nearStart ? gap.start - 0.04 : gap.start + gap.length + 0.04;
    }
    const cx = BALL_DISTANCE * Math.sin(a);
    const cz = BALL_DISTANCE * Math.cos(a);
    const top = surfaceTop(level, a);
    const paintMat = this.paintFor(this.ballDark); // a festék színe = a labda mostani színe

    // 1. A fő paca, "ujjakkal" (kinyúló fröccscsíkokkal)
    // A festék a mélységgel fogy (ugyanazon a skálán, ahogy a labda sötétedik)
    const paint = 1 - darkness(game.level);
    if (paint < 0.02) return;
    // gyenge pattanás = kisebb paca és kevesebb csepp (a gyök miatt a kicsik is látszanak)
    const main = SPLAT_SIZE * paint * Math.sqrt(strength) * (0.85 + Math.random() * 0.3);
    this.addStain(group, cx, cz, top, splatGeometry(cx, cz, level, main, { points: 48, fingers: 7 }), paintMat);

    // 2. Szétrepülő cseppek: a legtöbb lassú és közeli, néhány gyors és messzire jut
    const count = Math.round((14 + Math.random() * 9) * paint * strength);
    for (let i = 0; i < count; i++) {
      const phi = Math.random() * TAU;
      const speed = 0.8 + Math.random() ** 2 * 3.8; // vízszintes sebesség
      const size = 0.06 - (speed / 4.6) * 0.035 + Math.random() * 0.015; // a gyors cseppek kisebbek
      const mesh = new Mesh(DROP_GEOMETRY, paintMat.drop);
      mesh.userData.shared = true; // a közös geometriát nem szabad szintenként felszabadítani
      mesh.position.set(cx + Math.cos(phi) * 0.15, top + 0.05, cz + Math.sin(phi) * 0.15);
      group.add(mesh);
      this.drops.push({
        mesh,
        level,
        paint: paintMat,
        size,
        age: 0,
        vel: new Vector3(Math.cos(phi) * speed, 1.2 + Math.random() * 2.6, Math.sin(phi) * speed),
      });
    }
  }

  /** Egy folt (fő paca vagy csepp nyoma) hozzáadása a szinthez. */
  /** A labda adott sötétségéhez tartozó festék (fröccs és csepp anyag). */
  private paintFor(dark: number): Paint {
    const key = Math.round(dark * 64);
    let paint = this.paintCache.get(key);
    if (!paint) {
      const v = 1 - key / 64;
      const color = new Color().setRGB(v, v, v, SRGBColorSpace);
      paint = {
        // fényes ("nedves") felület; depthWrite: false + polygonOffset → a folt a lapon látszik, nem "harcol" vele
        stain: new MeshStandardMaterial({
          color,
          roughness: 0.25,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
          side: DoubleSide, // a falakra folyt részt is lássuk, bármerre néz
        }),
        // a repülő cseppeknek valódi mélységük van, ezek a mélységpufferbe is írnak
        drop: new MeshStandardMaterial({ color, roughness: 0.2 }),
      };
      this.paintCache.set(key, paint);
    }
    return paint;
  }

  private addStain(group: Group, x: number, z: number, y: number, geo: BufferGeometry, paint: Paint) {
    const mesh = new Mesh(geo, paint.stain);
    mesh.position.set(x, y + 0.005, z);
    mesh.renderOrder = ++this.splatCount; // a későbbi folt az előzőre kerül (nem villognak)
    mesh.userData.stain = true;
    group.add(mesh);
    this.stains.push({ mesh, age: 0 });

    // A 0. szinten végtelen pattanás lehet: szintenként korlátozzuk a foltok számát
    const own = group.children.filter((c) => c.userData.stain);
    if (own.length > MAX_STAINS_PER_LEVEL) {
      group.remove(own[0]);
      (own[0] as Mesh).geometry.dispose();
    }
  }

  /** Foltok "szétfutása", repülő cseppek fizikája, labda összenyomódása. */
  private animatePaint(dt: number) {
    // Friss foltok: kicsiből gyorsan nőnek a végső méretükre
    for (const s of this.stains) {
      s.age += dt;
      const t = Math.min(1, s.age / SPLAT_GROW_TIME);
      const k = 0.3 + 0.7 * (1 - (1 - t) ** 3); // gyorsan indul, lágyan áll meg
      s.mesh.scale.set(k, 1, k);
    }
    this.stains = this.stains.filter((s) => s.age < SPLAT_GROW_TIME);

    // Repülő cseppek
    const alive: Drop[] = [];
    for (const d of this.drops) {
      const m = d.mesh;
      if (!m.parent) continue; // a szintje közben eltűnt
      d.age += dt;
      d.vel.y -= DROP_GRAVITY * dt;
      m.position.addScaledVector(d.vel, dt);

      // a csepp a haladás irányába nyúlik (gyorsabb → hosszabb)
      const speed = d.vel.length();
      m.quaternion.setFromUnitVectors(UP, TMP.copy(d.vel).divideScalar(speed));
      m.scale.set(d.size, d.size * (1 + speed * 0.35), d.size);

      const r = Math.hypot(m.position.x, m.position.z);
      const ang = Math.atan2(m.position.x, m.position.z);
      if (r < POLE_RADIUS) {
        m.parent.remove(m); // nekicsapódott az oszlopnak
        continue;
      }
      const onTower = r < TOWER_RADIUS - 0.04 && !arcContains(d.level.gap, ang);
      const top = surfaceTop(d.level, ang);

      if (d.vel.y < 0 && onTower && m.position.y <= top && m.position.y > top - 0.3) {
        // Leért: a haladás irányába elnyúlt kis folt marad utána
        const group = m.parent as Group;
        group.remove(m);
        const dir = Math.atan2(d.vel.z, d.vel.x);
        const hSpeed = Math.hypot(d.vel.x, d.vel.z);
        const geo = splatGeometry(m.position.x, m.position.z, d.level, d.size * 1.6, {
          points: 14,
          dir,
          stretch: Math.min(2.5, hSpeed * 0.5),
        });
        this.addStain(group, m.position.x, m.position.z, top, geo, d.paint);
        continue;
      }
      const hitLevelBelow = r < TOWER_RADIUS && m.position.y < -LEVEL_SPACING + PLATFORM_HEIGHT / 2;
      if (hitLevelBelow || m.position.y < top - 10 || d.age > 3) {
        m.parent.remove(m); // a lyukba / a torony mellett lezuhant
        continue;
      }
      alive.push(d);
    }
    this.drops = alive;

    // A labda összenyomódása gyorsan elmúlik
    this.squash = Math.max(0, this.squash - dt * 9);
  }

  dispose() {
    for (const index of [...this.levelMeshes.keys()]) this.removeLevel(index);
    this.renderer.dispose();
  }
}

// ---------- Festék ----------
const SPLAT_GROW_TIME = 0.12; // ennyi idő alatt fut szét egy folt (másodperc)
const SPLAT_SIZE = 0.36; // a fő paca átlagos sugara
const MAX_STAINS_PER_LEVEL = 150;
const DROP_GRAVITY = 18;
const DROP_GEOMETRY = new SphereGeometry(1, 8, 6); // minden csepp ezt használja, átméretezve
const UP = new Vector3(0, 1, 0);
const TMP = new Vector3();

interface Paint {
  stain: MeshStandardMaterial; // a szinten maradó folt
  drop: MeshStandardMaterial; // a repülő csepp
}

interface Drop {
  mesh: Mesh;
  vel: Vector3; // sebesség a szint saját koordinátáiban
  level: LevelData;
  paint: Paint;
  size: number;
  age: number;
}

/** A szint tetejének magassága (a szint csoportjához képest) egy adott szögnél: a piros zóna magasabb. */
function surfaceTop(level: LevelData, angle: number): number {
  const onDanger = level.dangers.some((d) => arcContains(d, angle));
  return ((onDanger ? 1.12 : 1) * PLATFORM_HEIGHT) / 2;
}

interface BlobOptions {
  points: number; // ennyi pontból áll a perem
  fingers?: number; // kinyúló fröccscsíkok száma
  dir?: number; // elnyúlás iránya (radián, az x-z síkban)
  stretch?: number; // mennyire nyúljon el abba az irányba
}

const BEVEL = EDGE_RADIUS; // a szintek lekerekített éleinek mérete (a fizika is ezzel számol)

type Vec2 = [number, number];

/** Sokszög levágása egy félsíkkal: csak azok a részek maradnak, ahol f(p) >= 0 (Sutherland–Hodgman). */
function clipHalfPlane(poly: Vec2[], f: (p: Vec2) => number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const fa = f(a);
    const fb = f(b);
    if (fa >= 0) out.push(a);
    if (fa >= 0 !== fb >= 0) {
      const t = fa / (fa - fb); // itt metszi a határt
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
  }
  return out;
}

// A szint élének lekerekítése (ahogy az ExtrudeGeometry rajzolja 2 szakasszal):
// pontok (oldalirányú eltolás, lefelé mélység) formában
const BEVEL_PATH: Vec2[] = [
  [0, 0],
  [BEVEL * Math.SQRT1_2, BEVEL * (1 - Math.SQRT1_2)],
  [BEVEL, BEVEL],
];
const BEVEL_SEG = Math.hypot(BEVEL_PATH[1][0], BEVEL_PATH[1][1]); // mindkét szakasz ilyen hosszú
const BEVEL_LEN = 2 * BEVEL_SEG;
const MAX_FLOW = BEVEL_LEN + PLATFORM_HEIGHT - 2 * BEVEL; // a festék legfeljebb a fal aljáig folyik
const RIM = TOWER_RADIUS - BEVEL; // itt ér véget a szint sík teteje, kívül már a lekerekítés jön
const PAINT_EPS = 0.006; // ennyivel a felület fölött van a festék (ne villogjon)

/**
 * A vágás falán `s` távolságra lefolyt festék helye: [oldalirányú eltolás, lefelé mélység].
 * Előbb végigmegy a lekerekítésen, utána egyenesen lefelé a falon.
 */
function flowPoint(s: number): Vec2 {
  let off: number;
  let drop: number;
  if (s <= BEVEL_SEG) {
    const t = s / BEVEL_SEG;
    off = BEVEL_PATH[1][0] * t;
    drop = BEVEL_PATH[1][1] * t;
  } else if (s <= BEVEL_LEN) {
    const t = (s - BEVEL_SEG) / BEVEL_SEG;
    off = BEVEL_PATH[1][0] + (BEVEL_PATH[2][0] - BEVEL_PATH[1][0]) * t;
    drop = BEVEL_PATH[1][1] + (BEVEL_PATH[2][1] - BEVEL_PATH[1][1]) * t;
  } else {
    off = BEVEL;
    drop = BEVEL + (s - BEVEL_LEN);
  }
  // egy hajszálnyit kifelé toljuk a felülettől (felül felfelé, a falon oldalra)
  const bend = (Math.min(s, BEVEL_LEN) / BEVEL_LEN) * (Math.PI / 2);
  return [off + PAINT_EPS * Math.sin(bend), drop - PAINT_EPS * Math.cos(bend)];
}

/**
 * Véletlen alakú festékfolt, ami a lyuk szélén túl a vágás falára is ráfolyik.
 *  1. Megrajzoljuk a folt körvonalát: hullámos perem + "ujjak"
 *     (Gauss-görbe alakú csúcsok, ezért a végük felé elvékonyodnak).
 *  2. A körvonalat a lyuk közelebbi szélénél kettévágjuk.
 *  3. Az innenső rész a szint tetejére kerül ("legyező": középpont + peremi pontok).
 *  4. A túllógó részt "ráhajtjuk" a falra (a lyuk vágására és a torony külső palástjára):
 *     amennyivel túllógott, annyit folyik lefelé (plusz egy kicsit, és néha egy-egy csorgás).
 * A csúcsok a folt közepéhez (cx, cz) képest relatívak.
 */
function splatGeometry(cx: number, cz: number, level: LevelData, size: number, opts: BlobOptions): BufferGeometry {
  const { points, fingers = 0, dir = 0, stretch = 0 } = opts;
  const gap = level.gap;
  const positions: number[] = [];
  const indices: number[] = [];

  // ---- 1. Körvonal (a torony koordinátáiban) ----
  const fingerList = Array.from({ length: fingers }, () => ({
    angle: Math.random() * TAU,
    length: 0.5 + Math.random() * 1.1,
    width: 0.07 + Math.random() * 0.08,
  }));
  const p1 = Math.random() * TAU;
  const p2 = Math.random() * TAU;
  const outline: Vec2[] = [];
  for (let i = 0; i < points; i++) {
    const phi = (i / points) * TAU;
    // hullámos perem (két különböző frekvenciájú hullám)
    let k = 1 + 0.14 * Math.sin(3 * phi + p1) + 0.08 * Math.sin(8 * phi + p2);
    // ujjak: a szög közelében egy keskeny csúcs
    for (const f of fingerList) {
      const d = Math.atan2(Math.sin(phi - f.angle), Math.cos(phi - f.angle)); // szögkülönbség -π..π
      k += f.length * Math.exp(-((d / f.width) ** 2));
    }
    // elnyúlás a haladási irányba (a csepp "csúszik" egy kicsit)
    k *= 1 + stretch * Math.max(0, Math.cos(phi - dir)) ** 2;
    outline.push([cx + size * k * Math.cos(phi), cz + size * k * Math.sin(phi)]);
  }

  // ---- 2. A lyuk közelebbi széle ----
  const centerAng = Math.atan2(cx, cz);
  const toStart = norm(gap.start - centerAng);
  const toEnd = norm(centerAng - (gap.start + gap.length));
  const sign = toStart < toEnd ? 1 : -1;
  const edgeAng = sign === 1 ? gap.start : gap.start + gap.length;
  const e: Vec2 = [Math.sin(edgeAng), Math.cos(edgeAng)]; // a vágás iránya (sugárirány)
  const n: Vec2 = [sign * Math.cos(edgeAng), -sign * Math.sin(edgeAng)]; // merőleges rá, a lyuk felé mutat
  const across = (p: Vec2) => p[0] * n[0] + p[1] * n[1]; // mennyire van a vágáson túl (+ = a lyuk fölött)
  const along = (p: Vec2) => p[0] * e[0] + p[1] * e[1]; // milyen messze van a tengelytől a vágás mentén

  // A piros zóna magasabb, onnan nem folyik le a festék (és oda sem)
  const flat = PLATFORM_HEIGHT / 2;
  const flows = surfaceTop(level, centerAng) === flat && surfaceTop(level, edgeAng - sign * 0.001) === flat;

  // ---- 3. A szint teteje ----
  const top = clipHalfPlane(outline, (p) => -across(p));
  positions.push(0, 0, 0); // középpont
  for (const p of top) {
    // a túlsó lyukszélen és a torony peremén túl ne lógjon
    let r = Math.hypot(p[0], p[1]);
    let ang = Math.atan2(p[0], p[1]);
    if (arcContains(gap, ang)) {
      ang = norm(ang - gap.start) < norm(gap.start + gap.length - ang) ? gap.start : gap.start + gap.length;
    }
    r = Math.min(RIM, Math.max(POLE_RADIUS, r));
    positions.push(r * Math.sin(ang) - cx, 0, r * Math.cos(ang) - cz);
  }
  const m = top.length;
  for (let i = 0; i < m; i++) indices.push(0, 1 + ((i + 1) % m), 1 + i);

  // ---- 4. Lefolyás a falakra ----
  // Egy "csík" oszlopokból áll a perem mentén; minden oszlop a peremtől `h` hosszan folyik lefelé.
  // A sorok a lekerekítés töréspontjainál vannak, hogy a háromszögek kövessék a felületet,
  // és ne vágjanak bele a szintbe.
  const ROWS = [0, BEVEL_SEG, BEVEL_LEN];
  const strip = (cols: { edge: Vec2; out: Vec2; h: number }[]) => {
    // Néhány keskeny csorgás, ami tovább folyik lefelé
    const drips = Array.from({ length: Math.floor(Math.random() * 3) }, () => ({
      at: Math.random() * (cols.length - 1),
      width: 0.6 + Math.random() * 1.5, // oszlopban mérve
      length: 0.04 + Math.random() * 0.12,
    }));
    const base = positions.length / 3;
    cols.forEach((c, j) => {
      let h = c.h * 1.3; // a festék kicsit tovább folyik, mint amennyit túllógott
      if (h > 0.005) for (const d of drips) h += d.length * Math.exp(-(((j - d.at) / d.width) ** 2));
      h = Math.min(h, MAX_FLOW);
      for (const sv of [...ROWS.map((r) => Math.min(h, r)), h]) {
        const [off, drop] = flowPoint(sv);
        positions.push(c.edge[0] + off * c.out[0] - cx, -0.005 - drop, c.edge[1] + off * c.out[1] - cz);
      }
    });
    const R = ROWS.length + 1; // csúcsok oszloponként
    for (let j = 0; j < cols.length - 1; j++) {
      for (let k = 0; k < R - 1; k++) {
        const a = base + j * R + k;
        const b = a + R;
        indices.push(a, b, b + 1, a, b + 1, a + 1);
      }
    }
  };

  // 4a. A lyuk vágásának fala
  const over = flows ? clipHalfPlane(outline, across) : [];
  if (over.length >= 3) {
    let umin = Infinity;
    let umax = -Infinity;
    for (const p of over) {
      umin = Math.min(umin, along(p));
      umax = Math.max(umax, along(p));
    }
    umin = Math.max(umin, POLE_RADIUS);
    umax = Math.min(umax, RIM - 0.01);

    if (umax - umin > 0.01) {
      // A túllógás mélysége egy adott sugárnál: a vágásra merőleges egyenes és a sokszög metszéseiből a legnagyobb
      const overhang = (u: number) => {
        let best = 0;
        for (let i = 0; i < over.length; i++) {
          const a = over[i];
          const b = over[(i + 1) % over.length];
          const ua = along(a);
          const ub = along(b);
          if (ua === ub || (ua - u) * (ub - u) > 0) continue;
          const t = (u - ua) / (ub - ua);
          best = Math.max(best, across(a) + t * (across(b) - across(a)));
        }
        return best;
      };
      const COLS = 16;
      strip(
        Array.from({ length: COLS + 1 }, (_, j) => {
          const u = umin + ((umax - umin) * j) / COLS;
          return { edge: [u * e[0], u * e[1]] as Vec2, out: n, h: overhang(u) };
        }),
      );
    }
  }

  // 4b. A torony külső palástja: ami a peremen túllógott, az lefolyik az oldalán
  if (surfaceTop(level, centerAng) === flat) {
    // Milyen szögtartományban lóg túl a folt? (a folt közepéhez mért szögkülönbségben)
    const rel = (p: Vec2) => Math.atan2(Math.sin(Math.atan2(p[0], p[1]) - centerAng), Math.cos(Math.atan2(p[0], p[1]) - centerAng));
    let dmin = Infinity;
    let dmax = -Infinity;
    outline.forEach((p, i) => {
      const q = outline[(i + 1) % outline.length];
      if (Math.hypot(p[0], p[1]) > RIM || Math.hypot(q[0], q[1]) > RIM) {
        for (const x of [p, q]) {
          dmin = Math.min(dmin, rel(x));
          dmax = Math.max(dmax, rel(x));
        }
      }
    });

    if (dmax > dmin) {
      // A sugár irányú egyenes és a körvonal legtávolabbi metszéspontja = meddig ér ki a folt abban az irányban
      const reach = (theta: number) => {
        const d: Vec2 = [Math.sin(theta), Math.cos(theta)];
        let best = 0;
        for (let i = 0; i < outline.length; i++) {
          const a = outline[i];
          const b = outline[(i + 1) % outline.length];
          const ab: Vec2 = [b[0] - a[0], b[1] - a[1]];
          const den = ab[0] * d[1] - ab[1] * d[0];
          if (Math.abs(den) < 1e-12) continue;
          const t = -(a[0] * d[1] - a[1] * d[0]) / den;
          if (t < 0 || t > 1) continue;
          const dist = (a[0] + t * ab[0]) * d[0] + (a[1] + t * ab[1]) * d[1];
          best = Math.max(best, dist);
        }
        return best;
      };
      // kb. 2 cm-enként egy oszlop, hogy a keskeny "ujjak" se vesszenek el
      const cols = Math.min(64, Math.max(8, Math.ceil(((dmax - dmin) * RIM) / 0.02)));
      strip(
        Array.from({ length: cols + 1 }, (_, j) => {
          const theta = centerAng + dmin + ((dmax - dmin) * j) / cols;
          const out: Vec2 = [Math.sin(theta), Math.cos(theta)];
          // a lyuk fölött és a (magasabb) piros zónán nincs fal, oda nem folyik
          const solid = !arcContains(gap, theta) && surfaceTop(level, theta) === flat;
          return { edge: [RIM * out[0], RIM * out[1]] as Vec2, out, h: solid ? Math.max(0, reach(theta) - RIM) : 0 };
        }),
      );
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Egy minden oldalról zárt "tortaszelet" (körgyűrű-cikk) a szint ívéből.
 * Lépések:
 *  1. 2D-ben megrajzoljuk a körvonalát: külső ív oda, belső ív vissza.
 *  2. Az ExtrudeGeometry "kihúzza" vastag lappá: így teteje, alja, íves oldalai
 *     ÉS a vágásoknál sík oldalfalai is lesznek (a CylinderGeometry-nél ezek hiányoztak).
 *  3. Elforgatjuk, hogy a lap vízszintes legyen.
 * Szögkonvenció, mint a játékban: egy `a` szögű pont helye (sin a, cos a).
 */
function wedge(arc: Arc, height: number, outer = TOWER_RADIUS): ExtrudeGeometry {
  const R = outer - BEVEL; // a lekerekítés kifelé nő, ezért eggyel beljebb rajzolunk
  const r = POLE_RADIUS * 0.9; // kicsit belelóg az oszlopba, hogy ne legyen rés
  const steps = Math.max(4, Math.ceil((arc.length / TAU) * 96));

  // 2D pont: (x, y) = (R·sin a, −R·cos a); az elforgatás után ebből (R·sin a, ·, R·cos a) lesz
  const shape = new Shape();
  for (let i = 0; i <= steps; i++) {
    const a = arc.start + (arc.length * i) / steps;
    const p = [R * Math.sin(a), -R * Math.cos(a)] as const;
    if (i === 0) shape.moveTo(p[0], p[1]);
    else shape.lineTo(p[0], p[1]);
  }
  for (let i = steps; i >= 0; i--) {
    const a = arc.start + (arc.length * i) / steps;
    shape.lineTo(r * Math.sin(a), -r * Math.cos(a));
  }

  const depth = height - 2 * BEVEL;
  const geo = new ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelSize: BEVEL,
    bevelThickness: BEVEL,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geo.rotateX(-Math.PI / 2); // a kihúzás iránya (z) felfelé (y) mutasson
  geo.translate(0, -depth / 2, 0); // függőlegesen középre
  return geo;
}
