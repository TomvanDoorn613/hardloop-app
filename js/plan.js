// Schema-generator. Deterministisch: dezelfde instellingen geven hetzelfde schema,
// zodat een schema op een ander apparaat opnieuw opgebouwd kan worden.

import { vdotFromRace, vdotFromEasyPace, trainingPaces, predictRaceTime, detrainingFactor, estimateMaxHr, heartRateZones, clampSpread } from './vdot.js';
import { addDays, weekday, mondayOf, daysBetween, todayStr, parseDate } from './dates.js';
import { builders, workoutTotals } from './workouts.js';
import { strengthSession, mobilitySession, absenceCircuit } from './extras.js';

export const GOALS = {
  '5k': { meters: 5000, label: '5 km', taper: 1, peak: 32, longCap: 14, longGoal: 10, minWeeks: 4 },
  '10k': { meters: 10000, label: '10 km', taper: 1, peak: 40, longCap: 18, longGoal: 14, minWeeks: 6 },
  '15k': { meters: 15000, label: '15 km', taper: 2, peak: 45, longCap: 20, longGoal: 17, minWeeks: 8 },
  'half': { meters: 21097.5, label: 'Halve marathon', taper: 2, peak: 50, longCap: 22, longGoal: 19, minWeeks: 8 },
  'marathon': { meters: 42195, label: 'Marathon', taper: 3, peak: 62, longCap: 32, longGoal: 30, minWeeks: 12 },
  'fit': { meters: 10000, label: 'Fitter en sneller worden', taper: 0, peak: 35, longCap: 16, longGoal: 12, minWeeks: 1 },
};

export const PHASES = {
  base: { label: 'Basis', color: '#22c55e', desc: 'Rustig volume opbouwen, korte versnellingen en speels snelheidswerk.' },
  build: { label: 'Opbouw', color: '#f59e0b', desc: 'Drempel- en intervaltrainingen worden belangrijker, het volume groeit.' },
  specific: { label: 'Specifiek', color: '#ef4444', desc: 'Trainen op wedstrijdtempo en de langste duurlopen.' },
  taper: { label: 'Taper', color: '#8b5cf6', desc: 'Minder volume, intensiteit behouden: fris aan de start.' },
};

export function defaultSettings() {
  const start = todayStr();
  return {
    version: 1,
    profile: { name: '', age: 25, heightCm: 180, weightKg: null, sex: 'm', experience: 'gemiddeld', maxHr: null, restHr: null, injuries: '' },
    fitness: { method: 'race', raceDistance: 5000, raceTime: 25 * 60, easyPace: 360, weeklyKm: 20, longestRunKm: 10 },
    goal: { key: '10k', targetTime: null, raceDate: addDays(mondayOf(start), 7 * 12 + 6), startDate: start, weeks: 12, useRaceDate: true, raceName: '', forceTargetPace: false },
    schedule: { runDays: [1, 3, 6], longRunDay: 6 },
    absences: [],
    overrides: {},
    paceSpread: 100, // gat tussen rustig en snel tempo, in % van standaard
    extras: { strengthPerWeek: 1, mobility: true },
    extraRaces: [],
    vdotAdjustments: [],
    autoPace: { enabled: true, since: null },
    garmin: { easyTarget: 'pace', pushExtras: false },
    prefs: { ambition: 'normaal', maxWeeklyKm: null, maxLongKm: null, quality: 'auto', recoveryEvery: 'auto' },
  };
}

/** Zet ontbrekende velden op hun standaardwaarde (bij oude of geïmporteerde data). */
export function normalizeSettings(s) {
  const d = defaultSettings();
  const out = { ...d, ...s };
  for (const k of ['profile', 'fitness', 'goal', 'schedule', 'extras', 'garmin', 'autoPace', 'prefs']) out[k] = { ...d[k], ...(s?.[k] || {}) };
  out.absences = Array.isArray(s?.absences) ? s.absences : [];
  out.extraRaces = Array.isArray(s?.extraRaces) ? s.extraRaces : [];
  out.vdotAdjustments = Array.isArray(s?.vdotAdjustments) ? s.vdotAdjustments : [];
  out.overrides = s?.overrides || {};
  out.paceSpread = clampSpread(s?.paceSpread);
  return out;
}

export function currentVdot(settings) {
  const f = settings.fitness;
  if (f.method === 'race' && f.raceDistance && f.raceTime) return vdotFromRace(f.raceDistance, f.raceTime);
  if (f.method === 'easy' && f.easyPace) return vdotFromEasyPace(f.easyPace, clampSpread(settings.paceSpread));
  return 40;
}

function gainModel(experience) {
  if (experience === 'beginner') return { perWeek: 0.45, cap: 6, growth: 1.07, cycle: 3 };
  if (experience === 'gevorderd') return { perWeek: 0.18, cap: 2.5, growth: 1.10, cycle: 4 };
  return { perWeek: 0.3, cap: 4, growth: 1.08, cycle: 4 };
}

