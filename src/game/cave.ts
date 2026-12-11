// Barlang háttér: göcsörtös barlangfal + cseppkövek, felfelé növő kövek és hosszú kőtornyok.
// Tisztán megjelenítés, a játék szabályaihoz nem szól bele.
//
// Működés:
//  - Induláskor legyártunk egy "alakbankot" (néhány előre elkészített kőgeometria fajtánként),
//    és egy fix méretű tárgykészletet (pool). Játék közben semmit nem hozunk létre és nem törlünk.
//  - Ami a kamera fölé kerül, azt "újrahasznosítjuk": új alakot, helyet, méretet kap,
//    és lekerül a sor aljára. Így végtelennek tűnik a barlang. A fal ugyanígy, darabokból áll.
//  - A kövek NEM forognak a toronnyal (a barlang áll, csak a torony forog).
//    A mélységérzetet a perspektíva adja: a távoli kövek lassabban úsznak felfelé.
//  - Lefelé futó L-System erek: minden kövön van egy második, ugyanolyan alakú réteg, amire
//    a "születési térkép" (veins.ts) van ráhúzva. Az anyag `alphaTest` küszöbét lassan csökkentjük,
//    így az ér a gyökértől az ágak mentén "kinő" a kövön – egyetlen szám animálásával.
//  - Térhatás: a csúcsok színe ("vertex color") árnyékolja a követ: a mélyedések sötétebbek,
//    a kidudorodások és a nedves hegyek világosabbak (egyszerű "ambient occlusion").

import {
  BackSide,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  LatheGeometry,
  Mesh,
  MeshStandardMaterial,
  RepeatWrapping,
  Vector2,
} from 'three';
import { LEVEL_SPACING, TOWER_RADIUS } from './config';
import { createVeinTexture, PATTERNS, thresholdFor } from './veins';

// ---------- Hangolható értékek ----------
export const CAVE_START = 10; // ettől a szinttől jelennek meg a kövek
const CAVE_FULL = 40; // itt éri el a teljes sűrűséget
const POOL_SIZE = 55; // ennyi kő létezik egyszerre
const ABOVE = 16; // a kamera fölött ennyi egységgel már nem látszik → újrahasznosítható
const SPAN = 64; // ekkora függőleges sávban vannak a kövek
const TOWER_CLEARANCE = 0.6; // ennyi hely marad legalább a kő és a torony pereme között
// A kamera felőli oldalon (±70°) nincs kő, hogy ne takarja el a játékot
const FRONT_FREE = (70 * Math.PI) / 180;

// Barlangfal: a sugara a mélységgel szűkül (tágas aknából barlangba érünk)
const WALL_OPEN_LEVEL = 0; // itt még nagyon messze van (beleveszik a ködbe)
const WALL_CLOSED_LEVEL = 25; // itt éri el a végleges méretét
const WALL_FAR = 70;
const WALL_NEAR = 15;
const WALL_SEGMENTS = 4; // ennyi fal-darab van egyszerre
const WALL_SEG_HEIGHT = 22;

const ROCK_COLOR = '#f2edea'; // a csúcsszínek ezt sötétítik/világosítják

// Erek: a kövek ennyied részén fut végig minta; a színe a mélységgel zöldből izzó narancsba vált
const VEIN_CHANCE = 0.9;
const VEIN_TOP = new Color('#ff0000'); // ez nem gyökér, nem tudjuk mi ez valójában.
const VEIN_DEEP = new Color('#8c0000'); // sötétebb, vér szín
// "A gyökerek követnek minket": közös gyökérfront, ami a labda alá kúszik.
// Minden kövön eddig a magasságig nő le az ér.
export const ROOT_LEAD_LEVELS = 3; // ennyi szinttel a labda alá nyúlnak a gyökerek (kicsit előtte járnak)
const ROOT_FOLLOW = 2; // ekkora sebességgel zárkózik fel a front (nagyobb = szorosabb követés)

type Kind = 'stalactite' | 'stalagmite' | 'column';

interface Shape {
  geometry: BufferGeometry;
  halfHeight: number; // a geometria középpontja körül ±halfHeight magas
  reach: number; // a legtávolabbi pontja ennyire van a saját függőleges tengelyétől (görbülettel együtt)
}

interface Item {
  mesh: Mesh;
  halfHeight: number; // a jelenlegi méretezéssel
  vein: Vein;
}

