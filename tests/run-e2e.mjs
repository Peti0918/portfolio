// A teljes fióktesztet futtatja: elindítja a Workert programból (unstable_dev, helyi D1, szimulált levelek),
// lefuttatja a tests/auth-e2e.ts-t, majd szabályosan leállítja a Workert (a workerd sem marad életben).
// A Worker naplója (benne a [dev] kódsorokkal) a stdout-ra megy, ezt az npm szkript fájlba irányítja.
import { spawn } from 'node:child_process';
import { unstable_dev } from 'wrangler';
const [, , LOG, PORT] = process.argv;
const worker = await unstable_dev('worker/index.ts', { config: 'wrangler.jsonc', port: Number(PORT), local: true, vars: { EMAIL_DAILY_LIMIT: '100000' }, // a helyi D1 napi levélkerete futásról futásra gyűlik
   experimental: { disableExperimentalWarning: true } });
const code = await new Promise((resolve) => {
  const p = spawn(process.execPath, ['.wrangler/tmp/auth-e2e.mjs', LOG], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, API_BASE: `http://127.0.0.1:${PORT}` } });
  p.stdout.pipe(process.stderr); p.stderr.pipe(process.stderr);
  p.on('exit', resolve);
});
await worker.stop();
process.exit(code);
