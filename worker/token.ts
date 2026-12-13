// Aláírt seed-token: a szerver adja a játék indulásakor, a beküldésnél ellenőrzi.
//
//   token = base64url( adat | HMAC-SHA256(RUN_SECRET, adat) )
//   adat  = verzió (1 B) | seed (4 B) | kiadás ideje ms (8 B) | nonce (16 véletlen bájt)
//
// Állapotmentes: a kiadáskor nem írunk adatbázisba, csak aláírunk. Az aláírást csak az tudja
// elkészíteni, aki ismeri a titkos kulcsot, ezért a kliens nem választhat seedet és nem
// írhatja át a kiadás idejét. A nonce a beküldésnél egyedi kulcs lesz: így egy token csak egyszer használható.

const VERSION = 1;
const DATA_LEN = 1 + 4 + 8 + 16;
const MAC_LEN = 32;

export interface RunClaims {
  seed: number;
  issuedAt: number; // ms
  nonce: Uint8Array;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

export async function issueToken(secret: string, now: number): Promise<{ token: string; claims: RunClaims }> {
  const data = new Uint8Array(DATA_LEN);
  const view = new DataView(data.buffer);
  const seedBuf = crypto.getRandomValues(new Uint32Array(1));
  const nonce = crypto.getRandomValues(new Uint8Array(16));
  view.setUint8(0, VERSION);
  view.setUint32(1, seedBuf[0]);
  view.setFloat64(5, now);
  data.set(nonce, 13);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), data));
  const token = new Uint8Array(DATA_LEN + MAC_LEN);
  token.set(data);
  token.set(mac, DATA_LEN);
  return { token: toBase64Url(token), claims: { seed: seedBuf[0], issuedAt: now, nonce } };
}

/** Ellenőrzi az aláírást; hibás vagy hamisított tokennél null. (A lejáratot a hívó nézi meg.) */
export async function readToken(secret: string, token: string | null): Promise<RunClaims | null> {
  if (!token || token.length > 200) return null;
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(token);
  } catch {
    return null;
  }
  if (bytes.length !== DATA_LEN + MAC_LEN || bytes[0] !== VERSION) return null;
  const data = bytes.slice(0, DATA_LEN);
  const mac = bytes.slice(DATA_LEN);
  // A crypto.subtle.verify állandó idő alatt hasonlít (nem árulja el időzítéssel, hány bájt egyezett)
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), mac, data);
  if (!ok) return null;
  const view = new DataView(data.buffer);
  return { seed: view.getUint32(1), issuedAt: view.getFloat64(5), nonce: data.slice(13) };
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('hibás karakter');
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
}
