// A fiókoldal működése (src/components/online/Fiok.astro).

import { api, errorText, getMe, type Me } from './api';
import { peekPending, submitPending } from './run-submit';

export function setupAccount(root: HTMLElement) {
  const statusEl = root.querySelector<HTMLElement>('[data-status]')!;
  const guest = root.querySelector<HTMLElement>('[data-guest]')!;
  const account = root.querySelector<HTMLElement>('[data-account]')!;
  const msg = root.querySelector<HTMLElement>('[data-msg]')!;
  const field = (name: string) => root.querySelector<HTMLElement>(`[data-f="${name}"]`)!;
  const dateFmt = new Intl.DateTimeFormat('hu-HU', { year: 'numeric', month: 'long', day: 'numeric' });

  function say(text: string, ok = false) {
    msg.textContent = text;
    msg.classList.toggle('ok', ok);
    msg.hidden = !text;
  }

  function showAccount(me: Me) {
    field('nickname').textContent = me.nickname;
    field('email').textContent = me.email;
    field('best').textContent = me.best ? `${me.best.score} szint (${me.best.rank}. hely)` : 'még nincs beküldött futásod';
    field('created').textContent = dateFmt.format(new Date(me.createdAt));
    guest.hidden = true;
    account.hidden = false;
  }

  async function refresh() {
    const me = await getMe();
    statusEl.hidden = true;
    if (me) showAccount(me);
    else {
      account.hidden = true;
      guest.hidden = false;
    }
  }

  /** Ha kijelentkezve játszott, és vár egy futás, most beküldjük (lásd run-submit.ts). */
  async function sendPending(me: Me | null) {
    if (!me || !peekPending()) return;
    say('A belépés előtti legjobb futásodat ellenőrizzük…', true);
    const r = await submitPending(me.best);
    say(r?.text ?? '', r?.ok);
  }

  // Belépés vagy regisztráció után (AuthForms) a fiókadatok jelennek meg, és a várakozó futás beküldődik
  guest.addEventListener('fth:auth', () => {
    setTimeout(async () => {
      say('');
      await sendPending(await getMe());
      void refresh(); // a "Legjobb eredmény" már az új futással jelenjen meg
    }, 600);
  });

  root.querySelector('[data-logout]')!.addEventListener('click', async () => {
    await api('POST', '/api/auth/logout').catch(() => {});
    say('Kijelentkeztél.', true);
    void refresh();
  });

  /**
   * Egy fiókművelet űrlapja: elküldi, és az eredményt közvetlenül a gomb alá írja (az oldal alján lévő
   * közös üzenetet egy hosszú oldalon könnyű nem észrevenni). Siker után kiüríti az űrlapot.
   */
  function form(name: string, run: (d: FormData) => Promise<string>) {
    const f = root.querySelector<HTMLFormElement>(`[data-form="${name}"]`)!;
    const out = document.createElement('p');
    out.className = 'form-msg';
    out.setAttribute('role', 'alert');
    out.hidden = true;
    f.append(out);
    const tell = (text: string, ok: boolean) => {
      out.textContent = text;
      out.classList.toggle('ok', ok);
      out.hidden = !text;
    };
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const button = f.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      button.disabled = true;
      tell('', true);
      try {
        tell(await run(new FormData(f)), true);
        f.reset();
      } catch (err) {
        tell(errorText(err), false);
      } finally {
        button.disabled = false;
      }
    });
  }

  const text = (d: FormData, k: string) => String(d.get(k) ?? '');

  form('nickname', async (d) => {
    const res = await api<{ nickname: string }>('POST', '/api/me/nickname', { nickname: text(d, 'nickname') });
    field('nickname').textContent = res.nickname;
    return `Az új beceneved: ${res.nickname}`;
  });

  form('password', async (d) => {
    await api('POST', '/api/me/password', { oldPassword: text(d, 'oldPassword'), newPassword: text(d, 'newPassword') });
    return 'A jelszavad megváltozott. Minden más eszközön kijelentkeztettünk.';
  });

  form('delete', async (d) => {
    if (!confirm('Biztosan törlöd a fiókodat? Ez nem vonható vissza.')) return '';
    await api('POST', '/api/me/delete', { password: text(d, 'password') });
    // A fiókrész eltűnik (benne ez az űrlap is), ezért ezt a közös üzenetsávba írjuk
    say('A fiókodat és minden adatodat töröltük. Visszaigazoló levelet küldtünk.', true);
    void refresh();
    return '';
  });

  refresh().catch((e) => {
    statusEl.textContent = errorText(e);
  });
}
