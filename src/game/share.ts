// A játék online része: seed-token a szervertől, és a halál után a "Megosztod az eredményed?" panel.
//
// Folyamat:
//   1. Már a játék előtt kérünk egy seed-tokent (POST /api/run/start), hogy indításkor ne kelljen várni.
//      A játék a token seedjével indul (a szerver adja a tornyot, a kliens nem választhat könnyűt).
//   2. Halál után a panel felajánlja a beküldést. Ha nincs bejelentkezve, előbb belép vagy regisztrál
//      (ugyanebben az ablakban), és utána a futás magától beküldődik. A token 24 óráig érvényes.
//   3. A szerver újraszámolja a futást, és megmondja az eredményt: helyezés, vagy hogy miért utasította el.
// Ha a szerver nem érhető el (vagy élesben még ki van kapcsolva), a játék ugyanúgy megy, csak panel nincs.

import { api, ApiError, errorText, FLAG_TEXT, getMe } from '../lib/api';
import type { AuthDetail } from '../lib/auth-ui';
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

interface SubmitResult {
  ok: boolean;
  runId: number;
  score: number;
  reason?: string;
  flags: string[];
  newBest: boolean;
  best: { score: number; rank: number } | null;
}

export function setupShare(root: HTMLElement) {
  const panel = root.querySelector<HTMLElement>('[data-share]')!;
  const textEl = panel.querySelector<HTMLElement>('[data-share-text]')!;
  const submitBtn = panel.querySelector<HTMLButtonElement>('[data-share-submit]')!;
  const loginBtn = panel.querySelector<HTMLButtonElement>('[data-share-login]')!;
  const resultEl = panel.querySelector<HTMLElement>('[data-share-result]')!;
  const reportBtn = panel.querySelector<HTMLButtonElement>('[data-share-report]')!;
  const dialog = root.querySelector<HTMLDialogElement>('dialog[data-auth-dialog]')!;
  root.querySelector<HTMLElement>('[data-online-links]')!.hidden = false;

  let nickname: string | null = null;
  void getMe().then((me) => (nickname = me?.nickname ?? null));

  let run: FinishedRun | null = null;
  let rejectedRunId: number | null = null;

  function render() {
    if (!run) return;
    textEl.textContent = nickname
      ? `Felkerülnél a ranglistára ${nickname} néven ezzel a ${run.score} szinttel?`
      : `Felkerülnél a ranglistára a ${run.score} szinttel? Ehhez egy fiók kell.`;
    submitBtn.hidden = !nickname;
    loginBtn.hidden = !!nickname;
  }

  async function submit() {
    if (!run) return;
    const current = run;
    submitBtn.disabled = true;
    resultEl.textContent = 'A szerver ellenőrzi a futást…';
    try {
      const res = await fetch('/api/run/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Run-Token': current.ticket.token },
        body: encodeRecording(current.recorder.recording) as BodyInit,
        credentials: 'same-origin',
      });
      const data = (await res.json().catch(() => ({}))) as SubmitResult & { error?: string };
      if (!res.ok) throw new ApiError(res.status, data.error ?? 'internal', data as unknown as Record<string, unknown>);
      run = null; // beküldve: még egyszer nem lehet
      submitBtn.hidden = true;
      loginBtn.hidden = true;
      showResult(data);
    } catch (e) {
      resultEl.textContent = errorText(e);
    } finally {
      submitBtn.disabled = false;
    }
  }

  function showResult(r: SubmitResult) {
    if (!r.ok) {
      rejectedRunId = r.runId;
      reportBtn.hidden = false;
      resultEl.textContent = `A szerver nem fogadta el a futást: ${r.reason ?? 'ismeretlen ok'}. Ha szerinted ez hiba, jelezd.`;
      return;
    }
    const place = r.best ? `${r.best.rank}. hely a ranglistán` : '';
    let text = r.newBest
      ? `Elfogadva, új rekord! ${place} (${r.score} szint).`
      : `Elfogadva. A rekordod továbbra is ${r.best?.score} szint (${place}).`;
    if (r.flags.length) {
      text += ` A futás megjelölést kapott (${r.flags.map((f) => FLAG_TEXT[f] ?? f).join(', ')}), ez a ranglistán is látszik.`;
    }
    resultEl.textContent = text;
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

  reportBtn.addEventListener('click', async () => {
    if (rejectedRunId === null) return;
    reportBtn.disabled = true;
    try {
      await api('POST', '/api/run/report', { runId: rejectedRunId });
      resultEl.textContent = 'Köszönöm, megnézem. A felvételt 30 napig megőrizzük.';
      reportBtn.hidden = true;
    } catch (e) {
      resultEl.textContent = errorText(e);
    } finally {
      reportBtn.disabled = false;
    }
  });

  return {
    /** Halál után: felajánlja a beküldést (csak szerveres seeddel indult, God mód nélküli futásnál). */
    offer(finished: FinishedRun) {
      run = finished;
      rejectedRunId = null;
      resultEl.textContent = '';
      reportBtn.hidden = true;
      panel.hidden = false;
      render();
    },
    hide() {
      run = null;
      panel.hidden = true;
    },
  };
}
