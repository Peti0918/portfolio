// A fiókoldal működése (src/components/online/Fiok.astro).

import { api, errorText, getMe, type Me } from './api';
import {
  clearPending,
  isFinalError,
  isRecord,
  notRecordText,
  peekPending,
  resultText,
  submitRecording,
} from './run-submit';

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

  /** Ha a játékból kijelentkezve jött át, és vár egy futás, most beküldjük (lásd run-submit.ts). */
  async function submitPending() {
    const p = peekPending();
    if (!p) return;
    const me = await getMe();
    if (me && !isRecord(p.score, me.best)) {
      clearPending();
      say(`A legutóbbi futásod (${p.score} szint): ${notRecordText(me.best)}`, true);
      return;
    }
    say(`A legutóbbi futásodat (${p.score} szint) beküldjük a ranglistára…`, true);
    try {
      const r = await submitRecording(p.token, p.bytes);
      clearPending();
      say(`A legutóbbi futásod (${p.score} szint): ${resultText(r)}`, r.ok);
    } catch (e) {
      if (isFinalError(e)) clearPending();
      say(`A legutóbbi futásodat nem sikerült beküldeni: ${errorText(e)}`);
    }
  }

  // Belépés vagy regisztráció után (AuthForms) a fiókadatok jelennek meg, és a várakozó futás beküldődik
  guest.addEventListener('fth:auth', () => {
    setTimeout(async () => {
      say('');
      await submitPending();
      void refresh(); // a "Legjobb eredmény" már az új futással jelenjen meg
    }, 600);
  });

  root.querySelector('[data-logout]')!.addEventListener('click', async () => {
    await api('POST', '/api/auth/logout').catch(() => {});
    say('Kijelentkeztél.', true);
    void refresh();
  });

  /** Egy fiókművelet űrlapja: elküldi, kiírja az eredményt, siker után kiüríti. */
  function form(name: string, run: (d: FormData) => Promise<string>) {
    const f = root.querySelector<HTMLFormElement>(`[data-form="${name}"]`)!;
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const button = f.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      button.disabled = true;
      try {
        say(await run(new FormData(f)), true);
        f.reset();
      } catch (err) {
        say(errorText(err));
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
    void refresh();
    return 'A fiókodat és minden adatodat töröltük. Visszaigazoló levelet küldtünk.';
  });

  refresh().catch((e) => {
    statusEl.textContent = errorText(e);
  });
}