interface Vein {
  mesh: Mesh; // a kő gyereke: ugyanaz az alak, rajta a minta
  material: MeshStandardMaterial; // kövenként saját, mert mindegyik a saját ütemében nő
  progress: number; // 0 = semmi, 1 = a teljes minta (a kő teljes hosszán)
}

/** Az erek színe egy adott szinten: logaritmikusan, a 10. szinten zöld, az 1000. körül izzó narancs. */
function veinColor(level: number): Color {
  const t = clamp01(Math.log10(Math.max(1, level / CAVE_START)) / 2);
  return VEIN_TOP.clone().lerpHSL(VEIN_DEEP, t);
}

/** A barlangfal sugara egy adott magasságban (világ y). */
export function wallRadius(y: number): number {
  const level = -y / LEVEL_SPACING;
  const t = smoothstep(WALL_OPEN_LEVEL, WALL_CLOSED_LEVEL, level);
  return WALL_FAR + (WALL_NEAR - WALL_FAR) * t;
}

export class CaveLayer {
  readonly group = new Group();
  private items: Item[] = [];
  private walls: Mesh[] = [];
  private bank: Record<Kind, Shape[]>;
  private nextY = 0; // ide kerül a következő újrahasznosított kő (a sor alja)
  private nextWallY = 0; // a legalsó fal-darab alja
  private rootFront = 0; // a gyökérfront magassága (világ y): eddig nőttek le az erek
  private material = new MeshStandardMaterial({
    color: ROCK_COLOR,
    roughness: 0.9,
    flatShading: true, // lapos, szögletes "low-poly" kő
    vertexColors: true, // a csúcsonkénti árnyékolás (mélyedés sötét, dudor világos)
  });
  private wallMaterial = new MeshStandardMaterial({
    color: ROCK_COLOR,
    roughness: 1,
    flatShading: true,
    vertexColors: true,
    side: BackSide, // belülről nézzük a "csövet"
  });

  // A 4 féle L-System minta textúrája; az összes kő ezeken osztozik
  private veinTextures: CanvasTexture[] = PATTERNS.map((pattern) => {
    const texture = createVeinTexture(pattern);
    texture.flipY = false; // a vászon teteje legyen v = 0, azaz a kő teteje (a gyökér ott van)
    texture.wrapS = RepeatWrapping;
    texture.repeat.set(2, 1); // körben kétszer, hogy a kő minden oldalán legyen minta
    return texture;
  });

