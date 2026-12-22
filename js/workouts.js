// Bibliotheek met trainingsvormen. Elke bouwer geeft { type, title, zone, steps, notes } terug.
// Een stap: { kind:'step', section:'warmup'|'main'|'cooldown', dist (m) of time (s), pace:{fast,slow}, zone, label }
// Een herhaling: { kind:'repeat', section:'main', reps, steps:[...] }

const step = (section, o) => ({ kind: 'step', section, ...o });
const rep = (reps, steps) => ({ kind: 'repeat', section: 'main', reps, steps });

const km = (x) => Math.round(x * 10) / 10 * 1000;
const nl = (x) => String(x).replace('.', ',');

function wuCd(ctx) {
  return ctx.experience === 'beginner' ? { wu: 1500, cd: 1000 } : { wu: 2000, cd: 1500 };
}

function warmup(ctx, P) {
  return step('warmup', { dist: wuCd(ctx).wu, pace: P.easy, zone: 'easy', label: 'Inlopen' });
}
function cooldown(ctx, P) {
  return step('cooldown', { dist: wuCd(ctx).cd, pace: P.easy, zone: 'easy', label: 'Uitlopen' });
}

function pickLevel(levels, ctx) {
  let maxLvl = levels.length - 1;
  if (ctx.experience === 'beginner') maxLvl = Math.min(maxLvl, 2);
  if (ctx.experience === 'gemiddeld') maxLvl = Math.max(0, Math.min(maxLvl, levels.length - 2));
  const idx = Math.max(0, Math.min(maxLvl, Math.round((ctx.progress ?? 0) * maxLvl + (ctx.levelShift || 0))));
  return levels[idx];
}

/** Geschatte herstelduur in seconden die ongeveer de helft tot gelijk is aan de belastingstijd. */
function jogTime(seconds) {
  return Math.max(60, Math.round(seconds / 15) * 15);
}

