// A teljes fióktesztet futtatja: elindítja a Workert programból (unstable_dev, helyi D1, szimulált levelek),
// lefuttatja a tests/auth-e2e.ts-t, majd szabályosan leállítja a Workert (a workerd sem marad életben).
// A Worker naplója (benne a [dev] kódsorokkal) a stdout-ra megy, ezt az npm szkript fájlba irányítja.
import { spawn, execSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { unstable_dev } from 'wrangler';
const [, , LOG, PORT] = process.argv;
// Saját, minden futáskor üres adatbázis: a teszt nem szemeteli tele a fejlesztői D1-et (ranglista, levélkeret).
const STATE = '.wrangler/e2e-state';
rmSync(STATE, { recursive: true, force: true });
execSync(`npx wrangler d1 migrations apply fth --local --persist-to ${STATE}`, { stdio: 'ignore' });
const worker = await unstable_dev('worker/index.ts', { config: 'wrangler.jsonc', port: Number(PORT), local: true, persistTo: STATE, vars: { EMAIL_DAILY_LIMIT: '100000' }, // a teszt egy futás alatt is sok levelet küld
   experimental: { disableExperimentalWarning: true } });
const code = await new Promise((resolve) => {
  const p = spawn(process.execPath, ['.wrangler/tmp/auth-e2e.mjs', LOG], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, API_BASE: `http://127.0.0.1:${PORT}`, E2E_STATE: STATE } });
  p.stdout.pipe(process.stderr); p.stderr.pipe(process.stderr);
  p.on('exit', resolve);
});
await worker.stop();
process.exit(code);
