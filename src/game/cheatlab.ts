// Csalólabor: kész "csalások", amelyekkel kipróbálható, mit fog meg az ellenőrzés (verify.ts).
// Csak a fejlesztői próbaoldal (/teszt/fizika/csalas) és a tesztek használják, élesbe nem kerül.

import { LEVEL_SPACING } from './config';
import type { Game } from './game';
import { encodeRecording, type Recording } from './replay';
import { botRun } from './selftest';

export interface Cheat {
  id: string;
  name: string;
  /** Mit csinál a csaló, és mire számítunk */
  description: string;
  /** A teszt-bot játékából elkészíti a (hamisított) felvétel bájtjait */
  make(seed: number): Uint8Array;
}

const BOT_SECONDS = 3600; // a bot addig játszik, amíg meg nem hal (legfeljebb 1 óra játékidőig)

const clone = (rec: Recording): Recording => structuredClone(rec);
const lastState = (rec: Recording) => rec.end!;

/**
 * A bot játéka PONTOSAN ezzel a seeddel (a szerverre beküldéskor ennek egyeznie kell a tokenével).
 * Csak halállal végződő futás érvényes; a bot elég ügyetlen ahhoz, hogy előbb-utóbb meghaljon.
 */
function honest(seed: number, beforeFrame?: (g: Game, t: number) => void): Recording {
  const rec = botRun(seed, BOT_SECONDS, beforeFrame);
  if (!rec.end || rec.end[8] !== 0) throw new Error(`A bot 1 óra alatt sem halt meg (seed ${seed}), próbálj másik seedet.`);
  return rec;
}

export const CHEATS: Cheat[] = [
  {
    id: 'none',
    name: 'Becsületes játék',
    description: 'A teszt-bot rendes játéka, hamisítás nélkül. El kell fogadni.',
    make: (seed) => encodeRecording(honest(seed)),
  },
  {
    id: 'score',
    name: 'Pontszám átírása a végén',
    description:
      'A végállapotban a szintet +100-ra írja (mintha 100 szinttel mélyebben halt volna meg). A labda magassága nem illik az új szinthez, ezt már a határellenőrzés észreveszi.',
    make: (seed) => {
      const rec = clone(honest(seed));
      lastState(rec)[7] += 100;
      return encodeRecording(rec);
    },
  },
  {
    id: 'score-smart',
    name: 'Okos pontszám-csalás',
    description:
      'Mint az előző, de a labda magasságát is hozzáigazítja az új szinthez. A határellenőrzés így is észreveszi, mert az utolsó 2 másodpercben a labda 100 szintnyit „zuhant volna”.',
    make: (seed) => {
      const rec = clone(honest(seed));
      lastState(rec)[7] += 100;
      lastState(rec)[4] -= 100 * LEVEL_SPACING;
      return encodeRecording(rec);
    },
  },
  {
    id: 'teleport',
    name: 'Teleport játék közben (DevTools töréspont)',
    description:
      'A játék közepén a csaló megállítja a kódot, 3 szinttel lejjebb teszi a labdát, és onnan becsületesen játszik tovább. Csak EGY szelet hamis, a határokon átcsúszik, ezért csak az újraszámolás veheti észre. A célzott ellenőrzés a legtöbb szintet hozó szeleteket mindig megnézi.',
    make: (seed) => {
      let done = false;
      const rec = honest(seed, (g, t) => {
        if (done || t < 6) return;
        done = true;
        // (a csaló a DevToolsban egy törésponton ugyanezt írná át)
        g.level += 3;
        g.score = g.level;
        g.ballY -= 3 * LEVEL_SPACING;
      });
      return encodeRecording(rec);
    },
  },
  {
    id: 'teleport-small',
    name: 'Apró teleport (1 szint)',
    description:
      'Mint az előző, de csak 1 szint. Ez a legnehezebben elkapható csalás: ha nem kerül a legtöbb szintet hozó szeletek közé, csak a véletlen szúrópróba találhatja el. Nézd meg a 200× ellenőrzésnél a lebukási arányt!',
    make: (seed) => {
      let done = false;
      const rec = honest(seed, (g, t) => {
        if (done || t < 6) return;
        done = true;
        g.level += 1;
        g.score = g.level;
        g.ballY -= LEVEL_SPACING;
      });
      return encodeRecording(rec);
    },
  },
  {
    id: 'teleport-many',
    name: 'Sok apró teleport (5 másodpercenként 1 szint)',
    description:
      'A "türelmes" csaló: sok kis csalás, mindegyik csak 1 szint. Egyenként alig vehetők észre, de mindegyik egy újabb esély a lebukásra: ha 25 hamis szeletből csak egyet eltalál a szúrópróba, vége. Minél többet csal, annál biztosabban lebukik.',
    make: (seed) => {
      let next = 6;
      const rec = honest(seed, (g, t) => {
        if (t < next) return;
        next += 5;
        g.level += 1;
        g.score = g.level;
        g.ballY -= LEVEL_SPACING;
      });
      return encodeRecording(rec);
    },
  },
  {
    id: 'god',
    name: 'Átírt JS: 4 s „God mode”',
    description:
      'A csaló átírja a játék kódját, és 4 másodpercig a labda mindenen átesik. A felvétel minden része „szabályosnak” látszik, de a szerver a saját, változatlan kódjával számol, és ott a labda nem esik át a szinteken.',
    make: (seed) => {
      const rec = honest(seed, (g, t) => {
        g.godMode = t >= 5 && t < 9;
      });
      return encodeRecording(rec);
    },
  },
  {
    id: 'input',
    name: 'Bemenet átírása',
    description:
      'Egy szelet közepén egy gombnyomás irányát megfordítja. Csak az a szelet hamis; ha a szúrópróba nem kerül rá, átmehet. A 200× ellenőrzés megmutatja, milyen eséllyel bukik le.',
    make: (seed) => {
      const rec = clone(honest(seed));
      const k = Math.floor(rec.segments.length / 2);
      const ev = rec.segments[k].events;
      for (let i = 3; i < ev.length; i += 3) {
        if (ev[i + 1] !== 0) {
          ev[i + 1] = -ev[i + 1];
          break;
        }
      }
      return encodeRecording(rec);
    },
  },
  {
    id: 'alive',
    name: 'Félbehagyott futás',
    description: 'A felvétel végén a labda még él (a csaló élő állapotban küldené be). Csak halállal végződő futás érvényes.',
    make: (seed) => {
      const rec = clone(honest(seed));
      lastState(rec)[8] = 1;
      return encodeRecording(rec);
    },
  },
  {
    id: 'bitflip',
    name: 'Sérült bájtok',
    description: 'A felvétel egy véletlen bájtját átírja (mintha kézzel, hex-szerkesztővel babrálták volna).',
    make: (seed) => {
      const bytes = encodeRecording(honest(seed));
      const i = 6 + Math.floor(Math.random() * (bytes.length - 6));
      bytes[i] ^= 1 << Math.floor(Math.random() * 8);
      return bytes;
    },
  },
];