export const builders = {
  easy(ctx, P, distKm) {
    return {
      type: 'easy', title: 'Rustige duurloop', zone: 'easy',
      steps: [step('main', { dist: km(distKm), pace: P.easy, zone: 'easy', label: 'Rustig' })],
      notes: 'Rustig tempo, je moet makkelijk kunnen praten. Liever te langzaam dan te snel.',
    };
  },

  recovery(ctx, P, distKm) {
    return {
      type: 'recovery', title: 'Herstelloop', zone: 'recovery',
      steps: [step('main', { dist: km(distKm), pace: P.recovery, zone: 'recovery', label: 'Herstel' })],
      notes: 'Heel rustig. Deze loop is bedoeld om te herstellen, niet om conditie op te bouwen.',
    };
  },

  strides(ctx, P, distKm) {
    const n = ctx.experience === 'beginner' ? 4 : 6;
    const easyDist = Math.max(2, distKm - n * 0.1 - n * 0.25);
    return {
      type: 'strides', title: `Duurloop + ${n} versnellingen`, zone: 'easy',
      steps: [
        step('main', { dist: km(easyDist), pace: P.easy, zone: 'easy', label: 'Rustig' }),
        rep(n, [
          step('main', { time: 20, pace: P.repetition, zone: 'repetition', label: 'Versnelling' }),
          step('main', { time: 100, pace: P.recovery, zone: 'recovery', label: 'Wandel/dribbel terug' }),
        ]),
      ],
      notes: 'Na de rustige loop korte, ontspannen versnellingen: snel maar niet sprinten. Goed voor je loopeconomie.',
    };
  },

  fartlek(ctx, P) {
    const lv = pickLevel([
      { n: 6, on: 60, off: 90 }, { n: 8, on: 60, off: 90 }, { n: 6, on: 90, off: 90 },
      { n: 8, on: 90, off: 90 }, { n: 6, on: 120, off: 90 }, { n: 10, on: 90, off: 75 },
    ], ctx);
    return {
      type: 'fartlek', title: `Fartlek ${lv.n}× ${lv.on}s`, zone: 'tenK',
      steps: [
        warmup(ctx, P),
        rep(lv.n, [
          step('main', { time: lv.on, pace: P.tenK, zone: 'tenK', label: 'Snel' }),
          step('main', { time: lv.off, pace: P.easy, zone: 'easy', label: 'Rustig' }),
        ]),
        cooldown(ctx, P),
      ],
      notes: 'Speels snelheidswerk. Het snelle deel loop je ongeveer op 10 km-tempo, en tussendoor jog je rustig.',
    };
  },

  reps(ctx, P) {
    const lv = pickLevel([
      { n: 8, d: 200, jog: 75 }, { n: 10, d: 200, jog: 75 }, { n: 8, d: 300, jog: 90 },
      { n: 6, d: 400, jog: 120 }, { n: 8, d: 400, jog: 120 },
    ], ctx);
    return {
      type: 'reps', title: `Snelheid ${lv.n}× ${lv.d} m`, zone: 'repetition',
      steps: [
        warmup(ctx, P),
        rep(lv.n, [
          step('main', { dist: lv.d, pace: P.repetition, zone: 'repetition', label: 'Snel' }),
          step('main', { time: lv.jog, pace: P.recovery, zone: 'recovery', label: 'Herstel' }),
        ]),
        cooldown(ctx, P),
      ],
      notes: 'Korte, snelle stukken met volledig herstel. Focus op een ontspannen, efficiënte loophouding.',
    };
  },

  threshold(ctx, P) {
    const lv = pickLevel([
      { n: 3, d: 1500, jog: 60 }, { n: 4, d: 1500, jog: 60 }, { n: 3, d: 2000, jog: 75 },
      { n: 2, d: 3000, jog: 120 }, { n: 4, d: 2000, jog: 75 }, { n: 1, d: 6000, jog: 0 },
      { n: 3, d: 3000, jog: 90 },
    ], ctx);
    const main = lv.n === 1
      ? step('main', { dist: lv.d, pace: P.threshold, zone: 'threshold', label: 'Tempoloop' })
      : rep(lv.n, [
        step('main', { dist: lv.d, pace: P.threshold, zone: 'threshold', label: 'Drempel' }),
        step('main', { time: lv.jog, pace: P.easy, zone: 'easy', label: 'Joggen' }),
      ]);
    return {
      type: 'threshold',
      title: lv.n === 1 ? `Tempoloop ${nl(lv.d / 1000)} km` : `Drempel ${lv.n}× ${nl(lv.d / 1000)} km`,
      zone: 'threshold',
      steps: [warmup(ctx, P), main, cooldown(ctx, P)],
      notes: 'Comfortabel zwaar. Je kunt nog een paar woorden zeggen, maar geen gesprek voeren. Niet sneller lopen dan het doeltempo.',
    };
  },

  intervals(ctx, P) {
    const lv = pickLevel([
      { n: 5, d: 800 }, { n: 6, d: 800 }, { n: 5, d: 1000 }, { n: 6, d: 1000 },
      { n: 4, d: 1200 }, { n: 5, d: 1200 },
    ], ctx);
    const work = lv.d / 1000 * P.interval.fast;
    return {
      type: 'intervals', title: `Interval ${lv.n}× ${lv.d} m`, zone: 'interval',
      steps: [
        warmup(ctx, P),
        rep(lv.n, [
          step('main', { dist: lv.d, pace: P.interval, zone: 'interval', label: 'Interval' }),
          step('main', { time: jogTime(work * 0.8), pace: P.recovery, zone: 'recovery', label: 'Herstel' }),
        ]),
        cooldown(ctx, P),
      ],
      notes: 'Zware intervallen voor je VO2max. Elk blok in hetzelfde tempo. Lukt het laatste blok niet meer in tempo? Sla het dan over.',
    };
  },

  racePace(ctx, P) {
    const d = ctx.goalKey;
    let lv;
    if (d === '5k') lv = pickLevel([{ n: 4, d: 1000, jog: 90 }, { n: 5, d: 1000, jog: 90 }, { n: 6, d: 1000, jog: 90 }, { n: 3, d: 1600, jog: 120 }], ctx);
    else if (d === '10k') lv = pickLevel([{ n: 3, d: 2000, jog: 120 }, { n: 4, d: 2000, jog: 120 }, { n: 5, d: 2000, jog: 90 }, { n: 3, d: 3000, jog: 120 }], ctx);
    else if (d === '15k') lv = pickLevel([{ n: 3, d: 2500, jog: 120 }, { n: 3, d: 3000, jog: 120 }, { n: 4, d: 3000, jog: 120 }], ctx);
    else if (d === 'half') lv = pickLevel([{ n: 2, d: 4000, jog: 120 }, { n: 3, d: 4000, jog: 120 }, { n: 2, d: 6000, jog: 120 }, { n: 1, d: 10000, jog: 0 }], ctx);
    else if (d === 'marathon') lv = pickLevel([{ n: 2, d: 5000, jog: 120 }, { n: 1, d: 10000, jog: 0 }, { n: 2, d: 7000, jog: 120 }, { n: 1, d: 14000, jog: 0 }], ctx);
    else lv = pickLevel([{ n: 3, d: 2000, jog: 120 }, { n: 4, d: 2000, jog: 120 }], ctx);
    const main = lv.n === 1
      ? step('main', { dist: lv.d, pace: P.race, zone: 'race', label: 'Wedstrijdtempo' })
      : rep(lv.n, [
        step('main', { dist: lv.d, pace: P.race, zone: 'race', label: 'Wedstrijdtempo' }),
        step('main', { time: lv.jog, pace: P.easy, zone: 'easy', label: 'Joggen' }),
      ]);
    return {
      type: 'racepace',
      title: lv.n === 1 ? `${nl(lv.d / 1000)} km op wedstrijdtempo` : `Wedstrijdtempo ${lv.n}× ${nl(lv.d / 1000)} km`,
      zone: 'race',
      steps: [warmup(ctx, P), main, cooldown(ctx, P)],
      notes: 'Specifieke training op je doeltempo. Zo leer je het tempo van de wedstrijd te voelen.',
    };
  },

  sharpener(ctx, P) {
    const long = ctx.goalKey === 'marathon' || ctx.goalKey === 'half';
    const main = long
      ? step('main', { dist: 3000, pace: P.race, zone: 'race', label: 'Wedstrijdtempo' })
      : rep(4, [
        step('main', { dist: 400, pace: P.race, zone: 'race', label: 'Wedstrijdtempo' }),
        step('main', { time: 90, pace: P.recovery, zone: 'recovery', label: 'Herstel' }),
      ]);
    return {
      type: 'sharpener', title: 'Opscherpen voor de wedstrijd', zone: 'race',
      steps: [warmup(ctx, P), main, cooldown(ctx, P)],
      notes: 'Kort en scherp, zodat je benen fris blijven en het wedstrijdtempo vertrouwd voelt.',
    };
  },

  long(ctx, P, distKm, variant = 'easy') {
    const total = distKm;
    if (variant === 'marathon' && total >= 14) {
      const mKm = Math.min(16, Math.round(total * (0.3 + 0.25 * (ctx.progress ?? 0))));
      const first = Math.max(3, total - mKm - 1);
      return {
        type: 'long', title: `Duurloop ${nl(total)} km met ${mKm} km marathontempo`, zone: 'marathon',
        steps: [
          step('warmup', { dist: km(first), pace: P.long, zone: 'long', label: 'Rustig' }),
          step('main', { dist: km(mKm), pace: P.race, zone: 'race', label: 'Marathontempo' }),
          step('cooldown', { dist: km(Math.max(1, total - first - mKm)), pace: P.easy, zone: 'easy', label: 'Uitlopen' }),
        ],
        notes: 'Lange duurloop waarin je oefent met marathontempo. Oefen ook met je voeding en drinken onderweg.',
      };
    }
    if (variant === 'fastFinish' && total >= 8) {
      const fast = Math.min(5, Math.max(2, Math.round(total * 0.25)));
      return {
        type: 'long', title: `Duurloop ${nl(total)} km, laatste ${fast} km sneller`, zone: 'long',
        steps: [
          step('main', { dist: km(total - fast), pace: P.long, zone: 'long', label: 'Rustig' }),
          step('main', { dist: km(fast), pace: ctx.goalKey === 'half' ? P.race : P.marathon, zone: ctx.goalKey === 'half' ? 'race' : 'marathon', label: 'Versnellen' }),
        ],
        notes: 'Begin rustig en loop de laatste kilometers in een stevig maar beheerst tempo.',
      };
    }
    return {
      type: 'long', title: `Lange duurloop ${nl(total)} km`, zone: 'long',
      steps: [step('main', { dist: km(total), pace: P.long, zone: 'long', label: 'Rustig' })],
      notes: 'Rustig en ontspannen. De afstand telt, niet het tempo.',
    };
  },

  race(ctx, P, distanceM, label) {
    const steps = [];
    if (distanceM <= 21100) steps.push(step('warmup', { dist: 1500, pace: P.easy, zone: 'easy', label: 'Inlopen' }));
    steps.push(step('main', { dist: distanceM, pace: P.race, zone: 'race', label: 'Wedstrijd' }));
    return {
      type: 'race', title: `🏁 ${label}`, zone: 'race', steps,
      notes: 'Wedstrijddag! Begin beheerst, de eerste kilometer liever iets langzamer dan het doeltempo. Succes!',
    };
  },

  limited(ctx, P, distKm) {
    return {
      type: 'easy', title: 'Flexibele rustige loop', zone: 'easy',
      steps: [step('main', { dist: km(distKm), pace: P.easy, zone: 'easy', label: 'Rustig' })],
      notes: 'Beperkte week (bijvoorbeeld een oefening). Loop dit wanneer het uitkomt. Lukt het niet, dan is dat ook goed.',
    };
  },
};

// ---------- Afgeleide gegevens ----------

/** Plat lijstje van stappen (herhalingen uitgeschreven). */
export function flattenSteps(steps) {
  const out = [];
  for (const s of steps) {
    if (s.kind === 'repeat') {
      for (let i = 0; i < s.reps; i++) out.push(...flattenSteps(s.steps));
    } else out.push(s);
  }
  return out;
}

export function avgPace(p) {
  return p ? (p.fast + p.slow) / 2 : 360;
}

export function workoutTotals(steps) {
  let meters = 0, seconds = 0;
  for (const s of flattenSteps(steps)) {
    const pace = avgPace(s.pace);
    if (s.dist) { meters += s.dist; seconds += s.dist / 1000 * pace; }
    else if (s.time) { seconds += s.time; meters += s.time / pace * 1000; }
  }
  return { km: Math.round(meters / 100) / 10, minutes: Math.round(seconds / 60) };
}
