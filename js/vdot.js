// VDOT-berekeningen volgens de formules van Jack Daniels & Jimmy Gilbert.
// Alle tempo's in seconden per kilometer, snelheden in meter per minuut.

export function vo2AtVelocity(v) {
  // v in m/min
  return -4.6 + 0.182258 * v + 0.000104 * v * v;
}

export function fractionVO2max(tMin) {
  return 0.8 + 0.1894393 * Math.exp(-0.012778 * tMin) + 0.2989558 * Math.exp(-0.1932605 * tMin);
}

/** VDOT uit een prestatie: afstand in meters, tijd in seconden. */
export function vdotFromRace(meters, seconds) {
  const tMin = seconds / 60;
  const v = meters / tMin;
  return vo2AtVelocity(v) / fractionVO2max(tMin);
}

/** Snelheid (m/min) waarbij het zuurstofverbruik gelijk is aan vo2. */
export function velocityAtVO2(vo2) {
  const a = 0.000104, b = 0.182258, c = -4.6 - vo2;
  return (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
}

/** Tempo (s/km) bij een fractie van VDOT. */
export function paceAtFraction(vdot, fraction) {
  const v = velocityAtVO2(vdot * fraction);
  return 60000 / v;
}

/** Voorspelde wedstrijdtijd (s) op afstand (m) bij een gegeven VDOT. */
export function predictRaceTime(vdot, meters) {
  let lo = meters / 1000 * 100;   // 1:40/km, onmogelijk snel
  let hi = meters / 1000 * 1200;  // 20:00/km
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (vdotFromRace(meters, mid) > vdot) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * VDOT schatten uit een rustig duurlooptempo (s/km).
 * Onze easy-zone ligt rond 62-70% van VDOT; een comfortabel tempo zit rond 66%.
 */
export function vdotFromEasyPace(secPerKm) {
  const v = 60000 / secPerKm;
  return vo2AtVelocity(v) / 0.66;
}

/**
 * Trainingstempo's. Elke zone heeft een snelle en een langzame grens (s/km).
 * E = duurloop, M = marathontempo, T = drempel, I = interval (VO2max), R = herhalingen (snelheid).
 */
export function trainingPaces(vdot) {
  const p = (f) => paceAtFraction(vdot, f);
  const mPace = predictRaceTime(vdot, 42195) / 42.195;
  const hmPace = predictRaceTime(vdot, 21097.5) / 21.0975;
  const tenPace = predictRaceTime(vdot, 10000) / 10;
  const fivePace = predictRaceTime(vdot, 5000) / 5;
  const iPace = p(0.975);
  return {
    recovery: { fast: p(0.60), slow: p(0.54) },
    easy: { fast: p(0.70), slow: p(0.62) },
    long: { fast: p(0.70), slow: p(0.63) },
    marathon: { fast: mPace - 3, slow: mPace + 3 },
    halfMarathon: { fast: hmPace - 3, slow: hmPace + 3 },
    threshold: { fast: p(0.88) - 3, slow: p(0.88) + 3 },
    tenK: { fast: tenPace - 3, slow: tenPace + 3 },
    fiveK: { fast: fivePace - 3, slow: fivePace + 3 },
    interval: { fast: iPace - 3, slow: iPace + 3 },
    repetition: { fast: iPace - 17, slow: iPace - 11 },
  };
}

export const ZONE_INFO = {
  recovery: { label: 'Herstel', color: 'var(--z-recovery)', desc: 'Heel rustig, puur om de benen los te maken.' },
  easy: { label: 'Rustig (E)', color: 'var(--z-easy)', desc: 'Comfortabel, je kunt makkelijk praten. Basis van je conditie.' },
  long: { label: 'Duurloop (L)', color: 'var(--z-long)', desc: 'Rustig tempo voor de lange duurloop.' },
  marathon: { label: 'Marathontempo (M)', color: 'var(--z-marathon)', desc: 'Je voorspelde marathontempo.' },
  halfMarathon: { label: 'Halve-marathontempo', color: 'var(--z-halfMarathon)', desc: 'Je voorspelde tempo op de halve marathon.' },
  threshold: { label: 'Drempel (T)', color: 'var(--z-threshold)', desc: '"Comfortabel zwaar", ongeveer een uur vol te houden.' },
  tenK: { label: '10 km-tempo', color: 'var(--z-tenK)', desc: 'Je voorspelde 10 km-wedstrijdtempo.' },
  fiveK: { label: '5 km-tempo', color: 'var(--z-fiveK)', desc: 'Je voorspelde 5 km-wedstrijdtempo.' },
  interval: { label: 'Interval (I)', color: 'var(--z-interval)', desc: 'Zwaar, 3 tot 5 minuten per blok. Traint je VO2max.' },
  repetition: { label: 'Snelheid (R)', color: 'var(--z-repetition)', desc: 'Kort en snel met volledig herstel. Loopeconomie.' },
};

/** Conditieverlies na een onderbreking (fractie van VDOT die overblijft). */
export function detrainingFactor(daysOff, crossTraining = false) {
  if (daysOff <= 5) return 1;
  const perDay = crossTraining ? 0.0018 : 0.003;
  return Math.max(0.85, 1 - (daysOff - 5) * perDay);
}

/** Maximale hartslag schatten (Tanaka). */
export function estimateMaxHr(age) {
  return Math.round(208 - 0.7 * age);
}

/** Hartslagzones (Karvonen als rusthartslag bekend is, anders % van max). */
export function heartRateZones(maxHr, restHr) {
  const zones = [
    { name: 'Z1 Herstel', lo: 0.50, hi: 0.60 },
    { name: 'Z2 Rustig', lo: 0.60, hi: 0.72 },
    { name: 'Z3 Gemiddeld', lo: 0.72, hi: 0.82 },
    { name: 'Z4 Drempel', lo: 0.82, hi: 0.90 },
    { name: 'Z5 Maximaal', lo: 0.90, hi: 1.00 },
  ];
  return zones.map((z) => {
    if (restHr) {
      const r = maxHr - restHr;
      return { name: z.name, lo: Math.round(restHr + z.lo * r), hi: Math.round(restHr + z.hi * r) };
    }
    return { name: z.name, lo: Math.round(z.lo * maxHr), hi: Math.round(z.hi * maxHr) };
  });
}

// ---------- Opmaak ----------
export function formatPace(secPerKm) {
  if (!isFinite(secPerKm)) return '-';
  let s = Math.round(secPerKm);
  const m = Math.floor(s / 60);
  s = s % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatTime(seconds) {
  if (!isFinite(seconds)) return '-';
  let s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** "mm:ss" of "u:mm:ss" naar seconden. */
export function parseTime(str) {
  if (!str) return NaN;
  const parts = String(str).trim().split(':').map((x) => Number(x.replace(',', '.')));
  if (parts.some((x) => isNaN(x))) return NaN;
  return parts.reduce((acc, x) => acc * 60 + x, 0);
}
