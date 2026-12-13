// A játék online része: seed-token a szervertől, és a halál után a "Megosztod az eredményed?" panel.
//
// Folyamat:
//   1. Már a játék előtt kérünk egy seed-tokent (POST /api/run/start), hogy indításkor ne kelljen várni.
//      A játék a token seedjével indul (a szerver adja a tornyot, a kliens nem választhat könnyűt).
//   2. Halál után a panel felajánlja a beküldést. Ha nincs bejelentkezve, előbb belép vagy regisztrál
//      (ugyanebben az ablakban), és utána a futás magától beküldődik. A token 24 óráig érvényes.
//   3. A szerver újraszámolja a futást, és megmondja az eredményt: helyezés, vagy hogy miért utasította el.
// Ha a szerver nem érhető el (vagy élesben még ki van kapcsolva), a játék ugyanúgy megy, csak panel nincs.

import { api, errorText, getMe } from '../lib/api';
import type { AuthDetail } from '../lib/auth-ui';
import { clearPending, isFinalError, resultText, savePending, submitRecording } from '../lib/run-submit';
import { encodeRecording, type Recorder } from './replay';

export interface Ticket {
  token: string;
  seed: number;
}

/** Előre lekért seed-token: mindig legyen egy a következő játékhoz. */
export class RunTickets {
  private ready: Ticket | null = null;
  private pending = false;
  onReady?: () => void;

  prefetch() {
    if (this.ready || this.pending) return;
    this.pending = true;
    api<Ticket>('POST', '/api/run/start')
      .then((t) => {
        this.ready = t;
        this.onReady?.();
      })
      .catch(() => {}) // nincs szerver: helyi seeddel játszunk, beküldés nélkül
      .finally(() => (this.pending = false));
  }

  /** A kész token (vagy null, ha még nem érkezett meg). Utána rögtön kéri a következőt. */
  take(): Ticket | null {
    const t = this.ready;
    this.ready = null;
    this.prefetch();
    return t;
  }
}

interface FinishedRun {
  ticket: Ticket;
  recorder: Recorder;
  score: number;
}

export function setupShare(root: HTMLElement) {
  const panel = root.querySelector<HTMLElement>('[data-share]')!;
  const textEl = panel.querySelector<HTMLElement>('[data-share-text]')!;
  const submitBtn = panel.querySelector<HTMLButtonElement>('[data-share-submit]')!;
  const loginBtn = panel.querySelector<HTMLButtonElement>('[data-share-login]')!;
  const resultEl = panel.querySelector<HTMLElement>('[data-share-result]')!;
  const dialog = root.querySelector<HTMLDialogElement>('dialog[data-auth-dialog]')!;
  root.querySelector<HTMLElement>('[data-online-links]')!.hidden = false;

  let nickname: string | null = null;
  void getMe().then((me) => (nickname = me?.nickname ?? null));

  let run: FinishedRun | null = null;

  function render() {
    if (!run) return;
    textEl.textContent = 'Szeretnéd magad látni a ranglétrán?';
    submitBtn.hidden = !nickname;
    loginBtn.hidden = !!nickname;
  }

  async function submit() {
    if (!run) return;
    const current = run;
    submitBtn.disabled = true;
    resultEl.textContent = 'A szerver ellenőrzi a futást…';
    try {
      const data = await submitRecording(current.ticket.token, encodeRecording(current.recorder.recording));
      run = null; // beküldve: még egyszer nem lehet
      clearPending();
      submitBtn.hidden = true;
      loginBtn.hidden = true;
      resultEl.textContent = resultText(data);
    } catch (e) {
      if (isFinalError(e)) clearPending();
      resultEl.textContent = errorText(e);
    } finally {
      submitBtn.disabled = false;
    }
  }

  submitBtn.addEventListener('click', () => void submit());
  loginBtn.addEventListener('click', () => dialog.showModal());
  dialog.querySelector('[data-close]')!.addEventListener('click', () => dialog.close());
  // Sikeres belépés vagy regisztráció után: bezárjuk az ablakot, és beküldjük a várakozó futást
  dialog.addEventListener('fth:auth', (e) => {
    nickname = (e as CustomEvent<AuthDetail>).detail.nickname;
    setTimeout(() => dialog.close(), 600);
    render();
    void submit();
  });

  return {
    /** Halál után: felajánlja a beküldést (csak szerveres seeddel indult, God mód nélküli futásnál). */
    offer(finished: FinishedRun) {
      run = finished;
      resultEl.textContent = '';
      panel.hidden = false;
      render();
      // Kijelentkezve: megjegyezzük a lapban, hogy a fiókoldalon belépve/regisztrálva is beküldhető legyen
      if (!nickname) savePending(finished.ticket.token, encodeRecording(finished.recorder.recording), finished.score);
    },
    hide() {
      run = null;
      panel.hidden = true;
    },
  };
}