function returnFactor(daysOff) {
  if (daysOff <= 5) return 0.9;
  if (daysOff <= 9) return 0.8;
  if (daysOff <= 16) return 0.65;
  if (daysOff <= 23) return 0.55;
  return 0.45;
}

const round05 = (x) => Math.round(x * 2) / 2;
export const HARD = new Set(['intervals', 'threshold', 'racepace', 'reps', 'fartlek', 'sharpener', 'race']);

/**
 * Kies dagen voor kwaliteitstrainingen: nooit direct naast de duurloop of een andere
 * zware training (ook niet over de weekgrens heen), en zo ver mogelijk uit elkaar.
 * hardBefore: dagindexen (< 0) van zware trainingen uit de vorige week.
 */
export function assignRoles(days, longDay, nQuality, hardBefore = []) {
  const roles = {};
  if (!days.length) return roles;
  let long = days.includes(longDay) ? longDay : null;
  if (long === null) {
    // dag die het verst van andere zware trainingen ligt, liefst in het weekend
    const avoid = [...hardBefore, longDay + 7];
    const gapOf = (d) => Math.min(3, ...avoid.map((c) => Math.abs(c - d)));
    long = [...days].sort((a, b) => gapOf(b) - gapOf(a) || (b >= 5) - (a >= 5) || b - a)[0];
    if (gapOf(long) < 2) long = null; // geen ruimte voor een duurloop deze week
  }
  if (long !== null) roles[long] = 'long';
  const chosen = [...hardBefore, longDay + 7]; // ook de duurloop van volgende week
  if (long !== null) chosen.push(long);
  for (let q = 0; q < nQuality; q++) {
    let best = null, bestScore = -Infinity;
    for (const d of days) {
      if (roles[d]) continue;
      const gap = Math.min(...chosen.map((c) => Math.abs(c - d)));
      if (gap < 2) continue; // geen zware dagen achter elkaar
      let score = Math.min(gap, 3);
      if (d === long - 2) score -= 0.5; // liever niet vlak voor de duurloop
      if (score > bestScore) { bestScore = score; best = d; }
    }
    if (best === null) break;
    roles[best] = q === 0 ? 'q1' : 'q2';
    chosen.push(best);
  }
  for (const d of days) if (!roles[d]) roles[d] = 'easy';
  return roles;
}

