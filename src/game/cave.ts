// Barlang háttér: cseppkövek, felfelé növő kövek és hosszú kőtornyok a torony körül.
// Tisztán megjelenítés, a játék szabályaihoz nem szól bele.
//
// Működés:
//  - Induláskor legyártunk egy "alakbankot" (néhány előre elkészített geometria fajtánként),
//    és egy fix méretű tárgykészletet (pool). Játék közben semmit nem hozunk létre és nem törlünk.
//  - Ami a kamera fölé kerül, azt "újrahasznosítjuk": új alakot, helyet, méretet kap,
//    és lekerül a sor aljára. Így végtelennek tűnik a barlang.
//  - A kövek NEM forognak a toronnyal (a barlang áll, csak a torony forog).
//    A mélységérzetet a perspektíva adja: a távoli kövek lassabban úsznak felfelé.

import { BufferGeometry, Group, LatheGeometry, Mesh, MeshStandardMaterial, Vector2 } from 'three';
import { LEVEL_SPACING } from './config';

// ---------- Hangolható értékek ----------
export const CAVE_START = 100; // ettől a szinttől jelennek meg a kövek
const CAVE_FULL = 160; // itt éri el a teljes sűrűséget
const POOL_SIZE = 30; // ennyi tárgy létezik egyszerre
const ABOVE = 16; // a kamera fölött ennyi egységgel már nem látszik → újrahasznosítható
const SPAN = 60; // ekkora függőleges sávban vannak a tárgyak
const MIN_RADIUS = 6; // a torony tengelyétől mért távolság
const MAX_RADIUS = 16;
// A kamera felőli oldalon (±75°) nincs kő, hogy ne takarja el a játékot
const FRONT_FREE = (75 * Math.PI) / 180;

type Kind = 'stalactite' | 'stalagmite' | 'column';

interface Shape {
  geometry: BufferGeometry;
  halfHeight: number; // a geometria középpontja körül ±halfHeight magas
}

interface Item {
  mesh: Mesh;
  halfHeight: number; // a jelenlegi méretezéssel
}

export class CaveLayer {
  readonly group = new Group();
  private items: Item[] = [];
  private bank: Record<Kind, Shape[]>;
  private nextY = 0; // ide kerül a következő újrahasznosított tárgy (a sor alja)
  private material = new MeshStandardMaterial({
    color: '#3b332d',
    roughness: 0.95,
    flatShading: true, // lapos, szögletes "low-poly" kő
  });

  constructor() {
    this.bank = {
      stalactite: Array.from({ length: 6 }, () => buildShape('stalactite')),
      stalagmite: Array.from({ length: 6 }, () => buildShape('stalagmite')),
      column: Array.from({ length: 4 }, () => buildShape('column')),
    };
    for (let i = 0; i < POOL_SIZE; i++) {
      const mesh = new Mesh(this.bank.stalactite[0].geometry, this.material);
      this.group.add(mesh);
      this.items.push({ mesh, halfHeight: 0 });
    }
  }

  /** Új játéknál (vagy ugrásnál) a teljes készletet újra kiosztjuk a kamera körül. */
  reset(cameraY: number) {
    this.nextY = cameraY + ABOVE;
    for (const item of this.items) this.respawn(item);
  }

  update(cameraY: number) {
    // Ha a sor alja nagyon lemaradt (pl. nagy ugrás), ugorjunk a kamera után.
    // A sor alja normál esetben kb. SPAN-nyira van a látótér teteje alatt.
    if (this.nextY > cameraY + ABOVE - SPAN * 0.5) this.nextY = cameraY + ABOVE - SPAN;

    for (const item of this.items) {
      const bottom = item.mesh.position.y - item.halfHeight;
      if (bottom > cameraY + ABOVE) this.respawn(item);
    }
  }

