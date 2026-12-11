// "Születési térkép": egy L-System növény rajza, ahol minden vonal olyan világos,
// amilyen korán "születik" (gyökér = fehér, legkésőbbi hajtás = sötétszürke, háttér = fekete).
//
// Miért jó ez? A Three.js anyagok `alphaTest` beállítása csak azokat a pontokat rajzolja ki,
// amelyek egy küszöbnél világosabbak. Ha a küszöböt lassan csökkentjük, a minta a gyökértől
// az ágak mentén "kinő" – egyetlen szám animálásával, újrarajzolás nélkül.

import { CanvasTexture } from 'three';
import { buildPlant, BUSH, FERN_1, ROOTS, type LSystem } from './lsystem';

export const VEIN_WIDTH = 512;
export const VEIN_HEIGHT = 1024;

// A legkésőbbi hajtás is legalább ennyire világos, hogy elváljon a (fekete) háttértől
const MIN_VALUE = 0.06;

export interface VeinPattern {
  name: string;
  system: LSystem;
  mirror: boolean; // tükrözve, hogy ugyanabból a rendszerből is legyen változatosság
}

export const PATTERNS: VeinPattern[] = [
  { name: 'Páfrány', system: FERN_1, mirror: false },
  { name: 'Páfrány (tükrözve)', system: FERN_1, mirror: true },
  { name: 'Bokor', system: BUSH, mirror: false },
  { name: 'Gyökér', system: ROOTS, mirror: false },
];

/**
 * A minta megrajzolása egy (rejtett) vászonra.
 * A gyökér felül középen van, a növény lefelé nő – mint a cseppkövön lefelé futó ér.
 */
export function drawVeinCanvas(pattern: VeinPattern, canvas = document.createElement('canvas')): HTMLCanvasElement {
  const plant = buildPlant(pattern.system);
  canvas.width = VEIN_WIDTH;
  canvas.height = VEIN_HEIGHT;
  const ctx = canvas.getContext('2d')!;

  // Fekete háttér = "soha nem jelenik meg"
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, VEIN_WIDTH, VEIN_HEIGHT);

  // Méretezés: a növény befoglaló téglalapja kitölti a vásznat (margóval), arányosan
  let minY = 0;
  for (const s of plant.segments) minY = Math.min(minY, s.y1, s.y2);
  const pad = 16;
  const w = plant.maxX - plant.minX || 1;
  const h = plant.maxY - minY || 1;
  const scale = Math.min((VEIN_WIDTH - 2 * pad) / w, (VEIN_HEIGHT - 2 * pad) / h);
  const offX = VEIN_WIDTH / 2 - ((plant.minX + plant.maxX) / 2) * scale;
  const offY = pad - minY * scale;
  const sx = (x: number) => (pattern.mirror ? VEIN_WIDTH - (offX + x * scale) : offX + x * scale);
  const sy = (y: number) => offY + y * scale;

  // "lighten": átfedésnél a világosabb (korábban született) vonal marad meg,
  // így egy később rajzolt hajtás nem "fiatalítja meg" a törzset
  ctx.globalCompositeOperation = 'lighten';
  ctx.lineCap = 'round';

  for (const s of plant.segments) {
    const v = 1 - (1 - MIN_VALUE) * s.birth; // születési idő → világosság (1 … MIN_VALUE)
    const g = Math.round(v * 255);
    ctx.strokeStyle = `rgb(${g},${g},${g})`;
    // a törzs vastag, a mélyebb elágazások egyre vékonyabbak
    ctx.lineWidth = Math.max(1.2, 5 * (1 - s.depth / (plant.maxDepth + 1)) ** 1.5);
    ctx.beginPath();
    ctx.moveTo(sx(s.x1), sy(s.y1));
    ctx.lineTo(sx(s.x2), sy(s.y2));
    ctx.stroke();
  }
  return canvas;
}

/** A térkép textúraként, a Three.js anyagok `alphaMap`-jéhez. */
export function createVeinTexture(pattern: VeinPattern): CanvasTexture {
  const texture = new CanvasTexture(drawVeinCanvas(pattern));
  texture.anisotropy = 4; // ferdén nézve is éles maradjon
  return texture;
}

/**
 * Animáció: a "kinövés" állapotából (0 = semmi, 1 = a teljes minta) a küszöb.
 * Egy pont akkor látszik, ha a világossága ≥ küszöb (a Three.js `alphaTest` így működik).
 */
export function thresholdFor(progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  // p = 0 → 1.001 (még a gyökér sem látszik), p = 1 → MIN_VALUE (minden vonal látszik)
  return 1.001 - (1.001 - MIN_VALUE) * p;
}
