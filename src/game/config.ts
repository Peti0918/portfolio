// A játék állandói: méretek, fizika, irányítás.
// A logika és a megjelenítés is innen olvassa őket, hogy biztosan egyezzenek.

// --- Torony méretei (Three.js egységekben) ---
export const TOWER_RADIUS = 2.4; // a szintek külső sugara
export const POLE_RADIUS = 0.7; // a középső oszlop sugara
export const PLATFORM_HEIGHT = 0.35; // egy szint vastagsága
export const LEVEL_SPACING = 3.2; // két szint távolsága
export const EDGE_RADIUS = 0.05; // a szintek lekerekített éleinek sugara (a fizika és a 3D modell is ezt használja)

// --- Labda ---
export const BALL_RADIUS = 0.28;
export const BALL_DISTANCE = 1.65; // a labda távolsága a torony tengelyétől
export const BOUNCE_HEIGHT = 1.7; // milyen magasra pattan (a szint tetejétől)

// --- Irányítás ---
export const ROT_MAX_SPEED = 4.5; // a torony maximális forgási sebessége (radián / mp)
export const ROT_ACCEL = 22; // milyen gyorsan éri el (radián / mp²)
export const ROT_BRAKE = 60; // elengedéskor ilyen gyorsan áll meg (radián / mp²), hogy ne csússzon túl
export const DRAG_SENSITIVITY = 0.012; // egér / ujj húzás: radián / pixel

/** A labda "szögszélességének" fele: ekkora szöget takar el a torony körül. */
export const BALL_HALF_ANGLE = Math.asin(BALL_RADIUS / BALL_DISTANCE);

/**
 * Mekkora szöggel lehet biztosan elforgatni a tornyot `t` másodperc alatt
 * (álló helyzetből, gyorsulással, 75%-os biztonsági tartalékkal).
 */
export function reachableAngle(t: number): number {
  const tAccel = ROT_MAX_SPEED / ROT_ACCEL;
  const dist = t <= tAccel ? (ROT_ACCEL * t * t) / 2 : ROT_MAX_SPEED * (t - tAccel / 2);
  return Math.min(Math.PI, dist * 0.75);
}
