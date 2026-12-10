// Gépi hangok a Web Audio API-val: nincs hangfájl, minden hangot kódból "szintetizálunk".
//
// Az alapelem az oszcillátor (egy adott frekvencián rezgő hullám: szinusz, fűrész, ...)
// és a "gain" (hangerő), amit időben változtatunk: gyors felfutás, majd lecsengés.
// Ezeket a csomópontokat összekötjük: forrás → (szűrő) → hangerő → kimenet.

const MUTE_KEY = 'fth-muted';

export class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  muted = localStorage.getItem(MUTE_KEY) === '1';

  /**
   * A böngészők csak felhasználói művelet (kattintás, gombnyomás) után engednek hangot.
   * Ezért a hangrendszert a játék indításakor hozzuk létre.
   */
  unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.5;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  toggleMute() {
    this.muted = !this.muted;
    localStorage.setItem(MUTE_KEY, this.muted ? '1' : '0');
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.5, this.ctx.currentTime, 0.02);
    return this.muted;
  }

  /**
   * Pattanás: egy "plopp" (lefelé csúszó szinusz) + egy rövid "cupp" zaj (a festék).
   * Minél mélyebben vagy, annál mélyebb a hang.
   */
  bounce(level: number) {
    const ctx = this.ctx;
    if (!ctx || !this.master || this.muted) return;
    const t = ctx.currentTime;
    const depth = Math.min(level, 120) / 120; // 0..1
    const pitch = 520 * 2 ** (-depth * 1.2) * (0.94 + Math.random() * 0.12); // kis véletlen, hogy ne legyen gépies

    // 1. Plopp: a frekvencia gyorsan leesik, a hangerő gyorsan felfut és lecseng
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(pitch, t);
    osc.frequency.exponentialRampToValueAtTime(pitch * 0.35, t + 0.12);
    const g = envelope(ctx, t, 0.005, 0.18, 0.7);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.2);

    // 2. Cupp: rövid fehér zaj, aluláteresztő szűrővel tompítva
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1800, t);
    filter.frequency.exponentialRampToValueAtTime(300, t + 0.08);
    const ng = envelope(ctx, t, 0.002, 0.09, 0.35);
    noise.connect(filter).connect(ng).connect(this.master);
    noise.start(t);
    noise.stop(t + 0.1);
  }

  /** Szint teljesítve: rövid, felfelé lépő csilingelés (pentaton skála, mélységgel feljebb lép). */
  levelPassed(level: number) {
    const ctx = this.ctx;
    if (!ctx || !this.master || this.muted) return;
    const t = ctx.currentTime;
    const PENTATONIC = [0, 2, 4, 7, 9]; // félhangok: mindig "szépen" szól egymás után
    const step = level % 10;
    const semi = PENTATONIC[step % 5] + 12 * Math.floor(step / 5);
    const freq = 660 * 2 ** (semi / 12);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    const g = envelope(ctx, t, 0.005, 0.25, 0.25);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.3);
  }

  /** Halál: mély, lefelé csúszó, tompított fűrészhang. */
  death() {
    const ctx = this.ctx;
    if (!ctx || !this.master || this.muted) return;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, t);
    osc.frequency.exponentialRampToValueAtTime(45, t + 0.7);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1200, t);
    filter.frequency.exponentialRampToValueAtTime(120, t + 0.7);
    const g = envelope(ctx, t, 0.01, 0.8, 0.5);
    osc.connect(filter).connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.85);
  }
}

/** Hangerő-burkoló: `attack` idő alatt felfut `peak`-re, majd `decay` alatt elhal. */
function envelope(ctx: AudioContext, t: number, attack: number, decay: number, peak: number): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  return g;
}

/** Fél másodpercnyi fehér zaj (véletlen minták); egyszer készül el, utána újrahasznosítjuk. */
let cachedNoise: AudioBuffer | null = null;
function noiseBuffer(ctx: AudioContext): AudioBuffer {
  if (!cachedNoise) {
    cachedNoise = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const data = cachedNoise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  return cachedNoise;
}
