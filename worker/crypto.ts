// Kriptográfiai segédfüggvények a fiókrendszerhez. Csak a WebCrypto API-t használja, ezért a Workerben
// és Node-ban (a tesztekben) is fut. A jelszó-hashelés külön modulban van (password.ts), mert az WASM.
//
// Kulcsok: minden titok egy véletlen szöveg (`wrangler secret put ...`). Belőlük HKDF-fel vezetjük le a
// tényleges kulcsokat, mindegyiket más "info" címkével. Így egy kulcs csak egy célra használható
// (domain separation): az e-mail-titkosító kulcs nem keverhető össze a vak index kulcsával.

const enc = new TextEncoder();
const dec = new TextDecoder();

// --- kulcsok ---------------------------------------------------------------------------------

const keyCache = new Map<string, Promise<CryptoKey>>();

function deriveKey(secret: string, info: string, usage: 'hmac' | 'aes'): Promise<CryptoKey> {
  const cacheKey = `${usage}|${info}|${secret}`;
  let key = keyCache.get(cacheKey);
  if (!key) {
    key = (async () => {
      if (!secret || secret.length < 16) throw new Error(`Hiányzó vagy túl rövid titok (${info})`);
      const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, ['deriveKey']);
      const params = { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) };
      return usage === 'hmac'
        ? crypto.subtle.deriveKey(params, base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign'])
        : crypto.subtle.deriveKey(params, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    })();
    keyCache.set(cacheKey, key);
  }
  return key;
}

export async function hmac(secret: string, info: string, data: string | Uint8Array): Promise<Uint8Array> {
  const key = await deriveKey(secret, info, 'hmac');
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, typeof data === 'string' ? enc.encode(data) : data));
}

export async function sha256(data: string | Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data));
}

/** Állandó idejű összehasonlítás: nem lép ki az első eltérő bájtnál, így az időzítés nem árul el semmit. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// --- e-mail cím: titkosítás és vak index ------------------------------------------------------

/**
 * Az e-mail címet AES-256-GCM-mel titkosítjuk: véletlen 12 bájtos IV | titkosított szöveg + 16 bájt címke.
 * A GCM hitelesít is: ha valaki egy bitet átír az adatbázisban, a visszafejtés hibát dob.
 */
export async function encryptEmail(secret: string, email: string): Promise<Uint8Array> {
  const key = await deriveKey(secret, 'fth/email-enc/v1', 'aes');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(email)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}

export async function decryptEmail(secret: string, blob: Uint8Array): Promise<string> {
  const key = await deriveKey(secret, 'fth/email-enc/v1', 'aes');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(0, 12) }, key, blob.slice(12));
  return dec.decode(pt);
}

/**
 * Vak index: HMAC(kulcs, normalizált cím). Ugyanahhoz a címhez mindig ugyanaz, ezért ezzel keresünk
 * (UNIQUE oszlop), de a kulcs nélkül nem lehet visszafejteni, és szótárazni sem.
 * (A titkosított mezőben nem lehetne keresni, mert a véletlen IV miatt minden titkosítás más.)
 */
export function emailIndex(secret: string, normalizedEmail: string): Promise<Uint8Array> {
  return hmac(secret, 'fth/email-index/v1', normalizedEmail);
}

// --- véletlen tokenek és kódok ----------------------------------------------------------------

/** 256 bites véletlen token base64url-ben (munkamenet, regisztrációs jegy). */
export function randomToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * 6 jegyű kód torzítás nélkül. Egy 32 bites véletlen szám % 1 000 000 kicsit gyakrabban adna kis
 * számokat, ezért a "maradék" tartományba eső számokat eldobjuk (rejection sampling).
 */
export function randomCode(): string {
  const limit = Math.floor(2 ** 32 / 1_000_000) * 1_000_000;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf);
  while (buf[0] >= limit);
  return String(buf[0] % 1_000_000).padStart(6, '0');
}

/** A kódot is csak hashelve tároljuk (kulccsal, mert 10^6 lehetőség nyers SHA-256-tal percek alatt visszafejthető). */
export function codeHash(pepper: string, purpose: string, code: string): Promise<Uint8Array> {
  return hmac(pepper, 'fth/code/v1', `${purpose}:${code}`);
}

// --- bemenetek ellenőrzése --------------------------------------------------------------------

/** Kisbetű + NFC + szóközök levágása. A helyi részt sem különböztetjük meg kis- és nagybetű szerint. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().normalize('NFC').toLowerCase();
  if (email.length < 3 || email.length > 254) return null;
  // Szándékosan egyszerű: a valódi ellenőrzés az, hogy megérkezik-e a kód
  if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email)) return null;
  return email;
}

/** NIST SP 800-63B: 10–128 karakter, nincs kötelező karaktertípus. NFC, hogy az "á" mindig ugyanaz legyen. */
export function normalizePassword(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const pw = raw.normalize('NFC');
  const len = [...pw].length; // kódpontok, nem UTF-16 egységek
  if (len < 10 || len > 128) return null;
  return pw;
}

const RESERVED = new Set(['admin', 'administrator', 'moderator', 'mod', 'root', 'system', 'support', 'horvathpeter', 'peter', 'null', 'undefined']);

/**
 * Becenév: 3–16 karakter, angol betűk, magyar ékezetes betűk, számjegyek, _ és -.
 * Szándékosan zárt lista, nem "bármilyen betű": így nem lehet cirill "а"-val egy létező nevet utánozni.
 */
export function normalizeNickname(raw: unknown): { display: string; key: string } | null {
  if (typeof raw !== 'string') return null;
  const display = raw.trim().normalize('NFC');
  if (!/^[A-Za-z0-9_\-áéíóöőúüűÁÉÍÓÖŐÚÜŰ]{3,16}$/.test(display)) return null;
  const key = display.toLowerCase();
  if (RESERVED.has(key)) return null;
  return { display, key };
}

// --- base64url --------------------------------------------------------------------------------

export function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
}