  constructor() {
    this.bank = {
      stalactite: Array.from({ length: 8 }, () => buildShape('stalactite')),
      stalagmite: Array.from({ length: 8 }, () => buildShape('stalagmite')),
      column: Array.from({ length: 5 }, () => buildShape('column')),
    };
    for (let i = 0; i < POOL_SIZE; i++) {
      const mesh = new Mesh(this.bank.stalactite[0].geometry, this.material);
      this.group.add(mesh);
      const material = new MeshStandardMaterial({
        roughness: 0.5,
        emissiveIntensity: 1.3, // világít: a köd és a sötét kő előtt is jól látszik
        alphaMap: this.veinTextures[0],
        alphaTest: thresholdFor(0),
        // ugyanaz a felület, mint a kőé: a polygonOffset miatt az ér "nyer" a mélységvizsgálatban
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -4,
      });
      const veinMesh = new Mesh(mesh.geometry, material);
      mesh.add(veinMesh); // gyerek: a kővel együtt mozog, forog, méreteződik
      const vein: Vein = { mesh: veinMesh, material, progress: 0 };
      this.items.push({ mesh, halfHeight: 0, vein });
    }
    for (let i = 0; i < WALL_SEGMENTS; i++) {
      // Saját geometria darabonként, mert a csúcsait a világbeli helyéhez igazítjuk
      const geo = new CylinderGeometry(1, 1, WALL_SEG_HEIGHT, 56, 24, true);
      geo.setAttribute('color', new Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3));
      geo.userData.base = geo.attributes.position.array.slice(); // az eredeti (egységsugarú) csúcsok
      const wall = new Mesh(geo, this.wallMaterial);
      this.group.add(wall);
      this.walls.push(wall);
    }
  }

  /**
   * Új játéknál a teljes készletet újra kiosztjuk a kamera körül.
   * rootTarget: ameddig a gyökereknek le kell érniük (a labda alatti szint magassága).
   */
  reset(cameraY: number, rootTarget: number) {
    this.rootFront = rootTarget;
    this.nextY = cameraY + ABOVE;
    for (const item of this.items) this.respawn(item);
    this.nextWallY = cameraY + ABOVE + WALL_SEG_HEIGHT;
    for (const wall of this.walls) this.placeWall(wall);
  }

  update(cameraY: number, rootTarget: number, dt: number) {
    // A gyökérfront kis késéssel kúszik a labda után (lefelé is, felfelé is)
    this.rootFront += (rootTarget - this.rootFront) * Math.min(1, dt * ROOT_FOLLOW);

    // Ha a sor alja nagyon lemaradt (pl. nagy ugrás), ugorjunk a kamera után.
    // A sor alja normál esetben kb. SPAN-nyira van a látótér teteje alatt.
    if (this.nextY > cameraY + ABOVE - SPAN * 0.5) this.nextY = cameraY + ABOVE - SPAN;
    for (const item of this.items) {
      const bottom = item.mesh.position.y - item.halfHeight;
      if (bottom > cameraY + ABOVE) this.respawn(item);
      else this.growVein(item);
    }

    const wallSpan = WALL_SEGMENTS * WALL_SEG_HEIGHT;
    if (this.nextWallY > cameraY + ABOVE - wallSpan * 0.5) this.nextWallY = cameraY + ABOVE - wallSpan + WALL_SEG_HEIGHT;
    for (const wall of this.walls) {
      if (wall.position.y - WALL_SEG_HEIGHT / 2 > cameraY + ABOVE) this.placeWall(wall);
    }
  }

  /** Egy kő új alakot, helyet és méretet kap, és a sor aljára kerül. */
  private respawn(item: Item) {
    const y = this.nextY;
    this.nextY -= (SPAN / POOL_SIZE) * (0.5 + Math.random()); // átlagosan egyenletes sűrűség

    const level = -y / LEVEL_SPACING;
    const density = clamp01((level - CAVE_START) / (CAVE_FULL - CAVE_START));
    item.mesh.visible = Math.random() < density;
    item.mesh.position.y = y;
    item.halfHeight = 0;
    if (!item.mesh.visible) return;

    // Fajta: a fal mellett több a hosszú torony (mintha a fal része lenne)
    const nearWall = Math.random() < 0.35;
    const r = Math.random();
    const columnChance = nearWall ? 0.4 : 0.15;
    const kind: Kind = r < columnChance ? 'column' : r < columnChance + (1 - columnChance) / 2 ? 'stalactite' : 'stalagmite';
    const shape = pick(this.bank[kind]);
    item.mesh.geometry = shape.geometry;

    // Méret: mélyebben egyre nagyobbak (logaritmikusan, hogy ne nőjenek a végtelenségig)
    const grow = 1 + 0.25 * Math.log10(Math.max(1, level / CAVE_START));
    const s = grow * (0.7 + Math.random() * 0.6);
    const sx = s * (0.8 + Math.random() * 0.4);
    const sz = s * (0.8 + Math.random() * 0.4);
    item.mesh.scale.set(sx, s, sz);
    item.halfHeight = shape.halfHeight * s;

    // Hely: a kő legtávolabbi pontja (reach) se érjen bele a toronyba,
    // és a kamera felőli szabad sávba se lógjon be. Közel lehet, de nem érhet hozzá.
    const reach = shape.reach * Math.max(sx, sz);
    const minDist = TOWER_RADIUS + TOWER_CLEARANCE + reach;
    const maxDist = Math.max(minDist, wallRadius(y) - 1); // kb. a harmaduk a fal tövébe kerül
    const dist = nearWall ? Math.max(minDist, maxDist - Math.random() * 2.5) : minDist + Math.random() * (maxDist - minDist);
    // a szabad sáv szélétől is legalább `reach` távolságra legyen a közepe
    const minAngle = Math.min(Math.PI, FRONT_FREE + Math.asin(Math.min(1, reach / dist)));
    const side = Math.random() < 0.5 ? -1 : 1;
    const angle = side * (minAngle + Math.random() * (Math.PI - minAngle)); // a +z (kamera) iránytól mérve
    item.mesh.position.set(dist * Math.sin(angle), y, dist * Math.cos(angle));
    item.mesh.rotation.y = Math.random() * Math.PI * 2;

    // Ér: véletlen minta, a mélységhez illő szín, nulláról induló kinövés
    const vein = item.vein;
    vein.mesh.visible = Math.random() < VEIN_CHANCE;
    vein.mesh.geometry = shape.geometry;
    vein.material.alphaMap = pick(this.veinTextures);
    const color = veinColor(level);
    vein.material.color.copy(color);
    vein.material.emissive.copy(color);
    vein.progress = -1; // a következő frissítés úgyis beállítja (−1: biztosan frissüljön)
    vein.material.alphaTest = thresholdFor(0);
  }

  /**
   * Az ér addig nő le a kövön, ameddig a gyökérfront ér: a front fölötti kövek teljesen benőttek,
   * a front magasságában lévők részben, az alattuk lévők még tiszták.
   * A minta a kő tetejétől (gyökér) indul, ezért a kinövés mértéke = a kő front fölötti hányada.
   */
  private growVein(item: Item) {
    const vein = item.vein;
    if (!item.mesh.visible || !vein.mesh.visible) return;
    const top = item.mesh.position.y + item.halfHeight;
    const progress = clamp01((top - this.rootFront) / (2 * item.halfHeight));
    if (Math.abs(progress - vein.progress) < 0.002) return; // nincs érdemi változás
    vein.progress = progress;
    vein.material.alphaTest = thresholdFor(progress);
  }

  /**
   * Egy fal-darab a sor aljára kerül, és a csúcsait a világbeli magasságukhoz igazítjuk.
   * A göcsörtök csak a szögtől és a világbeli magasságtól függnek, így a darabok illesztésénél
   * nincs ugrás, és a fal a mélységgel fokozatosan szűkül.
   */
  private placeWall(wall: Mesh) {
    const centerY = this.nextWallY - WALL_SEG_HEIGHT / 2;
    this.nextWallY -= WALL_SEG_HEIGHT;
    wall.position.y = centerY;

    const geo = wall.geometry;
    const base = geo.userData.base as Float32Array;
    const pos = geo.attributes.position;
    const col = geo.attributes.color;
    for (let i = 0; i < pos.count; i++) {
      const bx = base[i * 3];
      const by = base[i * 3 + 1];
      const bz = base[i * 3 + 2];
      const a = Math.atan2(bx, bz);
      const y = centerY + by;
      const bump = rockNoise(a, y * 0.35);
      const r = wallRadius(y) * (1 + 0.16 * bump);
      pos.setXYZ(i, bx * r, by, bz * r);
      // a fal mélyedései (kifelé = távolabb) sötétebbek
      const shade = clamp(0.75 - 0.45 * bump, 0.35, 1.1);
      col.setXYZ(i, shade, shade * 0.95, shade * 0.92);
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    geo.computeBoundingSphere();
  }
}

