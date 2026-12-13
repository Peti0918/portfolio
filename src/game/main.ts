// Összeköti a játéklogikát, a megjelenítést, az irányítást és a felületet (pontszám, újrakezdés).

import { DRAG_SENSITIVITY } from './config';
import { Game, LevelSource } from './game';
import { runFlags, runStats } from './heuristics';
import { GameRenderer } from './renderer';
import { LAST_RECORDING_KEY, Recorder, encodeRecording, toBase64, verifySegment } from './replay';
import { Sound } from './sound';
import { RunTickets, setupShare, type Ticket } from './share';
import { ONLINE } from '../lib/features';

const BEST_KEY = 'fth-best'; // a helyi rekord kulcsa a localStorage-ban

export function mountGame(root: HTMLElement) {
  const canvas = root.querySelector<HTMLCanvasElement>('canvas')!;
  const scoreEl = root.querySelector<HTMLElement>('[data-score]')!;
  const bestEl = root.querySelector<HTMLElement>('[data-best]')!;
  const hintEl = root.querySelector<HTMLElement>('[data-hint]')!;
  const overEl = root.querySelector<HTMLElement>('[data-gameover]')!;
  const finalEl = root.querySelector<HTMLElement>('[data-final]')!;
  const reasonEl = root.querySelector<HTMLElement>('[data-reason]')!;
  const restartBtn = root.querySelector<HTMLButtonElement>('[data-restart]')!;
  const startEl = root.querySelector<HTMLElement>('[data-start]')!;
  const startBtn = root.querySelector<HTMLButtonElement>('[data-startbtn]')!;
  const muteBtn = root.querySelector<HTMLButtonElement>('[data-mute]')!;
  const godEl = root.querySelector<HTMLElement>('[data-god]')!;

  // ---------- Hang ----------
  const sound = new Sound();
  const showMute = () => {
    muteBtn.toggleAttribute('data-muted', sound.muted); // a CSS ez alapján mutatja a megfelelő ikont
    muteBtn.setAttribute('aria-label', sound.muted ? 'Hang bekapcsolása (M)' : 'Hang némítása (M)');
  };
  showMute();
  muteBtn.addEventListener('click', () => {
    sound.unlock();
    sound.toggleMute();
    showMute();
    muteBtn.blur(); // az Enter/Szóköz ne ezt a gombot nyomja újra
  });

  // Indításig csak kirajzoljuk a jelenetet, a játék nem fut
  let started = false;
  let waitingForTicket = false;
  let gaveUpOnTicket = false;
  function start() {
    if (started) return;
    // Az első játék is legyen beküldhető: ha a seed-token még úton van, megvárjuk (legfeljebb 3 s-ig),
    // különben helyi seeddel indulna, és azt a szerver nem fogadná el
    if (tickets?.loading && ticket === null && !gaveUpOnTicket) {
      if (!waitingForTicket) {
        waitingForTicket = true;
        startBtn.textContent = 'Betöltés…';
        setTimeout(() => {
          gaveUpOnTicket = true; // túl lassú a szerver: indulunk helyi seeddel
          start();
        }, 3000);
      }
      return;
    }
    started = true;
    startEl.hidden = true;
    hintEl.hidden = false;
    sound.unlock(); // a böngésző csak felhasználói művelet után enged hangot
    last = performance.now();
  }

  // Online rész (ranglista): csak ha be van kapcsolva (lásd src/lib/features.ts)
  const tickets = ONLINE ? new RunTickets() : null;
  const share = ONLINE ? setupShare(root) : null;
  let ticket: Ticket | null = null; // a mostani játék seed-tokenje (null: helyi seed, nem küldhető be)

  const renderer = new GameRenderer(canvas);
  let game = newGame();
  // Ha a token az indítás előtt megérkezik, a játékot már a szerver seedjével kezdjük
  if (tickets) {
    tickets.onReady = () => {
      if (!started && ticket === null) {
        game = newGame();
        renderer.reset(game);
        if (waitingForTicket) start(); // a játékos már megnyomta a Kezdést
      }
      if (restartTimer !== null) restart(true); // az Újra gomb erre a tokenre várt
    };
  }
  let best = Number(localStorage.getItem(BEST_KEY) ?? 0);
  bestEl.textContent = String(best);

  function newGame() {
    ticket = tickets?.take() ?? null;
    const runTicket = ticket;
    const g = new Game(runTicket?.seed);
    const startedAt = performance.now(); // a fali időhöz (heurisztika: gyorsabb-e a játék a valós időnél)
    // Minden futást felveszünk (a bemeneteket és 2 másodpercenként az állapotot): később ezt küldjük
    // be a ranglistára, és a szerver ebből ellenőrzi a pontszámot
    const recorder = new Recorder(g.seed);
    g.recorder = recorder;
    g.onLevelPassed = (level) => {
      scoreEl.textContent = String(level);
      hintEl.hidden = true;
    };
    g.onBounce = (level, strength, paint) => {
      if (paint) renderer.splat(g, false, strength); // a plafonra nem fröccsen festék
      sound.bounce(level, strength);
    };
    g.onDeath = (reason) => {
      sound.death();
      if (import.meta.env.DEV) checkRecording(recorder, g.usedGodMode, performance.now() - startedAt);
      // Beküldeni csak a szerver seedjével indult, God mód nélküli futást lehet
      if (runTicket && !g.usedGodMode) share?.offer({ ticket: runTicket, recorder, score: g.score });
      else share?.hide();
      // a piros zónán is ott marad a nyoma (de ha alulról érte, a szint aljára nem fröccsenhet)
      if (reason === 'danger' && !g.diedFromBelow) renderer.splat(g, true);
      if (g.score > best && !g.usedGodMode) {
        best = g.score;
        localStorage.setItem(BEST_KEY, String(best));
        bestEl.textContent = String(best);
      }
      finalEl.textContent = String(g.score);
      reasonEl.textContent = 'Piros zónára estél.'; // (most ez az egyetlen halálok)
      overEl.hidden = false;
      restartBtn.focus();
    };
    return g;
  }

  // Fejlesztés közben: a halál után ugyanebben a böngészőben újraszámoljuk a felvétel minden szeletét.
  // (A hívás a halál pillanatában jön, ezért a végállapot mentése után, egy kicsit később futtatjuk.)
  // A felvételt el is tesszük (localStorage), hogy a csalólaborban (/teszt/fizika/csalas) ellenőrizhető legyen.
  function checkRecording(recorder: Recorder, usedGodMode: boolean, wallMs: number) {
    setTimeout(() => {
      const rec = recorder.recording;
      const bytes = encodeRecording(rec);
      localStorage.setItem(LAST_RECORDING_KEY, toBase64(bytes));
      const t0 = performance.now();
      const source = new LevelSource(rec.seed); // a szinteket egyszer generáljuk, minden szelethez közös
      const bad = rec.segments.filter((_, k) => !verifySegment(rec, k, source)).length;
      const ms = performance.now() - t0;
      console.info(
        `[felvétel] ${rec.segments.length} szelet, ${bytes.length} bájt${usedGodMode ? ' (God móddal!)' : ''}, ` +
          `${bad === 0 ? 'minden szelet bitre egyezik' : `${bad} szelet ELTÉR`}, ` +
          `ellenőrzés: ${ms.toFixed(1)} ms (${(ms / Math.max(1, rec.segments.length)).toFixed(2)} ms/szelet)`,
      );
      // Heurisztikák (bot-gyanú): a saját játékaid számai kellenek a küszöbök hangolásához
      const stats = runStats(rec, wallMs);
      const flags = runFlags(stats);
      console.info(`[heurisztika] ${flags.length ? 'GYANÚJELEK: ' + flags.join(', ') : 'nincs gyanújel'}`, stats);
    }, 0);
  }

  // Az Újra is megvárja a tokent, ha még úton van (legfeljebb 3 s-ig), hogy a futás beküldhető legyen
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  function restart(force = false) {
    if (tickets?.loading && !force) {
      if (restartTimer === null) {
        restartBtn.textContent = 'Betöltés…';
        restartTimer = setTimeout(() => restart(true), 3000);
      }
      return;
    }
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
      restartBtn.textContent = 'Újra (Enter)';
    }
    game = newGame();
    renderer.reset(game);
    scoreEl.textContent = '0';
    hintEl.hidden = false;
    overEl.hidden = true;
    godEl.hidden = true;
    canvas.focus();
  }

  // ---------- Billentyűzet ----------
  const keys = { left: false, right: false };
  const updateInput = () => game.setInput((keys.right ? 1 : 0) - (keys.left ? 1 : 0));

  // Ha valaki egy mezőbe gépel (belépés), vagy egy gombon nyom Entert, az ne irányítsa a játékot
  const notForGame = (e: KeyboardEvent) => {
    const t = e.target instanceof HTMLElement ? e.target : null;
    if (!t) return false;
    if (t.closest('input, textarea, select, dialog')) return true;
    return (e.code === 'Enter' || e.code === 'Space') && t.closest('button, a') !== null && t !== restartBtn;
  };

  window.addEventListener('keydown', (e) => {
    if (notForGame(e)) return;
    if (!started) {
      const startKeys = ['ArrowLeft', 'KeyA', 'ArrowRight', 'KeyD', 'Space', 'Enter'];
      if (!startKeys.includes(e.code)) return;
      e.preventDefault();
      start();
      if (e.code === 'Space' || e.code === 'Enter') return; // csak indít, nem forgat
    }
    if (['ArrowLeft', 'KeyA'].includes(e.code)) keys.left = true;
    else if (['ArrowRight', 'KeyD'].includes(e.code)) keys.right = true;
    else if ((e.code === 'Space' || e.code === 'Enter') && game.status === 'dead') restart();
    // Tesztelés: Szóköz = God mód be/ki (csak fejlesztés közben, élesben nem)
    else if (e.code === 'Space' && import.meta.env.DEV && !e.repeat) godEl.hidden = !game.toggleGodMode();
    else if (e.code === 'KeyM') muteBtn.click();
    else return;
    e.preventDefault(); // a nyilak és a szóköz ne görgessék az oldalt
    updateInput();
  });
  window.addEventListener('keyup', (e) => {
    if (notForGame(e)) return;
    if (['ArrowLeft', 'KeyA'].includes(e.code)) keys.left = false;
    else if (['ArrowRight', 'KeyD'].includes(e.code)) keys.right = false;
    else return;
    updateInput();
  });

  // ---------- Egér / ujj húzás ----------
  let dragX: number | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    start();
    dragX = e.clientX;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (dragX === null) return;
    game.rotateBy((e.clientX - dragX) * DRAG_SENSITIVITY); // a torony követi az ujjat
    dragX = e.clientX;
  });
  const endDrag = () => (dragX = null);
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  restartBtn.addEventListener('click', () => restart());
  startBtn.addEventListener('click', start);
  // a kezdőképernyő bárhol kattintható (kivéve a linkeket, pl. Ranglista)
  startEl.addEventListener('pointerdown', (e) => {
    if (!(e.target instanceof Element && e.target.closest('a'))) start();
  });

  // ---------- Játékciklus ----------
  let last = performance.now();
  let paused = false;

  // Ha másik fülre váltasz, a játék megáll (és nem ugrik nagyot visszatéréskor)
  document.addEventListener('visibilitychange', () => {
    paused = document.hidden;
    last = performance.now();
  });

  new ResizeObserver(() => renderer.resize()).observe(canvas);

  function loop(now: number) {
    const dt = Math.min(0.05, (now - last) / 1000); // max 50 ms lépés, hogy ne "teleportáljon"
    last = now;
    if (!paused) {
      if (started) game.update(dt);
      renderer.render(game, dt);
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}
