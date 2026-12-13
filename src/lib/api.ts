// A böngésző oldali API-hívások közös része: JSON kérés, hibakezelés, magyar hibaüzenetek.
// A munkamenet-sütit a böngésző magától küldi (azonos domain), JavaScriptből nem is látszik (HttpOnly).

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly data: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

export async function api<T = Record<string, unknown>>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(res.status, typeof data.error === 'string' ? data.error : 'internal', data);
  return data as T;
}

const MESSAGES: Record<string, string> = {
  network: 'Nincs kapcsolat a szerverrel. Próbáld újra.',
  internal: 'Szerverhiba történt. Próbáld újra később.',
  not_found: 'A szolgáltatás most nem érhető el.',
  rate_limited: 'Túl sok kérés érkezett. Várj egy percet, aztán próbáld újra.',
  bad_email: 'Ez nem tűnik érvényes e-mail címnek.',
  captcha_required: 'Erősítsd meg, hogy nem vagy robot.',
  captcha_failed: 'A robotellenőrzés nem sikerült. Próbáld újra.',
  captcha_unavailable: 'A robotellenőrzés most nem érhető el. Próbáld újra később.',
  email_paused: 'Ma már nem tudunk több levelet küldeni. Próbáld újra holnap.',
  invalid_code: 'Hibás vagy lejárt kód.',
  bad_ticket: 'A regisztráció ideje lejárt. Kezdd újra az e-mail címeddel.',
  consent_required: 'A regisztrációhoz mindkét négyzetet be kell jelölnöd.',
  bad_password: 'A jelszó legalább 10, legfeljebb 128 karakter legyen.',
  pwned_password: 'Ez a jelszó szerepel ismert, kiszivárgott jelszavak listáján. Válassz másikat.',
  bad_nickname: 'A becenév 3–16 karakter: betűk (ékezetesek is), számok, _ és -.',
  nickname_taken: 'Ez a becenév már foglalt.',
  nickname_too_soon: 'A becenevet naponta egyszer lehet módosítani.',
  already_registered: 'Ehhez a címhez már tartozik fiók. Lépj be.',
  invalid_credentials: 'Hibás e-mail cím vagy jelszó.',
  wrong_password: 'Hibás jelszó.',
  same_password: 'Az új jelszó megegyezik a jelenlegivel. Válassz másikat.',
  not_logged_in: 'Ehhez be kell jelentkezned.',
  already_submitted: 'Ezt a futást már beküldted.',
  expired_token: 'Ez a futás 24 óránál régebbi, már nem küldhető be.',
  bad_token: 'Ez a futás nem küldhető be.',
  bad_run: 'Ezt a futást nem lehet jelezni.',
};

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'login_locked') {
      const min = Math.ceil(Number(e.data.retryAfter ?? 60) / 60);
      return `Túl sok sikertelen próbálkozás. Próbáld újra ${min} perc múlva, vagy kérj új jelszót.`;
    }
    return MESSAGES[e.code] ?? 'Hibás kérés.';
  }
  return 'Váratlan hiba történt.';
}

/** A heurisztikák gyanújelei emberi nyelven (a ranglistán és a beküldés után). */
export const FLAG_TEXT: Record<string, string> = {
  faster_than_real_time: 'a játék gyorsabban telt, mint a valós idő',
  inhuman_input_rate: 'szokatlanul sok irányváltás',
  inhuman_input_burst: 'szokatlanul gyors irányváltás-sorozat',
  inhuman_short_presses: 'emberfelettien rövid gombnyomások',
};

export interface Me {
  nickname: string;
  email: string;
  createdAt: number;
  nicknameChangedAt: number | null;
  best: { score: number; rank: number } | null;
}

/** A bejelentkezett játékos adatai, vagy null, ha nincs bejelentkezve (vagy az API nem elérhető). */
export async function getMe(): Promise<Me | null> {
  try {
    return await api<Me>('GET', '/api/me');
  } catch {
    return null;
  }
}
