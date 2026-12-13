// Levélküldés a Cloudflare Email Service-szel (send_email binding, nincs API-kulcs).
//
// - Minden levélnek van HTML és sima szöveges változata (egyes levelezők csak a szöveget mutatják,
//   és a spamszűrők is jobban szeretik).
// - Napi keret: a D1-ben számoljuk, hány levél ment ki ma. Ha elfogy, nem küldünk többet aznap.
//   Így egy bot sem tudja elhasználni a havi keretet, és a domain hírneve sem romlik.
// - A küldés a válasz UTÁN történik (ctx.waitUntil). Így a válaszidőből nem derül ki, hogy küldtünk-e
//   levelet, vagyis hogy létezik-e a fiók.

export type Mail =
  | { kind: 'register-code'; code: string }
  | { kind: 'already-registered' }
  | { kind: 'reset-code'; code: string }
  | { kind: 'password-changed' }
  | { kind: 'account-deleted' };

const SITE = 'https://horvathpeter.dev';

function render(mail: Mail): { subject: string; lines: string[] } {
  switch (mail.kind) {
    case 'register-code':
      return {
        subject: `${mail.code} – a Falling to Hell ellenőrző kódod`,
        lines: [
          `Az ellenőrző kódod: ${mail.code}`,
          'A kód 10 percig érvényes. Írd be a játékban a regisztráció folytatásához.',
          'Ha nem te kérted, nyugodtan hagyd figyelmen kívül ezt a levelet: fiók nem jön létre.',
        ],
      };
    case 'already-registered':
      return {
        subject: 'Falling to Hell: már van fiókod',
        lines: [
          'Valaki (remélhetőleg te) regisztrálni próbált ezzel az e-mail címmel, de ehhez a címhez már tartozik fiók.',
          `Belépni a játékban tudsz: ${SITE}/jatek`,
          'Ha elfelejtetted a jelszavad, ott kérhetsz újat.',
          'Ha nem te próbálkoztál, nincs teendőd: a fiókodhoz senki nem fért hozzá.',
        ],
      };
    case 'reset-code':
      return {
        subject: `${mail.code} – új jelszó a Falling to Hellhez`,
        lines: [
          `A jelszó-visszaállító kódod: ${mail.code}`,
          'A kód 15 percig érvényes, és csak egyszer használható.',
          'Ha nem te kérted, hagyd figyelmen kívül: a jelszavad nem változik.',
        ],
      };
    case 'password-changed':
      return {
        subject: 'Falling to Hell: megváltozott a jelszavad',
        lines: [
          'A fiókod jelszava megváltozott, és minden más eszközön kijelentkeztettünk.',
          'Ha nem te voltál, kérj új jelszót az „Elfelejtett jelszó” gombbal, amilyen gyorsan csak lehet.',
        ],
      };
    case 'account-deleted':
      return {
        subject: 'Falling to Hell: a fiókodat töröltük',
        lines: [
          'A kérésedre töröltük a fiókodat és minden hozzá tartozó adatot (becenév, eredmények, felvételek).',
          'Ez az utolsó levél, amit tőlünk kapsz. Köszönjük, hogy játszottál!',
        ],
      };
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Lefoglal egy levelet a mai keretből. Igaz, ha még belefér (egyetlen, atomi SQL utasítás). */
export async function reserveEmail(env: Env): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  const limit = Number(env.EMAIL_DAILY_LIMIT) || 0;
  const row = await env.DB.prepare(
    `INSERT INTO email_budget (day, count) VALUES (?1, 1)
     ON CONFLICT (day) DO UPDATE SET count = count + 1 WHERE count < ?2
     RETURNING count`,
  )
    .bind(day, limit)
    .first<{ count: number }>();
  return row !== null && row.count <= limit;
}

export async function sendMail(env: Env, to: string, mail: Mail): Promise<void> {
  const { subject, lines } = render(mail);
  const text = lines.join('\n\n') + `\n\n—\nFalling to Hell · ${SITE}\n`;
  const html =
    `<!doctype html><html lang="hu"><body style="font-family:system-ui,sans-serif;line-height:1.5;color:#111">` +
    lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('') +
    `<p style="color:#666;font-size:13px">Falling to Hell · <a href="${SITE}">horvathpeter.dev</a></p></body></html>`;

  if (env.API_DEV === '1' && 'code' in mail) console.log(`[dev] ${mail.kind} → ${to}: ${mail.code}`);

  try {
    await env.EMAIL.send({ to, from: { email: env.MAIL_FROM, name: 'Falling to Hell' }, subject, text, html });
  } catch (e) {
    // A címzett nem kap hibaüzenetet (a válasz már elment), de a naplóban látszik a kód (pl. E_DAILY_LIMIT_EXCEEDED)
    const code = e && typeof e === 'object' && 'code' in e ? (e as { code: string }).code : 'unknown';
    console.error('Levélküldési hiba', mail.kind, code);
  }
}