export function generatePlan(rawSettings, opts = {}) {
  const settings = normalizeSettings(rawSettings);
  const { profile, fitness, goal, schedule } = settings;
  const G = GOALS[goal.key] || GOALS['10k'];
  const isRace = goal.key !== 'fit';
  const warnings = [];
  const gm = gainModel(profile.experience);
  // 40+ herstelt iets langzamer: elke 3e week een herstelweek
  const prefs = settings.prefs;
  const amb = { rustig: { vol: 0.85, growth: -0.02 }, normaal: { vol: 1, growth: 0 }, ambitieus: { vol: 1.15, growth: 0.02 } }[prefs.ambition] || { vol: 1, growth: 0 };
  gm.growth += amb.growth;
  const cycle = prefs.recoveryEvery !== 'auto' && Number(prefs.recoveryEvery) >= 2 ? Number(prefs.recoveryEvery) : profile.age >= 40 ? 3 : gm.cycle;

  const startDate = goal.startDate || todayStr();
  const weekStart = mondayOf(startDate);
  let endDate;
  if (isRace && goal.useRaceDate && goal.raceDate) endDate = goal.raceDate;
  else endDate = addDays(weekStart, 7 * Math.max(1, goal.weeks || 12) - 1);
  if (daysBetween(startDate, endDate) < 6) {
    return { error: 'De wedstrijddatum ligt te dichtbij of vóór de startdatum.' };
  }
  const raceDate = isRace ? endDate : null;
  const nWeeks = Math.floor(daysBetween(weekStart, mondayOf(endDate)) / 7) + 1;

  // Afwezigheden
  const absentDays = new Set();
  const limitedDays = new Map();
  for (const a of settings.absences) {
    if (!a.start || !a.end) continue;
    for (let d = a.start; d <= a.end; d = addDays(d, 1)) {
      if (a.type === 'limited') limitedDays.set(d, a); else absentDays.add(d);
    }
  }

  const vdot0 = currentVdot(settings);
  const spread = settings.paceSpread;
  const runDays = [...new Set(schedule.runDays)].sort((a, b) => a - b);
  const plannedRuns = Math.max(2, runDays.length);

  // Weekclassificatie
  const weeks = [];
  for (let w = 0; w < nWeeks; w++) {
    const ws = addDays(weekStart, w * 7);
    const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
    const inRange = days.filter((d) => d >= startDate && d <= endDate);
    const absent = inRange.filter((d) => absentDays.has(d));
    const limited = inRange.filter((d) => limitedDays.has(d) && !absentDays.has(d));
    const absence = settings.absences.find((a) => a.start <= days[6] && a.end >= days[0]);
    let status = 'normal';
    if (inRange.length && absent.length >= Math.min(5, inRange.length)) status = 'absent';
    else if (limited.length + absent.length >= 4 && limited.length > 0) status = 'limited';
    else if (absent.length > 0) status = 'partial';
    weeks.push({ index: w, start: ws, end: days[6], days, inRange, absentList: absent, status, absence, notes: [], workouts: [] });
  }

  // Fasen: taper = laatste weken, rest verdeeld over de trainingsweken
  const taperWeeks = isRace ? Math.min(G.taper, Math.max(0, nWeeks - 2)) : 0;
  const trainIdx = weeks.filter((w, i) => i < nWeeks - taperWeeks && (w.status === 'normal' || w.status === 'partial')).map((w) => w.index);
  const M = trainIdx.length;
  const baseShare = M < 8 ? 0.25 : 0.4;
  const buildShare = M < 8 ? 0.65 : 0.75;
  for (const w of weeks) {
    if (w.index >= nWeeks - taperWeeks) { w.phase = 'taper'; continue; }
    const j = trainIdx.indexOf(w.index);
    let pos = j >= 0 ? j / Math.max(1, M) : (trainIdx.filter((t) => t < w.index).length) / Math.max(1, M);
    w.phase = pos < baseShare ? 'base' : pos < buildShare ? 'build' : 'specific';
  }
  if (isRace && M < G.minWeeks) {
    warnings.push(`Je hebt ${M} volwaardige trainingsweken. Voor een ${G.label.toLowerCase()} adviseren we er minimaal ${G.minWeeks}. Het schema werkt, maar wees voorzichtig met je doeltijd.`);
  }

  // Doel en verwachte vooruitgang
  const expectedGain = Math.min(gm.cap, gm.perWeek * M);
  let goalVdot = null;
  if (isRace && goal.targetTime) goalVdot = vdotFromRace(G.meters, goal.targetTime);
  let improvement = goalVdot ? Math.max(0, Math.min(goalVdot - vdot0, expectedGain)) : expectedGain * 0.7;
  const finalVdot = vdot0 + improvement;
  let feasibility = null;
  if (goalVdot) {
    const gap = goalVdot - vdot0;
    if (gap <= expectedGain * 0.6) feasibility = { level: 'goed', text: 'Je doel is goed haalbaar.' };
    else if (gap <= expectedGain) feasibility = { level: 'uitdagend', text: 'Je doel is uitdagend maar realistisch als je de trainingen goed volgt.' };
    else if (gap <= expectedGain + 1.5) feasibility = { level: 'ambitieus', text: 'Je doel is erg ambitieus voor deze periode. Het kan, maar alles moet meezitten.' };
    else {
      feasibility = { level: 'onrealistisch', text: 'Je doel lijkt niet haalbaar in deze periode. De wedstrijdtempo-trainingen gebruiken daarom een realistischer tempo.' };
      warnings.push(`Je doeltijd vraagt een VDOT van ${goalVdot.toFixed(1)}, je zit nu op ${vdot0.toFixed(1)}. In ${M} weken is ongeveer +${expectedGain.toFixed(1)} haalbaar.`);
    }
  }
  let racePaceSec;
  if (isRace) {
    if (goalVdot && (feasibility.level !== 'onrealistisch' || goal.forceTargetPace)) racePaceSec = goal.targetTime / (G.meters / 1000);
    else racePaceSec = predictRaceTime(Math.min(goalVdot || 99, finalVdot + 0.5), G.meters) / (G.meters / 1000);
  }

  // Piekvolume
  const expMul = profile.experience === 'beginner' ? 0.75 : profile.experience === 'gevorderd' ? 1.3 : 1;
  const startVol = Math.max(8, Number(fitness.weeklyKm) || 15);
  let peakVol = Math.max(startVol, Math.min(G.peak * expMul * amb.vol * (plannedRuns >= 5 ? 1.1 : plannedRuns <= 3 ? 0.85 : 1), startVol * 2.2));
  if (Number(prefs.maxWeeklyKm) > 0) peakVol = Math.min(peakVol, Number(prefs.maxWeeklyKm));
  const longCap = Math.min(G.longCap * (profile.experience === 'gevorderd' && goal.key === 'marathon' ? 1.05 : 1), Number(prefs.maxLongKm) > 0 ? Number(prefs.maxLongKm) : 99);
  if (goal.key === 'marathon' && startVol < 20) warnings.push('Je huidige weekvolume is laag voor een marathon. Bouw rustig op en luister goed naar je lichaam.');
  if (plannedRuns < 3 && (goal.key === 'half' || goal.key === 'marathon')) warnings.push('Met minder dan 3 loopdagen per week is een (halve) marathon zwaar. Overweeg een extra dag.');

  // Volume, tempo's en trainingen per week
  const st = {
    cur: startVol, base: startVol, streak: 0, daysOff: 0, vdotFactor: 1, vdotLossStep: 0,
    lastLong: Math.max(4, Math.min(Number(fitness.longestRunKm) || startVol * 0.35, startVol * 0.5 + 2)), returnWeeks: 0, trained: 0, peakReached: startVol,
  };
  const ctxBase = { experience: profile.experience, goalKey: goal.key };
  let taperCount = 0;
  let firstTrainingWeek = true;

  for (const w of weeks) {
    const prevAbsentDays = st.daysOff;
    if (opts.reanchor && w.start <= opts.reanchor.fromDate && w.end >= opts.reanchor.fromDate) {
      if (opts.reanchor.vol) { st.cur = opts.reanchor.vol; st.base = Math.max(opts.reanchor.vol, st.base * 0.9); }
      if (opts.reanchor.longKm) st.lastLong = opts.reanchor.longKm;
    }

    const progressOverall = M > 1 ? Math.min(1, st.trained / (M - 1)) : 1;
    let vdotW = (vdot0 + improvement * progressOverall);
    if (opts.reanchor?.vdot && w.end >= opts.reanchor.fromDate) vdotW = Math.max(vdotW, opts.reanchor.vdot);
    for (const adj of settings.vdotAdjustments) if (adj.date <= w.end) vdotW += Number(adj.delta) || 0;

    if (w.status === 'absent') {
      st.daysOff += w.absentList.length + (7 - w.inRange.length === 0 ? 0 : 0);
      st.streak = 0;
      w.plannedKm = 0;
      w.vdot = vdotW * st.vdotFactor;
      w.notes.push(`Afwezig${w.absence?.label ? `: ${w.absence.label}` : ''}. Geen looptrainingen gepland.`);
      if (w.absence?.crossTraining) w.notes.push('Probeer waar mogelijk kracht- of conditietraining te doen, dan blijft je conditie beter behouden.');
      continue;
    }

    // Terugkeer na afwezigheid
    let returning = false;
    if (st.daysOff > 0 || (w.status === 'partial' && w.absentList.length >= 3 && weeks[w.index - 1]?.status !== 'absent')) {
      const off = st.daysOff + (w.status === 'partial' ? w.absentList.length : 0);
      if (off > 5) {
        returning = true;
        const df = detrainingFactor(off, !!w.absence?.crossTraining || !!weeks[w.index - 1]?.absence?.crossTraining);
        st.vdotFactor = Math.min(st.vdotFactor, df);
        st.vdotLossStep = (1 - st.vdotFactor) / 3;
        st.cur = Math.max(6, st.base * returnFactor(off));
        st.lastLong = Math.max(4, st.lastLong * returnFactor(off));
        st.returnWeeks = off > 10 ? 2 : 1;
        st.streak = 0;
        w.notes.push(`Terugkeer na ${off} dagen zonder lopen: volume omlaag naar ${Math.round(returnFactor(off) * 100)}% en voorlopig geen zware trainingen.${df < 1 ? ` Tempo's zijn ${((1 - df) * 100).toFixed(1)}% rustiger.` : ''}`);
      }
      st.daysOff = 0;
    }

    const P = trainingPaces(vdotW * st.vdotFactor, spread);
    P.race = isRace ? { fast: racePaceSec - 2, slow: racePaceSec + 2 } : P.tenK;
    w.vdot = vdotW * st.vdotFactor;
    w.paces = P;

    // Weekvolume
    let kind = 'build';
    const nextWeek = weeks[w.index + 1];
    if (w.status === 'limited') kind = 'limited';
    else if (w.phase === 'taper') kind = 'taper';
    else if (returning) kind = 'return';
    else if (st.returnWeeks > 0) kind = 'rebuild';
    else if (!firstTrainingWeek && st.streak >= cycle - 1 && nextWeek?.status !== 'absent') kind = 'recovery';

    let vol;
    if (kind === 'return') vol = st.cur;
    else if (kind === 'limited') vol = 0;
    else if (kind === 'taper') {
      const factors = { 1: [0.6], 2: [0.75, 0.5], 3: [0.8, 0.65, 0.45] }[taperWeeks] || [0.6];
      vol = st.peakReached * factors[taperCount++];
    } else if (kind === 'recovery') {
      vol = st.cur * 0.75; st.streak = 0;
    } else {
      if (!firstTrainingWeek) {
        if (st.cur < st.base) st.cur = Math.min(st.base, st.cur * 1.15);
        else st.cur = Math.min(peakVol, st.cur * gm.growth);
      }
      st.base = Math.max(st.base, st.cur);
      vol = st.cur;
      st.streak++;
    }
    if (Number(prefs.maxWeeklyKm) > 0 && vol > Number(prefs.maxWeeklyKm)) vol = Number(prefs.maxWeeklyKm);
    if (kind === 'rebuild') st.returnWeeks--;
    if (returning) { st.returnWeeks--; }
    firstTrainingWeek = false;

    // Beschikbare dagen
    let days = runDays.map((d) => w.days[d]).filter((d) => d >= startDate && d <= endDate && !absentDays.has(d));
    if (raceDate && w.end >= raceDate) {
      days = days.filter((d) => d < addDays(raceDate, -1) && d !== raceDate);
    }
    const lostToStart = runDays.map((d) => w.days[d]).filter((d) => d < startDate).length;
    if (lostToStart > 0 && w.status !== 'partial') vol = vol * Math.max(0.4, (plannedRuns - lostToStart) / plannedRuns);
    if (w.status === 'partial') {
      const available = days.length;
      vol = vol * Math.min(1, available / plannedRuns + 0.1);
      w.notes.push(`Je bent ${w.absentList.length} dag(en) afwezig deze week. De trainingen zijn over de overige dagen verdeeld.`);
    }

    const ctx = { ...ctxBase, progress: progressOverall, levelShift: kind === 'recovery' ? -1 : 0 };
    const ctxQ = ctx;

    // Beperkte week: alleen flexibele rustige loopjes
    if (kind === 'limited') {
      const ab = w.absence || {};
      const n = Math.max(0, Math.min(Number(ab.runsPossible ?? 2), 4));
      const free = w.inRange.filter((d) => !absentDays.has(d));
      const spaced = [];
      for (let i = 0; i < n && free.length; i++) spaced.push(free[Math.min(free.length - 1, Math.round((i + 0.5) * free.length / n - 0.5))]);
      const distKm = round05(Math.max(3, Math.min(8, st.cur / plannedRuns)));
      for (const d of [...new Set(spaced)]) pushWorkout(w, d, builders.limited(ctx, P, distKm));
      w.notes.push(`Beperkte week${ab.label ? ` (${ab.label})` : ''}: ${n}× een korte rustige loop wanneer het uitkomt.`);
      st.daysOff += Math.max(0, 7 - n * 2);
      finalizeWeek(w);
      continue;
    }

    // Aantal kwaliteitstrainingen
    let nQ = 0;
    const nRuns = days.length;
    if (kind === 'return' || returning) nQ = 0;
    else if (kind === 'recovery') nQ = nRuns >= 4 ? 1 : 0;
    else if (kind === 'taper') nQ = 1;
    else if (w.phase === 'base') nQ = profile.experience === 'beginner' || nRuns <= 3 ? 1 : 1;
    else nQ = nRuns >= 4 && profile.experience !== 'beginner' ? 2 : 1;
    if (prefs.quality !== 'auto' && kind === 'build' && !returning) nQ = Math.min(Number(prefs.quality), Math.max(0, nRuns - 1));
    if (kind === 'rebuild') nQ = Math.min(nQ, 1);
    if (nQ >= 2 && vol < 30 && prefs.quality === 'auto') nQ = 1; // twee kwaliteitstrainingen pas bij voldoende volume
    if (nRuns <= 1) nQ = 0;

    const prevWeek = weeks[w.index - 1];
    const hardBefore = (prevWeek?.workouts || []).filter((x) => HARD.has(x.type) || x.type === 'long').map((x) => weekday(x.date) - 7);
    const roles = assignRoles(days.map((d) => weekday(d)), schedule.longRunDay, nQ, hardBefore);

    // Race-week
    const isRaceWeek = raceDate && w.end >= raceDate;
    if (isRaceWeek) {
      const before = days.filter((d) => d < raceDate);
      const sharpDay = before.find((d) => daysBetween(d, raceDate) >= 3 && daysBetween(d, raceDate) <= 5) || before[0];
      for (const d of before) {
        if (d === sharpDay && G.meters >= 5000) pushWorkout(w, d, builders.sharpener(ctx, P));
        else pushWorkout(w, d, daysBetween(d, raceDate) <= 3 ? builders.strides(ctx, P, round05(Math.max(3, Math.min(6, vol / 5)))) : builders.easy(ctx, P, round05(Math.max(3, Math.min(8, vol / 4)))));
      }
      pushWorkout(w, raceDate, builders.race(ctx, P, G.meters, goal.raceName || G.label));
      w.notes.push('Wedstrijdweek: weinig volume, een korte scherpe training en veel rust. Slaap goed!');
      w.kind = 'race';
      finalizeWeek(w);
      continue;
    }

    // Lange duurloop
    const longShare = nRuns <= 2 ? 0.45 : nRuns === 3 ? 0.38 : nRuns === 4 ? 0.32 : 0.28;
    let longKm = Math.max(vol * longShare, vol / Math.max(1, nRuns) * 1.4);
    if (kind === 'build' && w.phase !== 'base' && st.lastLong < G.longGoal) longKm = Math.max(longKm, st.lastLong + 1.5);
    if (kind === 'build' || kind === 'rebuild') longKm = Math.min(longKm, st.lastLong + 2);
    if (kind === 'recovery' || kind === 'taper') longKm = Math.min(longKm, st.lastLong * 0.8);
    longKm = round05(Math.max(4, Math.min(longCap, longKm)));
    if (kind === 'build' || kind === 'rebuild' || kind === 'return') st.lastLong = longKm;

    let longVariant = 'easy';
    if (kind === 'build' || kind === 'taper') {
      if (goal.key === 'marathon' && w.phase === 'specific' && w.index % 2 === 0) longVariant = 'marathon';
      else if ((goal.key === 'half' || goal.key === 'marathon' || goal.key === '15k') && (w.phase === 'specific' || w.phase === 'build') && w.index % 3 === 1) longVariant = 'fastFinish';
      else if ((goal.key === '10k' || goal.key === 'fit') && w.phase === 'specific' && w.index % 3 === 2) longVariant = 'fastFinish';
    }
    if (kind === 'taper' && taperCount === taperWeeks) longVariant = 'easy';

    // Kwaliteit kiezen per fase
    const shortGoal = ['5k', '10k', 'fit'].includes(goal.key);
    const maxQ = Math.max(6.5, vol * (nQ >= 2 ? 0.3 : 0.38) * (w.phase === 'specific' && !shortGoal ? 1.15 : 1));
    function quality(slot) {
      // kies het hoogste niveau dat past binnen het weekvolume
      let wo = null;
      for (let shift = 0; shift >= -4; shift--) {
        wo = qualityAt(slot, shift);
        if (workoutTotals(wo.steps).km <= maxQ) break;
      }
      return wo;
    }
    function qualityAt(slot, shift) {
      const ctx = { ...ctxQ, levelShift: (ctxQ.levelShift || 0) + shift };
      if (kind === 'recovery') return builders.strides(ctx, P, round05(Math.max(4, vol / nRuns)));
      if (kind === 'taper') return slot === 'q1' ? builders.racePace({ ...ctx, progress: 0, levelShift: 0 }, P) : builders.strides(ctx, P, 5);
      if (w.phase === 'base') {
        if (slot === 'q1') return shortGoal && w.index % 2 === 1 ? builders.reps(ctx, P) : builders.fartlek(ctx, P);
        return builders.strides(ctx, P, round05(Math.max(4, vol / nRuns)));
      }
      if (w.phase === 'build') {
        if (slot === 'q1') return shortGoal ? builders.intervals(ctx, P) : builders.threshold(ctx, P);
        return shortGoal ? builders.threshold(ctx, P) : (w.index % 2 ? builders.intervals(ctx, P) : builders.fartlek(ctx, P));
      }
      // specific
      if (slot === 'q1') return builders.racePace(ctx, P);
      return goal.key === '5k' ? builders.intervals(ctx, P) : builders.threshold(ctx, P);
    }

    const plan = [];
    let used = 0;
    for (const d of days) {
      const role = roles[weekday(d)];
      if (role === 'long') {
        const wo = builders.long(ctx, P, longKm, longVariant);
        plan.push([d, wo]); used += workoutTotals(wo.steps).km;
      } else if (role === 'q1' || role === 'q2') {
        const wo = quality(role);
        plan.push([d, wo]); used += workoutTotals(wo.steps).km;
      } else plan.push([d, null]);
    }
    const easyDays = plan.filter(([, wo]) => !wo);
    const minEasy = profile.experience === 'beginner' ? 3 : 4;
    const easyCap = profile.experience === 'gevorderd' ? 18 : profile.experience === 'beginner' ? 12 : 15;
    const perEasy = easyDays.length ? round05(Math.max(minEasy, Math.min(longKm * 0.8, easyCap, (vol - used) / easyDays.length))) : 0;
    let stridesAdded = nQ === 0 && !returning ? 0 : 1;
    for (const item of plan) {
      if (item[1]) continue;
      if (returning || kind === 'return') {
        item[1] = stridesAdded === 0 && st.returnWeeks <= 0 ? builders.strides(ctx, P, perEasy) : builders.easy(ctx, P, perEasy);
        stridesAdded++;
      } else if (nQ === 0 && stridesAdded === 0 && easyDays.length > 1) {
        item[1] = builders.strides(ctx, P, perEasy); stridesAdded++;
      } else if (nRuns >= 6 && item === easyDays[easyDays.length - 1]) {
        item[1] = builders.recovery(ctx, P, round05(Math.max(3, perEasy * 0.7)));
      } else item[1] = builders.easy(ctx, P, perEasy);
    }
    for (const [d, wo] of plan) pushWorkout(w, d, wo);

    w.kind = kind === 'rebuild' ? 'build' : (returning ? 'return' : kind);
    if (w.kind === 'recovery') w.notes.push('Herstelweek: minder volume, zodat je lichaam de training van de afgelopen weken kan verwerken.');
    if (nextWeek?.status === 'absent') w.notes.push('Volgende week ben je afwezig. Deze week is daarom gewoon een normale trainingsweek; de afwezigheid geldt als rust.');
    finalizeWeek(w);
    if (w.kind !== 'recovery' && w.kind !== 'taper') st.peakReached = Math.max(st.peakReached, w.plannedKm);
    st.trained++;
    if (st.vdotFactor < 1) st.vdotFactor = Math.min(1, st.vdotFactor + st.vdotLossStep);
    void prevAbsentDays;
    // afwezigheid die aan het eind van de week begint telt mee voor de volgende week
    let trailing = 0;
    for (let i = 6; i >= 0 && absentDays.has(w.days[i]); i--) trailing++;
    if (w.status === 'partial') st.daysOff += trailing;
  }

  // Wedstrijd altijd inplannen, ook als de wedstrijdweek (deels) afwezig of beperkt is
  if (raceDate && !absentDays.has(raceDate)) {
    const rw = weeks.find((w) => raceDate >= w.start && raceDate <= w.end);
    if (rw && !rw.workouts.some((x) => x.type === 'race')) {
      rw.workouts = rw.workouts.filter((x) => x.date < addDays(raceDate, -1));
      const P = trainingPaces(rw.vdot || vdot0, spread);
      P.race = { fast: racePaceSec - 2, slow: racePaceSec + 2 };
      pushWorkout(rw, raceDate, builders.race({ ...ctxBase }, P, G.meters, goal.raceName || G.label));
      rw.kind = 'race';
      rw.notes.push('Je wedstrijd valt vlak na een periode met weinig of geen training. Begin rustig en loop op gevoel.');
      finalizeWeek(rw);
    }
  }

  // Tussendoorwedstrijden (oefenwedstrijden)
  for (const xr of settings.extraRaces) {
    if (!xr.date || !xr.distance || xr.date < startDate || xr.date > endDate || absentDays.has(xr.date)) continue;
    if (raceDate && xr.date === raceDate) continue;
    const rw = weeks.find((w) => xr.date >= w.start && xr.date <= w.end);
    if (!rw) continue;
    const vd = rw.vdot || vdot0;
    const P = rw.paces ? { ...rw.paces } : trainingPaces(vd, spread);
    const pace = xr.targetTime ? xr.targetTime / (xr.distance / 1000) : predictRaceTime(vd, xr.distance) / (xr.distance / 1000);
    P.race = { fast: pace - 2, slow: pace + 2 };
    // dag ervoor rust, rondom geen zware trainingen
    rw.workouts = rw.workouts.filter((x) => x.date !== xr.date && x.date !== addDays(xr.date, -1));
    for (const w2 of weeks) {
      w2.workouts = w2.workouts.map((x) => {
        const gap = daysBetween(xr.date, x.date);
        if (gap >= -2 && gap <= 2 && (HARD.has(x.type) || x.type === 'long') && x.type !== 'race') {
          const nb = builders.easy({ ...ctxBase }, w2.paces || P, round05(Math.max(3, Math.min(8, x.km * 0.6))));
          const t = workoutTotals(nb.steps);
          return { ...x, ...nb, km: t.km, minutes: t.minutes, notes: nb.notes + ' (Aangepast vanwege je oefenwedstrijd.)' };
        }
        return x;
      });
    }
    const label = xr.name || `Oefenwedstrijd ${+(xr.distance / 1000).toFixed(1)} km`;
    pushWorkout(rw, xr.date, { ...builders.race({ ...ctxBase }, P, xr.distance, label), tuneUp: true, notes: 'Oefenwedstrijd: goede test van je vorm. Na afloop past de app je tempo\'s aan op je tijd als je dat wilt.' });
    rw.notes.push(`Oefenwedstrijd op ${xr.date}: trainingen eromheen zijn lichter gemaakt.`);
    for (const w2 of weeks) finalizeWeek(w2);
  }

  applyOverrides(weeks, settings.overrides, ctxBase, spread);
  placeExtras(weeks, settings, { startDate, endDate, absentDays, raceDate });

  const maxHr = profile.maxHr || estimateMaxHr(profile.age);
  const summary = {
    vdot: vdot0,
    finalVdot,
    goalVdot,
    feasibility,
    goal: G,
    goalKey: goal.key,
    isRace,
    raceDate,
    startDate,
    endDate,
    nWeeks,
    trainingWeeks: M,
    peakVol: Math.max(...weeks.map((w) => w.plannedKm || 0)),
    racePace: racePaceSec,
    predictedNow: predictRaceTime(vdot0, G.meters),
    predictedRace: predictRaceTime(finalVdot, G.meters),
    paces: trainingPaces(vdot0, spread),
    maxHr,
    hrZones: heartRateZones(maxHr, profile.restHr),
    cadence: cadenceAdvice(profile.heightCm),
    totalKm: Math.round(weeks.reduce((a, w) => a + (w.plannedKm || 0), 0)),
  };
  if (profile.injuries) warnings.push(`Je gaf aan: "${profile.injuries}". Bouw voorzichtig op en stop bij pijn. Twijfel je, overleg dan met een fysiotherapeut.`);

  return { generatedAt: new Date().toISOString(), weeks: weeks.map(stripWeek), warnings, summary };
}

function pushWorkout(week, date, wo) {
  const t = workoutTotals(wo.steps);
  week.workouts.push({ id: `d${date}`, origDate: date, date, ...wo, km: t.km, minutes: t.minutes, phase: week.phase, weekIndex: week.index });
}

function finalizeWeek(w) {
  w.workouts.sort((a, b) => (a.date < b.date ? -1 : 1));
  w.plannedKm = Math.round(w.workouts.reduce((a, x) => a + x.km, 0) * 10) / 10;
}

function applyOverrides(weeks, overrides, ctxBase = {}, spread = 100) {
  const all = weeks.flatMap((w) => w.workouts);
  for (let i = 0; i < all.length; i++) {
    const wo = all[i];
    const o = overrides[wo.id];
    if (!o) continue;
    if (o.lighter && wo.type !== 'race') {
      // lichtere variant: rustige loop van ongeveer 70% van de afstand
      const P = weeks[wo.weekIndex]?.paces || trainingPaces(weeks[wo.weekIndex]?.vdot || 40, spread);
      const nb = builders.easy(ctxBase, P, round05(Math.max(3, wo.km * 0.7)));
      const t = workoutTotals(nb.steps);
      Object.assign(wo, nb, { km: t.km, minutes: t.minutes, lighter: true, title: `${nb.title} (lichter)`, notes: 'Lichtere versie omdat je je niet fit voelde. Luister naar je lichaam; morgen weer een dag.' });
    }
    if (o.removed) wo.removed = true;
    if (o.date) wo.date = o.date;
    if (o.note) wo.userNote = o.note;
  }
  // verplaatste trainingen in de juiste week zetten
  for (const w of weeks) w.workouts = [];
  for (const wo of all) {
    const wk = weeks.find((w) => wo.date >= w.start && wo.date <= w.end) || weeks[wo.weekIndex];
    wo.weekNr = wk.index + 1;
    wk.workouts.push(wo);
  }
  for (const w of weeks) {
    w.workouts.sort((a, b) => (a.date < b.date ? -1 : 1));
    w.plannedKm = Math.round(w.workouts.filter((x) => !x.removed).reduce((a, x) => a + x.km, 0) * 10) / 10;
  }
}

function placeExtras(weeks, settings, { startDate, endDate, absentDays, raceDate }) {
  const per = Math.max(0, Math.min(3, Number(settings.extras.strengthPerWeek) || 0));
  const exp = settings.profile.experience;
  let variant = 0;
  for (const w of weeks) {
    w.extras = [];
    const days = Array.from({ length: 7 }, (_, i) => addDays(w.start, i)).filter((d) => d >= startDate && d <= endDate);
    const runs = w.workouts.filter((x) => !x.removed);
    const byDate = Object.fromEntries(runs.map((x) => [x.date, x]));
    const isHardDay = (d) => byDate[d] && (HARD.has(byDate[d].type) || byDate[d].type === 'long');
    const nearRace = (d) => [1, 2].some((k) => byDate[addDays(d, k)]?.type === 'race');
    if (w.status === 'absent') {
      if (per > 0) {
        const mid = days.filter((d) => absentDays.has(d));
        if (mid.length) w.extras.push({ ...absenceCircuit(), date: mid[Math.floor(mid.length / 2)], optional: true });
      }
    } else if (per > 0 && w.kind !== 'race') {
      let n = per;
      if (w.kind === 'recovery' || w.kind === 'return' || w.kind === 'limited') n = Math.min(n, 1);
      if (w.kind === 'taper') n = w.end >= addDays(raceDate || endDate, -9) ? 0 : 1;
      const free = days.filter((d) => !absentDays.has(d));
      // score: geen loopdag > na rustige loop; nooit de dag vóór een zware training
      const cand = free.filter((d) => !isHardDay(addDays(d, 1)) && !isHardDay(d) && !nearRace(d))
        .map((d) => ({ d, score: (byDate[d] ? 1 : 2) }))
        .sort((a, b) => b.score - a.score || (a.d < b.d ? -1 : 1));
      const chosen = [];
      for (const c of cand) {
        if (chosen.length >= n) break;
        if (chosen.some((x) => Math.abs(daysBetween(x, c.d)) < 2)) continue;
        chosen.push(c.d);
      }
      for (const d of chosen.sort()) {
        w.extras.push({ ...strengthSession(w.kind === 'taper' ? 'taper' : w.phase === 'taper' ? 'build' : w.phase, exp, variant++), date: d, afterRun: !!byDate[d] });
      }
    }
    if (settings.extras.mobility && w.status !== 'absent' && w.kind !== 'race') {
      const lr = runs.find((x) => x.type === 'long') || runs.filter((x) => x.type !== 'race').at(-1);
      if (lr) w.extras.push({ ...mobilitySession(), date: lr.date, afterRun: true });
    }
    w.extras = w.extras.map((x) => ({ ...x, id: `x${x.date}-${x.type}` }));
    w.extras.sort((a, b) => (a.date < b.date ? -1 : 1));
  }
}

function stripWeek(w) {
  const { days, inRange, absentList, ...rest } = w;
  return { ...rest, absentDays: absentList.length };
}

function cadenceAdvice(heightCm) {
  // Langere lopers hebben doorgaans een iets lagere natuurlijke cadans.
  const h = Number(heightCm) || 178;
  const base = Math.round(180 - (h - 170) * 0.4);
  return { easy: `${base - 8}-${base - 2}`, fast: `${base}-${base + 8}`, strideEasyM: Math.round(h * 0.0065 * 100) / 100 };
}

// ---------- Hulpjes voor de app ----------

export function allWorkouts(plan) {
  return plan.weeks.flatMap((w) => w.workouts).filter((w) => !w.removed);
}

export function findWeekForDate(plan, date) {
  return plan.weeks.find((w) => date >= w.start && date <= w.end);
}

export { parseDate };
