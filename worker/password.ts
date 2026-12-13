// Jelszó-hashelés: Argon2id (a 2015-ös Password Hashing Competition győztese, az OWASP első ajánlása).
//
// Miért nem SHA-256? Mert az gyors: egy videókártya másodpercenként milliárdot számol, így egy
// kiszivárgott hash-listán a gyenge jelszavak percek alatt meglennének. Az Argon2id szándékosan
// lassú ÉS memóriaigényes (itt 19 MiB/próba), ez a videókártyás párhuzamosítást is drágává teszi.
//
// Paraméterek: OWASP minimum (m = 19 MiB, t = 2, p = 1). Mérve: ~36 ms CPU hashenként.
// A paraméterek a tárolt szövegben vannak ($argon2id$v=19$m=19456,t=2,p=1$só$hash), így később
// emelhetők: belépéskor a régi paraméterű hasht újraszámoljuk (needsRehash).
//
// Pepper: a jelszót előbb HMAC-oljuk a PASSWORD_PEPPER titokkal, és ez megy az Argon2-be. A pepper
// nincs az adatbázisban, ezért egy ellopott adatbázis-mentéssel önmagában nem lehet jelszót törni.
//
// A WASM modult a wrangler a build során csatolja (a Workerben futás közben nem lehet WASM-ot fordítani).

import Argon2, { Argon2Type } from '@phi-ag/argon2';
import wasm from '@phi-ag/argon2/argon2.wasm';
import { hmac, toBase64Url } from './crypto';

const PARAMS = { memoryCost: 19_456, timeCost: 2, parallelism: 1, hashLength: 32, type: Argon2Type.Argon2id };
const PREFIX = `$argon2id$v=19$m=${PARAMS.memoryCost},t=${PARAMS.timeCost},p=${PARAMS.parallelism}$`;

let instance: Promise<Argon2> | undefined;
function argon2(): Promise<Argon2> {
  instance ??= WebAssembly.instantiate(wasm).then((i) => new Argon2(i));
  return instance;
}

async function peppered(pepper: string, password: string): Promise<string> {
  return toBase64Url(await hmac(pepper, 'fth/password-pepper/v1', password));
}

export async function hashPassword(pepper: string, password: string): Promise<string> {
  const a = await argon2();
  return a.hash(await peppered(pepper, password), PARAMS).encoded;
}

export async function verifyPassword(pepper: string, encoded: string, password: string): Promise<boolean> {
  const a = await argon2();
  return a.tryVerify(encoded, await peppered(pepper, password), Argon2Type.Argon2id).success;
}

export function needsRehash(encoded: string): boolean {
  return !encoded.startsWith(PREFIX);
}

/**
 * Nem létező fióknál is lefuttatunk egy ellenőrzést egy ál-hashen: így a belépés ugyanannyi ideig tart,
 * akár létezik a cím, akár nem, és a válaszidőből nem derül ki, kinek van fiókja.
 */
let dummy: Promise<string> | undefined;
export async function burnPasswordCheck(pepper: string, password: string): Promise<void> {
  dummy ??= hashPassword(pepper, crypto.randomUUID());
  await verifyPassword(pepper, await dummy, password);
}