  /** Egy tárgy új alakot, helyet és méretet kap, és a sor aljára kerül. */
  private respawn(item: Item) {
    const y = this.nextY;
    this.nextY -= (SPAN / POOL_SIZE) * (0.5 + Math.random()); // átlagosan egyenletes sűrűség

    const level = -y / LEVEL_SPACING;
    const density = clamp01((level - CAVE_START) / (CAVE_FULL - CAVE_START));
    item.mesh.visible = Math.random() < density;
    if (!item.mesh.visible) {
      item.halfHeight = 0;
      item.mesh.position.y = y;
      return;
    }

    // Fajta: többségében cseppkő, néha hosszú torony
    const r = Math.random();
    const kind: Kind = r < 0.45 ? 'stalactite' : r < 0.8 ? 'stalagmite' : 'column';
    const shape = pick(this.bank[kind]);
    item.mesh.geometry = shape.geometry;

    // Mélyebben egyre nagyobbak (logaritmikusan, hogy ne nőjenek a végtelenségig)
    const grow = 1 + 0.25 * Math.log10(Math.max(1, level / CAVE_START));
    const s = grow * (0.7 + Math.random() * 0.6);
    const sx = s * (0.8 + Math.random() * 0.4); // kicsit lapított, nem tökéletesen kerek
    const sz = s * (0.8 + Math.random() * 0.4);
    item.mesh.scale.set(sx, s, sz);
    item.halfHeight = shape.halfHeight * s;

    // Hely: a torony körül, de a kamera felőli oldalt szabadon hagyva
    const side = Math.random() < 0.5 ? -1 : 1;
    const angle = side * (FRONT_FREE + Math.random() * (Math.PI - FRONT_FREE)); // a +z (kamera) iránytól mérve
    const dist = MIN_RADIUS + Math.random() * (MAX_RADIUS - MIN_RADIUS);
    item.mesh.position.set(dist * Math.sin(angle), y, dist * Math.cos(angle));
    item.mesh.rotation.y = Math.random() * Math.PI * 2;
  }
}

/**
 * Egy kő alakja "esztergálással" (LatheGeometry): egy profilgörbét (sugár a magasság függvényében)
 * körbeforgatunk. Utána a csúcsokat kicsit kitolja-behúzza egy hullámos "zaj", hogy göcsörtös legyen.
 * A profil első pontja van felül, így a textúra-koordináta (v) fentről lefelé fut – ez kell majd
 * a lefelé futó L-System mintához.
 */
function buildShape(kind: Kind): Shape {
  const ROWS = 14;
  const height = kind === 'column' ? 18 + Math.random() * 10 : 4 + Math.random() * 5;
  const base = kind === 'column' ? 0.9 + Math.random() * 0.5 : 0.8 + Math.random() * 0.6;

  // Profil: t = 0 felül, t = 1 alul
  const profile: Vector2[] = [];
  for (let i = 0; i <= ROWS; i++) {
    const t = i / ROWS;
    let radius: number;
    if (kind === 'stalactite') radius = base * (1 - t) ** 1.6; // felül vastag, lefelé hegyes
    else if (kind === 'stalagmite') radius = base * t ** 1.6; // alul vastag, felfelé hegyes
    else radius = base * (0.55 + 0.45 * (2 * t - 1) ** 4); // torony: a két vége szélesebb, középen karcsúbb
    radius *= 1 + 0.12 * Math.sin(t * 17 + base * 9); // göcsörtök a hossza mentén
    profile.push(new Vector2(Math.max(0.001, radius), height / 2 - t * height));
  }
  // A LatheGeometry alulról felfelé várja a pontokat; megfordítjuk, és a v-t később tükrözzük
  profile.reverse();

  const geometry = new LatheGeometry(profile, 9 + Math.floor(Math.random() * 4));

  // Zaj: minden csúcsot a tengelytől kicsit kifelé/befelé tolunk. A zaj csak a szögtől és a
  // magasságtól függ (periodikus a szögben), így a varratnál (0° = 360°) nem nyílik rés.
  const pos = geometry.attributes.position;
  const p1 = Math.random() * 10;
  const p2 = Math.random() * 10;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const a = Math.atan2(x, z);
    const k = 1 + 0.18 * Math.sin(3 * a + y * 1.3 + p1) + 0.1 * Math.sin(5 * a - y * 2.1 + p2);
    pos.setXYZ(i, x * k, y, z * k);
  }

  // Textúra-koordináta: v = 0 felül, 1 alul (a megfordított profil miatt tükrözzük)
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));

  geometry.computeVertexNormals();
  return { geometry, halfHeight: height / 2 };
}

function pick<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}
