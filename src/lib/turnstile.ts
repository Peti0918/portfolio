// Cloudflare Turnstile a böngészőben: a szkriptet csak akkor töltjük be, amikor először kell (lusta betöltés),
// így aki nem regisztrál, annak a gépére nem töltődik le semmi a Cloudflare-től.
// A widget egy tokent ad; azt küldjük el a kéréssel, és a szerver ellenőrzi (worker/turnstile.ts).

import { TURNSTILE_SITE_KEY } from './features';

interface TurnstileApi {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
  getResponse(id: string): string | undefined;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

function load(): Promise<TurnstileApi> {
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile')));
    s.onerror = () => {
      loading = null; // legközelebb újrapróbálja
      reject(new Error('turnstile'));
    };
    document.head.append(s);
  });
  return loading;
}

export interface Widget {
  /** A kapott token (üres, ha még nincs kész). */
  token(): string;
  /** Új tokent kér (egy token csak egyszer használható). */
  reset(): void;
  remove(): void;
}

/** Megjeleníti a widgetet az elemben. action: a művelet neve, a szerver ellenőrzi (register, reset, login). */
export async function mountTurnstile(el: HTMLElement, action: string): Promise<Widget> {
  const ts = await load();
  const id = ts.render(el, {
    sitekey: TURNSTILE_SITE_KEY,
    action,
    language: 'hu',
    theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  });
  return {
    token: () => ts.getResponse(id) ?? '',
    reset: () => ts.reset(id),
    remove: () => ts.remove(id),
  };
}
