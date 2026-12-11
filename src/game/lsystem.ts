// L-rendszer (Lindenmayer-rendszer) növény generálása.
//
// 1. Egy kezdő szövegből (axióma) a szabályok ismételt alkalmazásával
//    egyre hosszabb szöveg lesz (pl. X → F+[[X]-X]-F[-FX]+X).
// 2. Ezt a szöveget egy "teknős" olvassa végig, és vonalakat húz:
//      F  előre lép és vonalat húz
//      +  balra fordul      -  jobbra fordul
//      [  elmenti a helyzetét (itt ágazik el)
//      ]  visszaugrik az elmentett helyzetbe
//      X  nem rajzol semmit, csak a szabályokhoz kell
// 3. Minden vonalszakasz kap egy "születési időt": a gyökértől az ágak
//    mentén mért távolságot. Ettől nő a növény úgy, mint egy igazi:
//    előbb a törzs, aztán az összes ág egyszerre.

export interface LSystem {
  axiom: string;
  rules: Record<string, string>;
  angle: number; // fokban
  iterations: number;
}

/** "Fern 1" / Fractal plant (Prusinkiewicz & Lindenmayer) */
export const FERN_1: LSystem = {
  axiom: 'X',
  rules: { X: 'F+[[X]-X]-F[-FX]+X', F: 'FF' },
  angle: 25,
  iterations: 6,
};

/** Bokor: sűrű, kerekded ágazás (Prusinkiewicz & Lindenmayer, "Fig. 1.24 b") */
export const BUSH: LSystem = {
  axiom: 'F',
  rules: { F: 'FF-[-F+F+F]+[+F-F-F]' },
  angle: 22.5,
  iterations: 4,
};

/** Gyökérszerű: hosszú szálak, kétfelé ágazó elágazások ("Fig. 1.24 d") */
export const ROOTS: LSystem = {
  axiom: 'X',
  rules: { X: 'F[+X]F[-X]+X', F: 'FF' },
  angle: 20,
  iterations: 6,
};

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  depth: number; // hány elágazás mélyen van (vastagsághoz)
  birth: number; // 0..1, mikor "születik" (0 = gyökér, 1 = a legtávolabbi hajtás)
}

export interface Plant {
  segments: Segment[]; // születési idő szerint növekvő sorrendben
  maxDepth: number;
  // befoglaló téglalap (a gyökér a (0, 0) pontban van, a növény lefelé, +y felé nő)
  minX: number;
  maxX: number;
  maxY: number;
}

/** A szabályok alkalmazása n-szer. */
function expand(sys: LSystem): string {
  let s = sys.axiom;
  for (let i = 0; i < sys.iterations; i++) {
    let next = '';
    for (const ch of s) next += sys.rules[ch] ?? ch;
    s = next;
  }
  return s;
}

/** A teknős bejárja a szöveget, és vonalszakaszokat készít. */
export function buildPlant(sys: LSystem): Plant {
  const program = expand(sys);
  const turn = (sys.angle * Math.PI) / 180;

  // Kezdetben lefelé néz (a képernyőn a +y lefelé mutat) → fejjel lefelé fa
  let x = 0, y = 0, dir = Math.PI / 2, depth = 0, dist = 0;
  const stack: Array<[number, number, number, number, number]> = [];
  const raw: Segment[] = [];

  for (const ch of program) {
    switch (ch) {
      case 'F': {
        const nx = x + Math.cos(dir);
        const ny = y + Math.sin(dir);
        dist += 1;
        raw.push({ x1: x, y1: y, x2: nx, y2: ny, depth, birth: dist });
        x = nx;
        y = ny;
        break;
      }
      case '+': dir += turn; break;
      case '-': dir -= turn; break;
      case '[': stack.push([x, y, dir, depth, dist]); depth++; break;
      case ']': [x, y, dir, depth, dist] = stack.pop()!; break;
    }
  }

  // A Fern 1 ferdén nő. Elforgatjuk úgy, hogy a növény "súlypontja"
  // pontosan a gyökér alá essen, így függőlegesen lóg le.
  let cx = 0, cy = 0;
  for (const s of raw) { cx += s.x2; cy += s.y2; }
  const lean = Math.atan2(cy, cx) - Math.PI / 2;
  const cos = Math.cos(-lean), sin = Math.sin(-lean);
  const rot = (px: number, py: number) => [px * cos - py * sin, px * sin + py * cos];

  let minX = 0, maxX = 0, maxY = 0, maxDist = 1, maxDepth = 0;
  for (const s of raw) {
    [s.x1, s.y1] = rot(s.x1, s.y1);
    [s.x2, s.y2] = rot(s.x2, s.y2);
    minX = Math.min(minX, s.x1, s.x2);
    maxX = Math.max(maxX, s.x1, s.x2);
    maxY = Math.max(maxY, s.y1, s.y2);
    maxDist = Math.max(maxDist, s.birth);
    maxDepth = Math.max(maxDepth, s.depth);
  }

  for (const s of raw) s.birth /= maxDist; // 0..1 közé
  raw.sort((a, b) => a.birth - b.birth);

  return { segments: raw, maxDepth, minX, maxX, maxY };
}