/**
 * Egy kő alakja "esztergálással" (LatheGeometry): egy profilgörbét (sugár a magasság függvényében)
 * körbeforgatunk. Utána:
 *  - a csúcsokat egy többrétegű hullámos "zaj" kitolja/behúzza (göcsörtök),
 *  - a tengelyét meggörbítjük (az igazi cseppkő sem nyílegyenes),
 *  - a csúcsszínekkel árnyékolunk (mélyedés sötét, dudor és nedves hegy világos).
 * A profil első pontja van felül, így a textúra-koordináta (v) fentről lefelé fut – ez kell majd
 * a lefelé futó L-System mintához.
 */
function buildShape(kind: Kind): Shape {
  const ROWS = 26;
  const height = kind === 'column' ? 18 + Math.random() * 10 : 4 + Math.random() * 6;
  const base = kind === 'column' ? 1 + Math.random() * 0.6 : 0.8 + Math.random() * 0.7;

  // Profil: t = 0 felül, t = 1 alul
  const tOf = (y: number) => 0.5 - y / height; // magasság → t
  const radiusAt = (t: number) => {
    let r: number;
    if (kind === 'stalactite') r = base * (1 - t) ** 1.5; // felül vastag, lefelé hegyes
    else if (kind === 'stalagmite') r = base * t ** 1.5; // alul vastag, felfelé hegyes
    else r = base * (0.5 + 0.5 * (2 * t - 1) ** 4); // torony: a két vége szélesebb, középen karcsúbb
    return r;
  };
  const profile: Vector2[] = [];
  for (let i = 0; i <= ROWS; i++) {
    const t = i / ROWS;
    // a végeken sűrűbb "gyűrűk" (gyorsan változó vastagság), és egy kis gyűrűs rétegzettség
    const ring = 1 + 0.1 * Math.sin(t * 23 + base * 9) + 0.06 * Math.sin(t * 51);
    profile.push(new Vector2(Math.max(0.002, radiusAt(t) * ring), height / 2 - t * height));
  }
  // Zárt végek: a vastag végekre kis kupola kerül, ami a tengelyben (sugár = 0) záródik.
  // Enélkül a kő vége nyitott "cső" lenne, és felülről belelátnánk (üregesnek tűnne).
  const top = profile[0].x;
  const bottom = profile[profile.length - 1].x;
  profile.unshift(new Vector2(0, height / 2 + 0.3 * top), new Vector2(top * 0.75, height / 2 + 0.18 * top));
  profile.push(new Vector2(bottom * 0.75, -height / 2 - 0.18 * bottom), new Vector2(0, -height / 2 - 0.3 * bottom));

  // A LatheGeometry alulról felfelé várja a pontokat; megfordítjuk, és a v-t később tükrözzük
  profile.reverse();

  const geometry = new LatheGeometry(profile, 14 + Math.floor(Math.random() * 5));
  const pos = geometry.attributes.position;
  const colors = new Float32Array(pos.count * 3);

  // Görbület: a tengely egy lágy ív mentén kitér oldalra (a vége felé jobban)
  const bendAmount = kind === 'column' ? 0.15 : 0.35; // a hosszú tornyok kevésbé hajlanak
  const bendX = (Math.random() - 0.5) * bendAmount * height;
  const bendZ = (Math.random() - 0.5) * bendAmount * height;
  const twist = (Math.random() - 0.5) * 1.2; // csavarodás a hossza mentén
  const seed = Math.random() * 100;

  let reach = 0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = clamp01(tOf(y)); // a kupolák kicsit túlnyúlnak a 0..1 tartományon
    const a = Math.atan2(x, z) + twist * t;

    // Göcsörtök: a zaj csak a szögtől és a magasságtól függ (a szögben periodikus),
    // így a varratnál (0° = 360°) nem nyílik rés
    const bump = rockNoise(a, y * 1.1 + seed);
    const k = 1 + 0.3 * bump;
    // hegyes végnél (cseppkőnél) a görbület erősebb
    const tip = kind === 'stalactite' ? t : kind === 'stalagmite' ? 1 - t : Math.abs(2 * t - 1);
    const bend = tip * tip;
    const nx = x * k + bendX * bend;
    const nz = z * k + bendZ * bend;
    pos.setXYZ(i, nx, y, nz);
    reach = Math.max(reach, Math.hypot(nx, nz));

    // Árnyékolás: mélyedés (bump < 0) sötét, dudor világos; a hegy nedves → világosabb
    const wet = kind === 'column' ? 0 : Math.max(0, tip - 0.6) * 0.9;
    const shade = clamp(0.72 + 0.55 * bump + wet, 0.3, 1.3);
    colors[i * 3] = shade;
    colors[i * 3 + 1] = shade * 0.96;
    colors[i * 3 + 2] = shade * 0.92;
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));

  // Textúra-koordináta: v = 0 felül, 1 alul (a megfordított profil miatt tükrözzük)
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));

  geometry.computeVertexNormals();
  return { geometry, halfHeight: height / 2 + 0.3 * Math.max(top, bottom), reach };
}

/**
 * "Kőzaj": több különböző frekvenciájú hullám összege, kb. -1..1 között.
 * A szögben egész frekvenciák vannak, ezért körbeérve folytonos (nincs varrat).
 */
function rockNoise(a: number, y: number): number {
  return (
    0.45 * Math.sin(3 * a + y * 0.9) +
    0.3 * Math.sin(5 * a - y * 1.7 + 1.3) +
    0.18 * Math.sin(9 * a + y * 3.1 + 2.1) +
    0.12 * Math.sin(2 * a + y * 0.4 + 4.2)
  );
}

function pick<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}

function clamp(x: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, x));
}

function clamp01(x: number): number {
  return clamp(x, 0, 1);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}
