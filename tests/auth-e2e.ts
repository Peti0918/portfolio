// Végponttól végpontig tartó teszt a helyi Worker ellen (unstable_dev, :8788).
// A kódokat a Worker naplójából olvassa ([dev] sorok, csak API_DEV=1 esetén).
// Futtatás: npm run test:auth   (előtte egyszer: npm run db:migrate:local)
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { botRun } from '../src/game/selftest';
import { encodeRecording } from '../src/game/replay';

const BASE = process.env.API_BASE ?? 'http://127.0.0.1:8787';
const LOG = process.argv[2] ?? '.wrangler/e2e.log';
const PORTFOLIO = process.cwd();
let pass = 0, fail = 0;
function check(name: string, cond: boolean, extra: unknown = '') {
  if (cond) pass++; else fail++;
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}`, cond ? '' : extra);
}

// Minden kliens saját „IP-címről” jön (CF-Connecting-IP), így a tesztek nem osztoznak egy percenkénti
// korláton. Élesben ezt a fejlécet a Cloudflare írja felül, a kliens nem hamisíthatja.
let nextIp = 1;
class Client {
  cookie = '';
  constructor(public ip = `10.0.${Math.floor(nextIp / 250)}.${(nextIp++ % 250) + 1}`) {}
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { 'CF-Connecting-IP': this.ip, ...headers };
    if (body !== undefined && !(body instanceof Uint8Array)) h['Content-Type'] ??= 'application/json';
    if (this.cookie) h['Cookie'] = this.cookie;
    const res = await fetch(BASE + path, {
      method,
      headers: h,
      body: body === undefined ? undefined : body instanceof Uint8Array ? body : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const v = setCookie.split(';')[0];
      this.cookie = v.endsWith('=') ? '' : v;
    }
    const text = await res.text();
    let data: any = text;
    try { data = JSON.parse(text); } catch {}
    return { status: res.status, data, setCookie, headers: res.headers };
  }
  post(path: string, body: unknown = {}, headers?: Record<string, string>) { return this.req('POST', path, body, headers); }
  get(path: string) { return this.req('GET', path); }
}

function codesFor(email: string): string[] {
  const log = readFileSync(LOG, 'utf8');
  const re = new RegExp(`\\[dev\\] (\\S+) → ${email.replace(/[.+]/g, '\\$&')}: (\\d{6})`, 'g');
  return [...log.matchAll(re)].map((m) => m[2]);
}
const lastCode = async (email: string) => {
  await new Promise((r) => setTimeout(r, 300)); // a levél a válasz után megy ki (waitUntil)
  return codesFor(email).at(-1)!;
};
function sql(q: string): any[] {
  const out = execSync(`npx wrangler d1 execute fth --local --json --command "${q}"`, { cwd: PORTFOLIO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(out)[0].results;
}

const tag = Date.now().toString(36);
const alice = `alice.${tag}@example.com`;
const bob = `bob.${tag}@example.com`;
const carol = `carol.${tag}@example.com`;
const PW = 'helyes ló elem tűzőgép';
const TS = 'XXXX.DUMMY.TOKEN.XXXX'; // Turnstile teszt-token (a .dev.vars teszt titkos kulcsa elfogadja)

async function register(c: Client, email: string, nickname: string) {
  await c.post('/api/auth/register/start', { email, turnstile: TS });
  const code = await lastCode(email);
  const v = await c.post('/api/auth/register/verify', { email, code });
  return c.post('/api/auth/register/finish', { ticket: v.data.ticket, password: PW, nickname, age16: true, privacy: true });
}

// --- védelem a bemeneteknél -------------------------------------------------------------------
const a = new Client();
check('rossz e-mail → 400', (await a.post('/api/auth/register/start', { email: 'nem-email', turnstile: TS })).status === 400);
check('nem JSON → 415', (await a.post('/api/auth/register/start', 'email=x', { 'Content-Type': 'application/x-www-form-urlencoded' })).status === 415);
check('idegen Origin → 403', (await a.post('/api/auth/register/start', { email: alice, turnstile: TS }, { Origin: 'https://gonosz.example' })).status === 403);
check('hibás JSON → 400', (await a.post('/api/auth/register/start', '{nem json')).status === 400);

// --- regisztráció -------------------------------------------------------------------------------
check('Turnstile nélkül → captcha_required', (await a.post('/api/auth/register/start', { email: alice })).data.error === 'captcha_required');
const s1 = await a.post('/api/auth/register/start', { email: '  Alice.' + tag + '@Example.COM ', turnstile: TS });
check('register/start → 200 ok', s1.status === 200 && s1.data.ok === true, s1);
const code1 = await lastCode(alice);
check('kód érkezett (normalizált címre)', /^\d{6}$/.test(code1 ?? ''));
await a.post('/api/auth/register/start', { email: alice, turnstile: TS });
await new Promise((r) => setTimeout(r, 300));
check('percen belül nincs új kód', codesFor(alice).length === 1, codesFor(alice));

const wrong = code1 === '000000' ? '111111' : '000000';
const v0 = await a.post('/api/auth/register/verify', { email: alice, code: wrong });
check('rossz kód → invalid_code', v0.status === 400 && v0.data.error === 'invalid_code', v0);
const v1 = await a.post('/api/auth/register/verify', { email: alice, code: code1 });
check('jó kód → jegy', v1.status === 200 && typeof v1.data.ticket === 'string', v1);
const v2 = await a.post('/api/auth/register/verify', { email: alice, code: code1 });
check('ugyanaz a kód másodszor nem jó', v2.status === 400, v2);

const fin = (over: object) => a.post('/api/auth/register/finish', { ticket: v1.data.ticket, password: PW, nickname: `Alíz_${tag}`.slice(0, 16), age16: true, privacy: true, ...over });
check('pipák nélkül → consent_required', (await fin({ age16: false })).data.error === 'consent_required');
check('rövid jelszó → bad_password', (await fin({ password: 'rövid' })).data.error === 'bad_password');
check('cirill betűs becenév → bad_nickname', (await fin({ nickname: 'аdmin' })).data.error === 'bad_nickname');
check('foglalt név → bad_nickname', (await fin({ nickname: 'Admin' })).data.error === 'bad_nickname');
check('hamis jegy → bad_ticket', (await fin({ ticket: 'x'.repeat(43) })).data.error === 'bad_ticket');
check('kiszivárgott jelszó (HIBP) → pwned_password', (await fin({ password: 'password123456' })).data.error === 'pwned_password');
const f1 = await fin({});
check('finish → 200 + süti', f1.status === 200 && !!a.cookie, f1);
check('süti: __Host-, HttpOnly, Secure, SameSite=Lax, Path=/', /^__Host-session=[\w-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/.test(f1.setCookie ?? ''), f1.setCookie);
const aliceNick = f1.data.nickname;
check('a jegy nem használható újra', (await fin({ nickname: 'masik_' + tag.slice(0, 6) })).data.error === 'bad_ticket');

const m1 = await a.get('/api/me');
check('/api/me: cím visszafejtve', m1.status === 200 && m1.data.email === alice && m1.data.nickname === aliceNick, m1);
check('/api/me süti nélkül → 401', (await new Client().get('/api/me')).status === 401);
check('API válasz: CSP fejléc', (m1.headers.get('content-security-policy') ?? '').includes("frame-ancestors 'none'"));

// Az adatbázisban nincs olvasható cím, jelszó vagy token
const dbUser = sql(`SELECT hex(email_enc) AS e, hex(email_idx) AS i, pw_hash FROM users WHERE nickname = '${aliceNick}'`)[0];
check('DB: a cím titkosítva', !!dbUser && !Buffer.from(dbUser.e, 'hex').toString('latin1').includes('example'), dbUser);
check('DB: Argon2id hash a pepperezett jelszóból', dbUser.pw_hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$'), dbUser.pw_hash);

// --- enumeration ---------------------------------------------------------------------------------
const e1 = await new Client().post('/api/auth/register/start', { email: alice, turnstile: TS }); // már van fiók
await new Promise((r) => setTimeout(r, 61_000 - 0)); // várunk a percenkénti korlát miatt (új levél jöhessen)
const e2 = await new Client().post('/api/auth/register/start', { email: alice, turnstile: TS });
const e3 = await new Client().post('/api/auth/register/start', { email: carol, turnstile: TS });
check('létező és új címre ugyanaz a válasz', JSON.stringify(e2.data) === JSON.stringify(e3.data) && e2.status === e3.status, [e1, e2, e3]);
check('létező címre nem megy kód', codesFor(alice).length === 1);
const ve = await new Client().post('/api/auth/register/verify', { email: alice, code: '123456' });
check('létező címnél a verify is invalid_code', ve.data.error === 'invalid_code');

async function timeLogin(email: string) {
  const c = new Client();
  const t: number[] = [];
  for (let i = 0; i < 2; i++) { // 3 hiba után már Turnstile kellene
    const t0 = performance.now();
    await c.post('/api/auth/login', { email, password: 'rossz jelszó 12345' });
    t.push(performance.now() - t0);
  }
  return Math.min(...t);
}
const tExist = await timeLogin(alice);
await new Client().post('/api/auth/login', { email: alice, password: PW }); // a sikeres belépés nullázza a hibaszámlálót
const tNone = await timeLogin(`senki.${tag}@example.com`);
console.log(`     belépési idő (legjobb a 2-ből): létező ${tExist.toFixed(1)} ms, nem létező ${tNone.toFixed(1)} ms`);
check('belépési idő hasonló (±40%)', Math.abs(tExist - tNone) / Math.max(tExist, tNone) < 0.4);

// --- belépési zárolás (címenként) ----------------------------------------------------------------
const ghost = `szellem.${tag}@example.com`; // nem létező cím: ugyanúgy kell működnie
const g = new Client();
const gl = [];
for (let i = 0; i < 3; i++) gl.push(await g.post('/api/auth/login', { email: ghost, password: 'rossz jelszó 12345' }));
check('3. hiba után a válasz jelzi: Turnstile kell', gl[2].data.captchaRequired === true && gl[1].data.captchaRequired === false, gl.map((x) => x.data));
check('4. próba Turnstile nélkül → captcha_required', (await g.post('/api/auth/login', { email: ghost, password: 'rossz jelszó 12345' })).data.error === 'captcha_required');
check('4. próba Turnstile-lal → invalid_credentials', (await g.post('/api/auth/login', { email: ghost, password: 'rossz jelszó 12345', turnstile: TS })).data.error === 'invalid_credentials');
sql(`UPDATE login_failures SET failures = 11, last_failed_at = ${Date.now()} WHERE failures = 4`);
const locked = await g.post('/api/auth/login', { email: ghost, password: 'rossz jelszó 12345', turnstile: TS });
check('11 hiba után várni kell (429 + Retry-After)', locked.status === 429 && locked.data.error === 'login_locked' && Number(locked.headers.get('retry-after')) > 60, locked.data);

// --- belépés -----------------------------------------------------------------------------------
const b2 = new Client(); // Alice második eszköze
const l0 = await b2.post('/api/auth/login', { email: alice, password: 'rossz jelszó 12345' });
check('rossz jelszó → 401 invalid_credentials', l0.status === 401 && l0.data.error === 'invalid_credentials');
const l1 = await b2.post('/api/auth/login', { email: alice.toUpperCase(), password: PW });
check('belépés (nagybetűs címmel is) → süti', l1.status === 200 && !!b2.cookie, l1);

// --- futás beküldése bejelentkezve -----------------------------------------------------------
const st = await a.post('/api/run/start');
const rec = botRun(st.data.seed, 3600);
const sub = await a.req('POST', '/api/run/submit', encodeRecording(rec), { 'X-Run-Token': st.data.token, 'Content-Type': 'application/octet-stream' });
check('beküldés bejelentkezve → elfogadva (teljes ellenőrzés)', sub.status === 200 && sub.data.ok === true, sub);
console.log(`     teljes ellenőrzés: ${sub.data.segments} szelet, ${sub.data.score} pont, jelzések: ${sub.data.flags}`);
console.log(`     statisztika: ${JSON.stringify(sub.data.stats)}`);
check('heurisztika: a bot futása gyorsabb a valós időnél → megjelölve, de elfogadva', sub.data.ok === true && sub.data.flags.includes('faster_than_real_time'), sub.data.flags);

// --- ranglista (11. lépés) ----------------------------------------------------------------------
check('beküldés: új rekord + helyezés', sub.data.newBest === true && sub.data.best?.score === sub.data.score && sub.data.best.rank >= 1, sub.data.best);
const lb1 = await new Client().get('/api/leaderboard');
const lb2 = await new Client().get('/api/leaderboard');
const mine = lb2.data.entries?.find((e: any) => e.nickname === aliceNick);
check('ranglista: rajta van a becenév és a pont, jelölve a gyanús futás', !!mine && mine.score === sub.data.score && mine.flagged === true, mine);
check('ranglista: első lekérés MISS, a második a gyorsítótárból (HIT)', lb1.headers.get('x-cache') === 'MISS' && lb2.headers.get('x-cache') === 'HIT', [lb1.headers.get('x-cache'), lb2.headers.get('x-cache')]);
check('ranglista: a böngésző nem tárolja (no-cache)', lb2.headers.get('cache-control') === 'no-cache');
const me2 = await a.get('/api/me');
check('/api/me: legjobb eredmény és helyezés', me2.data.best?.score === sub.data.score && me2.data.best.rank === mine?.rank, me2.data.best);

// gyengébb futás: nem írja felül a rekordot
const st2 = await a.post('/api/run/start');
let weak = botRun(st2.data.seed, 3600);
const sub2 = await a.req('POST', '/api/run/submit', encodeRecording(weak), { 'X-Run-Token': st2.data.token, 'Content-Type': 'application/octet-stream' });
check('második futás: rekord csak akkor, ha jobb', sub2.data.ok && sub2.data.newBest === (sub2.data.score > sub.data.score) && sub2.data.best.score === Math.max(sub.data.score, sub2.data.score), sub2.data);
const replays = sql(`SELECT COUNT(*) AS n FROM runs WHERE user_id = (SELECT id FROM users WHERE nickname = '${aliceNick}') AND status = 'accepted' AND replay IS NOT NULL`)[0].n;
check('adattakarékosság: csak a legjobb futás felvétele marad meg', replays === 1, replays);

// elutasított futás + "Szerintem ez hiba"
const st3 = await a.post('/api/run/start');
const wrongSeed = botRun((st3.data.seed + 1) >>> 0, 3600);
const sub3 = await a.req('POST', '/api/run/submit', encodeRecording(wrongSeed), { 'X-Run-Token': st3.data.token, 'Content-Type': 'application/octet-stream' });
check('rossz seeddel → elutasítva, van runId', sub3.data.ok === false && Number.isInteger(sub3.data.runId), sub3.data);
check('"Szerintem ez hiba" → 200', (await a.post('/api/run/report', { runId: sub3.data.runId })).status === 200);
check('ugyanarra másodszor → 404', (await a.post('/api/run/report', { runId: sub3.data.runId })).status === 404);
check('elfogadott futásra nem lehet hibát jelezni', (await a.post('/api/run/report', { runId: sub.data.runId })).status === 404);
check('más futására nem lehet (bejelentkezés nélkül 401)', (await new Client().post('/api/run/report', { runId: sub3.data.runId })).status === 401);

// --- becenév --------------------------------------------------------------------------------
const bobC = new Client();
const rb = await register(bobC, bob, `Bob_${tag}`.slice(0, 16));
check('Bob regisztrál', rb.status === 200, rb);
const n0 = await bobC.post('/api/me/nickname', { nickname: aliceNick.toUpperCase() });
check('foglalt becenév (kis/nagybetű nem számít) → 409', n0.status === 409 && n0.data.error === 'nickname_taken', n0);
const n1 = await bobC.post('/api/me/nickname', { nickname: `Bobó_${tag}`.slice(0, 16) });
check('becenév módosítása → 200', n1.status === 200, n1);
const n2 = await bobC.post('/api/me/nickname', { nickname: `Bobi_${tag}`.slice(0, 16) });
check('naponta egyszer → 429', n2.status === 429 && n2.data.error === 'nickname_too_soon', n2);

// Bob is felkerül, aztán becenevet vált: a ranglista gyorsítótára törlődik, az új név látszik
const stB = await bobC.post('/api/run/start');
const subB = await bobC.req('POST', '/api/run/submit', encodeRecording(botRun(stB.data.seed, 3600)), { 'X-Run-Token': stB.data.token, 'Content-Type': 'application/octet-stream' });
check('Bob futása elfogadva', subB.data.ok === true, subB.data);
await new Client().get('/api/leaderboard'); // gyorsítótárba kerül
sql(`UPDATE users SET nickname_changed_at = 0 WHERE nickname = '${n1.data.nickname}'`); // a napi korlát kikerülése a teszthez
const n3 = await bobC.post('/api/me/nickname', { nickname: `Robi_${tag}`.slice(0, 16) });
const lb3 = await new Client().get('/api/leaderboard');
check('becenévváltás után a ranglista friss (MISS) és az új név látszik', lb3.headers.get('x-cache') === 'MISS' && lb3.data.entries.some((e: any) => e.nickname === n3.data.nickname), lb3.headers.get('x-cache'));
const ranks = lb3.data.entries.map((e: any) => e.score);
check('ranglista: pont szerint csökkenő sorrend', ranks.every((v: number, i: number) => i === 0 || ranks[i - 1] >= v));

// --- jelszómódosítás --------------------------------------------------------------------------
check('rossz régi jelszó → 403', (await a.post('/api/me/password', { oldPassword: 'nem ez a jelszó', newPassword: PW + '2' })).status === 403);
check('jelszócsere kiszivárgott jelszóra → pwned_password', (await a.post('/api/me/password', { oldPassword: PW, newPassword: 'qwertyuiop' })).data.error === 'pwned_password');
const pw1 = await a.post('/api/me/password', { oldPassword: PW, newPassword: PW + '2' });
check('jelszómódosítás → 200', pw1.status === 200, pw1);
check('ez a munkamenet megmarad', (await a.get('/api/me')).status === 200);
check('a másik eszköz kijelentkezett', (await b2.get('/api/me')).status === 401);
check('régi jelszóval nem lehet belépni', (await new Client().post('/api/auth/login', { email: alice, password: PW })).status === 401);

// --- elfelejtett jelszó ------------------------------------------------------------------------
const r0 = await new Client().post('/api/auth/reset/start', { email: `senki.${tag}@example.com`, turnstile: TS });
const r1 = await new Client().post('/api/auth/reset/start', { email: alice, turnstile: TS });
check('reset/start: ugyanaz a válasz', JSON.stringify(r0.data) === JSON.stringify(r1.data) && r0.status === 200, [r0, r1]);
check('nem létező címre nem megy levél', codesFor(`senki.${tag}@example.com`).length === 0);
const rcode = await lastCode(alice);
const rf = new Client();
const r2 = await rf.post('/api/auth/reset/finish', { email: alice, code: rcode, password: PW + '3' });
check('reset/finish → 200 + új süti', r2.status === 200 && !!rf.cookie, r2);
check('reset után minden régi munkamenet kilép', (await a.get('/api/me')).status === 401);
check('a reset kód nem használható újra', (await new Client().post('/api/auth/reset/finish', { email: alice, code: rcode, password: PW + '4' })).status === 400);
a.cookie = rf.cookie;

// --- próbálkozási korlát --------------------------------------------------------------------
const cc = new Client();
await cc.post('/api/auth/register/start', { email: carol, turnstile: TS }); // e3 már kért egyet, ez a percen belül nem küld újat
const ccode = await lastCode(carol);
const bad = ccode === '999999' ? '999998' : '999999';
const tries = await Promise.all(Array.from({ length: 8 }, () => cc.post('/api/auth/register/verify', { email: carol, code: bad })));
check('8 párhuzamos rossz kód: mind elutasítva', tries.every((t) => t.status === 400));
const after = await cc.post('/api/auth/register/verify', { email: carol, code: ccode });
check('5 próbálkozás után a jó kód sem jó', after.status === 400, after);

// --- kilépés, lejárat -------------------------------------------------------------------------
const lo = new Client();
await lo.post('/api/auth/login', { email: alice, password: PW + '3' });
const loCookie = lo.cookie;
await lo.post('/api/auth/logout');
lo.cookie = loCookie;
check('kilépés után a süti érvénytelen', (await lo.get('/api/me')).status === 401);

const ex = new Client();
await ex.post('/api/auth/login', { email: bob, password: PW });
sql(`UPDATE sessions SET expires_at = 0 WHERE expires_at = (SELECT MAX(expires_at) FROM sessions)`);
check('lejárt munkamenet → 401', (await ex.get('/api/me')).status === 401);

// --- adatletöltés, törlés ----------------------------------------------------------------------
const exp = await a.get('/api/me/export');
check('export: cím, futás, felvétel', exp.status === 200 && exp.data.account.email === alice && exp.data.runs.length === 3 && exp.data.runs.filter((r: any) => r.replayBase64Url).length === 2, exp.status);
check('export: letöltésként', (exp.headers.get('content-disposition') ?? '').startsWith('attachment'));
check('export: nincs benne jelszó-hash', !JSON.stringify(exp.data).includes('argon2'));
check('export: ranglista-helyezés és a hibajelzés', !!exp.data.leaderboard?.rank && exp.data.runs.some((r: any) => r.reportedAt), exp.data.leaderboard);

const uid = sql(`SELECT id FROM users WHERE nickname = '${aliceNick}'`)[0].id;
check('törlés rossz jelszóval → 403', (await a.post('/api/me/delete', { password: PW })).status === 403);
const del = await a.post('/api/me/delete', { password: PW + '3' });
check('fióktörlés → 200', del.status === 200, del);
const left = sql(
  `SELECT (SELECT COUNT(*) FROM users WHERE id = ${uid}) AS u, (SELECT COUNT(*) FROM sessions WHERE user_id = ${uid}) AS s, (SELECT COUNT(*) FROM runs WHERE user_id = ${uid}) AS r`,
)[0];
check('törlés után nem marad adat (users, sessions, runs)', left.u === 0 && left.s === 0 && left.r === 0, left);
check('törlés után a süti érvénytelen', (await a.get('/api/me')).status === 401);
const lb4 = await new Client().get('/api/leaderboard');
check('törlés után eltűnik a ranglistáról', !lb4.data.entries.some((e: any) => e.nickname === aliceNick));
check('törlés után nincs best_scores sora', sql(`SELECT COUNT(*) AS n FROM best_scores WHERE user_id = ${uid}`)[0].n === 0);
check('a törölt fiókkal nem lehet belépni', (await new Client().post('/api/auth/login', { email: alice, password: PW + '3' })).status === 401);

// --- napi takarítás (Cron) ----------------------------------------------------------------------
sql(`UPDATE sessions SET expires_at = 1`);
const cron = await fetch(`${BASE}/cdn-cgi/local/scheduled?format=json`);
await new Promise((r) => setTimeout(r, 500));
const leftSessions = sql('SELECT COUNT(*) AS n FROM sessions')[0].n;
check('Cron: a lejárt munkamenetek törlődnek', cron.ok && leftSessions === 0, { status: cron.status, leftSessions });

// --- kérésszám-korlát (a végén, mert elhasználja a percenkénti keretet) --------------------------
const burst = await Promise.all(Array.from({ length: 30 }, () => new Client('10.9.9.9').post('/api/auth/register/verify', { email: carol, code: '123456' })));
const limited = burst.filter((r) => r.status === 429).length;
check('30 gyors kérés egy IP-ről: a korlát (20/perc) felett 429', limited >= 5, burst.map((r) => r.status).join(' '));

console.log(`\n${pass} sikeres, ${fail} hibás`);
process.exit(fail ? 1 : 0);
