// A játék online része: seed-token a szervertől, és a halál utáni panel (automatikus beküldés vagy belépés).
//
// Folyamat:
//   1. Már a játék előtt kérünk egy seed-tokent (POST /api/run/start), hogy indításkor ne kelljen várni.
//      A játék a token seedjével indul (a szerver adja a tornyot, a kliens nem választhat könnyűt).
//   2. Halál után: ha be van jelentkezve, és rekordot döntött, a futás magától beküldődik (a ranglistán
//      úgyis csak a legjobb számít). Ha nincs bejelentkezve, a panel felajánlja a belépést vagy regisztrációt
//      (ugyanebben az ablakban), és utána ugyanez történik. A token 24 óráig érvényes.
//   3. A szerver újraszámolja a futást, és megmondja az eredményt: helyezés, vagy hogy miért utasította el.
// Ha a szerver nem érhető el (vagy élesben még ki van kapcsolva), a játék ugyanúgy megy, csak panel nincs.

import { api, errorText, getMe, type Me } from '../lib/api';
import type { AuthDetail } from '../lib/auth-ui';
import {
  isFinalError,
  isRecord,
  notRecordText,
  peekPending,
  resultText,
  savePending,
  submitPending,
  submitRecording,
} from '../lib/run-submit';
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

  /** Úton van-e még a token (a játék indítása erre vár egy kicsit). */
  get loading() {
    return this.pending;
  }

  prefetch() {
    if (this.ready || this.pending) return;
    this.pending = true;
    api<Ticket>('POST', '/api/run/start')
      .then((t) => {
        // A pending-et az onReady ELŐTT kell visszaállítani: ha az onReady rögtön elveszi a tokent (take),
        // a take() csak így tudja kérni a következőt. (Korábban a finally-ben volt, ezért ilyenkor a
        // következő játék token nélkül, helyi seeddel indult, és nem lehetett beküldeni.)
        this.pending = false;
        this.ready = t;
        this.onReady?.();
      })
      .catch(() => (this.pending = false)); // nincs szerver: helyi seeddel játszunk, beküldés nélkül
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
  const retryBtn = panel.querySelector<HTMLButtonElement>('[data-share-retry]')!;
  const loginBtn = panel.querySelector<HTMLButtonElement>('[data-share-login]')!;
  const resultEl = panel.querySelector<HTMLElement>('[data-share-result]')!;
  const dialog = root.querySelector<HTMLDialogElement>('dialog[data-auth-dialog]')!;
  root.querySelector<HTMLElement>('[data-online-links]')!.hidden = false;

  // A bejelentkezett játékos és a szerveren tárolt rekordja (null: nincs bejelentkezve).
  // Minden halálkor újra lekérjük: közben másik lapon is beléphetett vagy kiléphetett.
  let me: Me | null = null;

  let run: FinishedRun | null = null;

  function show(text: string, result = '') {
    textEl.textContent = text;
    resultEl.textContent = result;
    retryBtn.hidden = true;
    loginBtn.hidden = true;
    panel.hidden = !text && !result;
  }

  /** Bejelentkezve: rekordnál magától beküldjük, különben csak kiírjuk, hogy nem rekord. */
  async function submitIfRecord() {
    if (!run || !me) return;
    const current = run;
    if (!isRecord(current.score, me.best)) {
      run = null;
      show('', notRecordText(me.best));
      return;
    }
    show('', 'Új rekord! A szerver ellenőrzi a futást…');
    try {
      const data = await submitRecording(current.ticket.token, encodeRecording(current.recorder.recording));
      run = null; // beküldve: még egyszer nem lehet
      if (data.best) me.best = data.best;
      show('', resultText(data));
    } catch (e) {
      const final = isFinalError(e);
      if (final) run = null;
      show('', errorText(e));
      retryBtn.hidden = final; // hálózati vagy szerverhiba: újra lehet próbálni
    }
  }

  /** Belépés után: a kijelentkezve játszott legjobb futás (benne a mostani is) felkerül, ha rekord. */
  async function sendPending() {
    if (!me) return;
    show('', 'A szerver ellenőrzi a futást…');
    const r = await submitPending(me.best);
    run = null;
    me = await getMe(); // a rekord változhatott
    show('', r?.text ?? '');
  }

  retryBtn.addEventListener('click', () => void submitIfRecord());
  loginBtn.addEventListener('click', () => dialog.showModal());
  dialog.querySelector('[data-close]')!.addEventListener('click', () => dialog.close());
  // Sikeres belépés vagy regisztráció után: bezárjuk az ablakot, és beküldjük a várakozó futást
  dialog.addEventListener('fth:auth', async () => {
    setTimeout(() => dialog.close(), 600);
    me = await getMe();
    if (peekPending()) void sendPending();
    else void submitIfRecord(); // nem tudtuk megőrizni (pl. le van tiltva a tárhely): a mostanit küldjük
  });

  return {
    /** Halál után (csak szerveres seeddel indult, God mód nélküli futásnál). */
    async offer(finished: FinishedRun) {
      run = finished;
      me = await getMe();
      if (run !== finished) return; // közben új játék indult
      if (me) return void submitIfRecord();
      // Kijelentkezve: felajánljuk a belépést, és megjegyezzük a futást (ha ez az eddigi legjobb), hogy
      // bárhol lép be vagy regisztrál utána, felkerüljön a ranglistára (lásd run-submit.ts)
      show('Szeretnéd magad látni a ranglétrán?');
      loginBtn.hidden = false;
      savePending(finished.ticket.token, encodeRecording(finished.recorder.recording), finished.score);
    },
    hide() {
      run = null;
      panel.hidden = true;
    },
  };
}
