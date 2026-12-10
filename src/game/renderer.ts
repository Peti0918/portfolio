// A játék 3D megjelenítése Three.js-szel.
// Csak kirajzolja a Game állapotát, a szabályokba nem szól bele.

import {
  AmbientLight,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Fog,
  Group,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  Shape,
  SphereGeometry,
  WebGLRenderer,
} from 'three';
import {
  BALL_DISTANCE,
  BALL_RADIUS,
  LEVEL_SPACING,
  PLATFORM_HEIGHT,
  POLE_RADIUS,
  TOWER_RADIUS,
} from './config';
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
  ball: '#d5b410',
  ballDead: '#e0322b',
  paint: ['#d5b410', '#c9a40c', '#e0c22a'],
};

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

  private mats = {
    platform: new MeshStandardMaterial({ color: COLORS.platform, roughness: 0.7 }),
    danger: new MeshStandardMaterial({ color: COLORS.danger, roughness: 0.5, emissive: '#5a0000' }),
    pole: new MeshStandardMaterial({ color: COLORS.pole, roughness: 0.9 }),
    ball: new MeshStandardMaterial({ color: COLORS.ball, roughness: 0.35, metalness: 0.3 }),
    // Festék: a labda színének pár árnyalata, fényes ("nedves") felülettel.
    // depthWrite: false + polygonOffset → a folt a szint lapján látszik, nem "harcol" vele.
    paint: COLORS.paint.map(
      (color) =>
        new MeshStandardMaterial({
          color,
          roughness: 0.25,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
    ),
  };
  private splats: { mesh: Mesh; age: number }[] = []; // a még "növő" foltok
  private splatCount = 0;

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

    // A labda a világban mindig a 0 szögnél van: (sin 0, cos 0) · távolság = (0, 0, d)
    this.ball = new Mesh(new SphereGeometry(BALL_RADIUS, 24, 16), this.mats.ball);
    this.ball.position.set(0, 0, BALL_DISTANCE);
    this.scene.add(this.ball);

    this.resize();
  }

  /** Új játéknál minden régi szintet eltávolítunk. */
  reset(game: Game) {
    for (const index of [...this.levelMeshes.keys()]) this.removeLevel(index);
    this.splats = [];
    this.mats.ball.color.set(COLORS.ball);
    this.cameraY = platformTop(game.level);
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
    this.animateSplats(dt);

    this.tower.rotation.y = game.rotation;
    this.ball.position.y = game.ballY;
    if (game.status === 'dead') this.mats.ball.color.set(COLORS.ballDead);

    // A kamera lágyan követi az aktuális szintet
    const targetY = platformTop(game.level);
    this.cameraY += (targetY - this.cameraY) * Math.min(1, dt * 6);
    this.camera.position.set(0, this.cameraY + 5, 9);
    this.camera.lookAt(0, this.cameraY - 1.5, 0);
    this.pole.position.y = this.cameraY - 20;

    // Háttérszín a mélység szerint
    this.bg.copy(BG_TOP).lerp(BG_HELL, Math.min(1, game.level / HELL_DEPTH));
    (this.scene.fog as Fog).color.copy(this.bg);

    this.renderer.render(this.scene, this.camera);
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
      if (obj instanceof Mesh) obj.geometry.dispose(); // a GPU memóriát is felszabadítjuk
    });
    this.levelMeshes.delete(index);
  }

  /**
   * Festékfolt oda, ahol a labda épp a szinthez ért.
   * A folt a szint csoportjába kerül, így a toronnyal együtt forog, és a szinttel együtt törlődik.
   */
  splat(game: Game, onDanger = false) {
    const level = game.levels[game.level];
    const group = this.levelMeshes.get(game.level);
    if (!level || !group) return;

    const a = game.ballLocalAngle();
    const cx = BALL_DISTANCE * Math.sin(a);
    const cz = BALL_DISTANCE * Math.cos(a);
    const top = (onDanger ? PLATFORM_HEIGHT * 1.12 : PLATFORM_HEIGHT) / 2 + 0.005;

    const mesh = new Mesh(splatGeometry(cx, cz, level.gap), pick(this.mats.paint));
    mesh.position.set(cx, top, cz);
    mesh.renderOrder = ++this.splatCount; // a későbbi folt az előzőre kerül (nem villognak)
    group.add(mesh);
    this.splats.push({ mesh, age: 0 });

    // A 0. szinten végtelen pattanás lehet: legfeljebb 25 foltot tartunk meg szintenként
    const own = group.children.filter((c) => c.userData.splat);
    mesh.userData.splat = true;
    if (own.length >= 25) {
      group.remove(own[0]);
      (own[0] as Mesh).geometry.dispose();
    }
  }

  /** A friss foltok egy pillanat alatt "szétfröccsennek" (kicsiből nőnek a végső méretükre). */
  private animateSplats(dt: number) {
    for (const s of this.splats) {
      s.age += dt;
      const t = Math.min(1, s.age / SPLAT_GROW_TIME);
      const k = 0.35 + 0.65 * (1 - (1 - t) ** 3); // gyorsan indul, lágyan áll meg
      s.mesh.scale.set(k, 1, k);
    }
    this.splats = this.splats.filter((s) => s.age < SPLAT_GROW_TIME);
  }

  dispose() {
    for (const index of [...this.levelMeshes.keys()]) this.removeLevel(index);
    this.renderer.dispose();
  }
}

