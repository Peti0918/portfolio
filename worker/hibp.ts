// Have I Been Pwned "Pwned Passwords": benne van-e a jelszó ismert kiszivárgott jelszólistákban.
//
// k-anonimitás: a jelszó SHA-1 hashének csak az első 5 hex karakterét küldjük el. A szolgáltatás
// visszaadja az összes ezzel kezdődő hash többi részét (több száz darabot), az egyezést mi keressük meg.
// Így a szolgáltatás sem a jelszót, sem a teljes hasht nem látja. Az "Add-Padding" fejléc miatt
// a válasz mérete sem árulja el, hány találat volt.

/** Igaz, ha a jelszó szerepel kiszivárgott listában. Ha a szolgáltatás nem elérhető, null (ilyenkor átengedjük). */
export async function isPwnedPassword(password: string): Promise<boolean | null> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(password)));
  const hex = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const prefix = hex.slice(0, 5);
  const suffix = hex.slice(5);
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'Add-Padding': 'true', 'User-Agent': 'horvathpeter.dev' },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    for (const line of (await res.text()).split('\n')) {
      const [s, count] = line.trim().split(':');
      if (s === suffix && Number(count) > 0) return true; // a kitöltő (padding) soroknál a szám 0
    }
    return false;
  } catch (e) {
    // Fail open: egy külső szolgáltatás kiesése miatt ne álljon le a regisztráció
    console.warn('HIBP nem érhető el', e);
    return null;
  }
}
