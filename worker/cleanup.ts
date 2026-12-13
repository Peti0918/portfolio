// Napi takarítás (Cron Trigger, wrangler.jsonc: triggers.crons). Az adatkezelési tájékoztatóban vállalt
// megőrzési időket ez tartatja be: amit már nem kell tárolni, az ne is legyen az adatbázisban.

const DAY = 24 * 60 * 60 * 1000;

export async function cleanup(env: Env, now = Date.now()): Promise<Record<string, number>> {
  const today = new Date(now).toISOString().slice(0, 10);
  const weekAgo = new Date(now - 7 * DAY).toISOString().slice(0, 10);
  const steps: [string, D1PreparedStatement][] = [
    // lejárt ellenőrző kódok és regisztrációs jegyek
    ['codes', env.DB.prepare('DELETE FROM codes WHERE expires_at < ?').bind(now)],
    // lejárt munkamenetek
    ['sessions', env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now)],
    // a sikertelen belépések számlálója egy nap után nullázódik
    ['login_failures', env.DB.prepare('DELETE FROM login_failures WHERE last_failed_at < ?').bind(now - DAY)],
    // az elutasított futások felvétele 30 napig marad meg (hibakereséshez: ha az ellenőrzés tévesen utasított el)
    ['rejected_replays', env.DB.prepare(`UPDATE runs SET replay = NULL WHERE status = 'rejected' AND replay IS NOT NULL AND created_at < ?`).bind(now - 30 * DAY)],
    // névtelen futás nem kerül ranglistára: a sora csak addig kell, amíg a token él (újraküldés ellen)
    ['anonymous_runs', env.DB.prepare('DELETE FROM runs WHERE user_id IS NULL AND created_at < ?').bind(now - 2 * DAY)],
    // félbemaradt ellenőrzés (pl. a Worker leállt közben)
    ['pending_runs', env.DB.prepare(`DELETE FROM runs WHERE status = 'pending' AND created_at < ?`).bind(now - DAY)],
    // a levélkeret számlálója egy hétig marad (a naplózáshoz)
    ['email_budget', env.DB.prepare('DELETE FROM email_budget WHERE day < ? AND day != ?').bind(weekAgo, today)],
  ];
  const results = await env.DB.batch(steps.map(([, s]) => s));
  const counts = Object.fromEntries(steps.map(([name], i) => [name, results[i].meta.changes]));
  console.log('Napi takarítás', JSON.stringify(counts));
  return counts;
}
