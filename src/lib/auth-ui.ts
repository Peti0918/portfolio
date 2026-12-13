// Az AuthForms komponens működése: melyik űrlap látszik, mit küld a szervernek, mit ír ki.
// Sikeres belépés (vagy regisztráció, jelszó-visszaállítás) után "fth:auth" eseményt küld.

import { api, ApiError, errorText } from './api';
import { mountTurnstile, type Widget } from './turnstile';

type View = 'login' | 'register-email' | 'register-code' | 'register-finish' | 'reset-email' | 'reset-code';

export interface AuthDetail {
  nickname: string;
}

export function setupAuth(root: HTMLElement) {
  const forms = new Map<View, HTMLFormElement>();
  root.querySelectorAll<HTMLFormElement>('form[data-view]').forEach((f) => forms.set(f.dataset.view as View, f));
  const msg = root.querySelector<HTMLElement>('[data-msg]')!;
  const widgets = new Map<string, Promise<Widget | null>>();
  const state = { email: '', ticket: '' };

  function say(text: string, ok = false) {
    msg.textContent = text; // mindig textContent: a szöveg sosem lesz HTML (XSS ellen)
    msg.classList.toggle('ok', ok);
    msg.hidden = !text;
  }

  /** A Turnstile widget az adott tárolóban (egyszer jön létre, utána újrahasználjuk). */
  function widget(action: string): Promise<Widget | null> {
    let w = widgets.get(action);
    if (!w) {
      const el = root.querySelector<HTMLElement>(`[data-ts="${action}"]`)!;
      el.hidden = false;
      w = mountTurnstile(el, action).catch(() => {
        say('A robotellenőrzés nem töltött be. Frissítsd az oldalt, vagy kapcsold ki a reklámblokkolót ezen az oldalon.');
        return null;
      });
      widgets.set(action, w);
    }
    return w;
  }

  function show(view: View) {
    forms.forEach((f, name) => (f.hidden = name !== view));
    root.querySelectorAll<HTMLElement>('[data-email]').forEach((el) => (el.textContent = state.email));
    say('');
    if (view === 'register-email') void widget('register');
    if (view === 'reset-email') void widget('reset');
    forms.get(view)!.querySelector<HTMLInputElement>('input')?.focus();
  }

  function done(nickname: string, text: string) {
    say(text, true);
    root.dispatchEvent(new CustomEvent<AuthDetail>('fth:auth', { bubbles: true, detail: { nickname } }));
  }

  root.querySelectorAll<HTMLButtonElement>('[data-go]').forEach((b) =>
    b.addEventListener('click', () => show(b.dataset.go as View)),
  );

  /** Egy űrlap beküldése: a gomb letiltva, amíg a kérés fut; hiba esetén kiírjuk az üzenetet. */
  function onSubmit(view: View, handler: (data: FormData) => Promise<void>, captcha?: string) {
    const form = forms.get(view)!;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      button.disabled = true;
      say('');
      try {
        await handler(new FormData(form));
      } catch (err) {
        say(errorText(err));
        // Belépésnél 3 hiba után kell a Turnstile: a szerver jelzi, ekkor megjelenítjük
        if (view === 'login' && err instanceof ApiError && (err.data.captchaRequired || err.code === 'captcha_required')) {
          void widget('login');
        }
      } finally {
        button.disabled = false;
        // egy Turnstile-token csak egyszer használható: minden próbálkozás után újat kérünk
        if (captcha) void widgets.get(captcha)?.then((w) => w?.reset());
      }
    });
  }

  const text = (d: FormData, k: string) => String(d.get(k) ?? '');
  const token = async (action: string) => (await widgets.get(action))?.token() ?? '';

  onSubmit(
    'login',
    async (d) => {
      const res = await api<{ nickname: string }>('POST', '/api/auth/login', {
        email: text(d, 'email'),
        password: text(d, 'password'),
        turnstile: await token('login'),
      });
      done(res.nickname, `Szia, ${res.nickname}!`);
    },
    'login',
  );

  onSubmit(
    'register-email',
    async (d) => {
      state.email = text(d, 'email').trim();
      await api('POST', '/api/auth/register/start', { email: state.email, turnstile: await token('register') });
      show('register-code');
    },
    'register',
  );

  onSubmit('register-code', async (d) => {
    const res = await api<{ ticket: string }>('POST', '/api/auth/register/verify', {
      email: state.email,
      code: text(d, 'code').trim(),
    });
    state.ticket = res.ticket;
    show('register-finish');
  });

  onSubmit('register-finish', async (d) => {
    const res = await api<{ nickname: string }>('POST', '/api/auth/register/finish', {
      ticket: state.ticket,
      nickname: text(d, 'nickname'),
      password: text(d, 'password'),
      age16: d.get('age16') === 'on',
      privacy: d.get('privacy') === 'on',
    });
    done(res.nickname, `Kész a fiókod, ${res.nickname}!`);
  });

  onSubmit(
    'reset-email',
    async (d) => {
      state.email = text(d, 'email').trim();
      await api('POST', '/api/auth/reset/start', { email: state.email, turnstile: await token('reset') });
      show('reset-code');
    },
    'reset',
  );

  onSubmit('reset-code', async (d) => {
    const res = await api<{ nickname: string }>('POST', '/api/auth/reset/finish', {
      email: state.email,
      code: text(d, 'code').trim(),
      password: text(d, 'password'),
    });
    done(res.nickname, 'Az új jelszavad el van mentve, és be vagy jelentkezve.');
  });
}