const SPLAT_GROW_TIME = 0.15; // másodperc
const SPLAT_SIZE = 0.42; // a fő paca átlagos sugara

function pick<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}

/**
 * Véletlen alakú festékfolt: egy szabálytalan fő paca + néhány kisebb csepp körülötte.
 * Minden folt egy "legyező" (triangle fan): középpont + körben a szélső pontok.
 * A pontok a folt közepéhez (cx, cz) képest relatívak, de úgy vágjuk őket,
 * hogy ne lógjanak bele a lyukba, se a torony szélén túl.
 */
function splatGeometry(cx: number, cz: number, gap: Arc): BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];

  // Egy pontot (folthoz képest relatív x, z) a szint tömör részére húz vissza
  const clamp = (x: number, z: number): [number, number] => {
    let wx = cx + x;
    let wz = cz + z;
    let r = Math.hypot(wx, wz);
    let ang = Math.atan2(wx, wz); // (sin a, cos a) konvenció
    if (arcContains(gap, ang)) {
      // a lyuk közelebbi széléhez húzzuk
      const toStart = norm(ang - gap.start);
      const toEnd = norm(gap.start + gap.length - ang);
      ang = toStart < toEnd ? gap.start - 0.01 : gap.start + gap.length + 0.01;
    }
    r = Math.min(TOWER_RADIUS - 0.04, Math.max(POLE_RADIUS, r));
    wx = r * Math.sin(ang);
    wz = r * Math.cos(ang);
    return [wx - cx, wz - cz];
  };

  const blob = (ox: number, oz: number, size: number, points: number, spiky: boolean) => {
    const center = positions.length / 3;
    const [mx, mz] = clamp(ox, oz);
    positions.push(mx, 0, mz);
    const phase = Math.random() * TAU;
    for (let i = 0; i < points; i++) {
      const phi = (i / points) * TAU;
      // hullámos perem + néhány kinyúló "fröccs" csúcs
      let rad = size * (1 + 0.18 * Math.sin(3 * phi + phase) + 0.12 * Math.sin(7 * phi + phase * 2));
      if (spiky && Math.random() < 0.18) rad *= 1.4 + Math.random() * 0.5;
      const [x, z] = clamp(ox + rad * Math.cos(phi), oz + rad * Math.sin(phi));
      positions.push(x, 0, z);
    }
    for (let i = 0; i < points; i++) {
      // a sorrend miatt a háromszögek felfelé néznek
      indices.push(center, center + 1 + ((i + 1) % points), center + 1 + i);
    }
  };

  blob(0, 0, SPLAT_SIZE * (0.8 + Math.random() * 0.4), 28, true);

  const drops = 3 + Math.floor(Math.random() * 4);
  for (let i = 0; i < drops; i++) {
    const phi = Math.random() * TAU;
    const dist = SPLAT_SIZE * (1.4 + Math.random() * 0.9);
    const ox = dist * Math.cos(phi);
    const oz = dist * Math.sin(phi);
    // a lyuk fölé eső cseppeket kihagyjuk
    if (arcContains(gap, Math.atan2(cx + ox, cz + oz))) continue;
    blob(ox, oz, SPLAT_SIZE * (0.08 + Math.random() * 0.12), 10, false);
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const BEVEL = 0.05; // lekerekített élek mérete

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
