// Adaptieve coach: kijkt naar wat je echt gelopen hebt en hoe het voelde,
// en stelt aanpassingen voor (tempo's, volume, herplannen).

import { vdotFromRace, trainingPaces, formatPace } from './vdot.js';
import { addDays, daysBetween, prettyDate } from './dates.js';
import { HARD } from './plan.js';

const EASY_TYPES = new Set(['easy', 'recovery', 'long', 'strides']);

/** Alle gelopen runs (gekoppeld + los) met eventuele geplande training en feedback. */
export function collectRuns(plan, st) {
  const out = [];
  const all = plan ? plan.weeks.flatMap((w) => w.workouts) : [];
  for (const w of all) {
    const c = st.completed[w.id];
    if (c) out.push({ ...c, planned: w, feedback: st.feedback?.[w.id] });
  }
  for (const u of st.unplanned || []) out.push({ ...u, planned: null, feedback: st.feedback?.[`u${u.activityId}`] });
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

const RACE_NAME = /wedstrijd|race|parkrun|tijdrit|time ?trial|\bpr\b|halve|marathon|loop\b/i;
/** Namen van gewone trainingen, ook als er 'loop', 'wedstrijd' of 'marathon' in staat (Duurloop, Wedstrijdtempo, Opscherpen voor de wedstrijd). */
const TRAINING_NAME = /(duur|herstel|hard|ochtend|middag|avond|lunch|weekend)\s?loop|rustige?\b|tempo|interval|fartlek|drempel|snelheid|versnelling|opscherpen/i;

/** Schatting van VDOT uit één run: alleen bij wedstrijden of duidelijk voluit gelopen runs. */
export function runVdot(run, maxHr) {
  if (!run.km || run.km < 3 || !run.seconds) return null;
  const isRace = run.planned?.type === 'race' || (RACE_NAME.test(run.name || '') && !TRAINING_NAME.test(run.name || ''));
  const hardHr = run.avgHr && maxHr && run.avgHr >= maxHr * 0.88;
  if (!isRace && !hardHr) return null;
  const v = vdotFromRace(run.km * 1000, run.seconds);
  return isFinite(v) ? { vdot: v, isRace } : null;
}

/** Tempo (s/km) als je elke stap precies aan de snelle kant van het voorgeschreven bereik loopt. */
export function fastEdgePace(wo) {
  let km = 0, sec = 0;
  for (const s of flat(wo.steps)) {
    if (!s.pace) return null;
    if (s.dist) { km += s.dist / 1000; sec += s.dist / 1000 * s.pace.fast; } else { sec += s.time; km += s.time / s.pace.fast; }
  }
  return km > 0 ? sec / km : null;
}

/** Rustige loop die ook echt rustig was volgens de hartslag (onder ongeveer 79% van je maximum). */
const easyEffort = (r, maxHr) => !!(r.avgHr && maxHr && r.avgHr <= maxHr * 0.79);

/**
 * Loop je structureel sneller dan voorgeschreven, zonder dat het te zwaar is? Geeft dan de VDOT-verhoging terug.
 * Kijkt naar de laatste 5 geplande trainingen: minstens 4 moeten sneller zijn, waaronder een zware training.
 * Een te snelle rustige loop met hoge (of onbekende) hartslag telt niet: dat is te hard lopen, niet fitter zijn.
 */
export function autoPaceDelta(plan, st, settings, today) {
  if (!plan) return null;
  const race = plan.summary.raceDate;
  if (race && daysBetween(today, race) <= 10) return null;
  const last = [settings.autoPace?.since, ...settings.vdotAdjustments.map((a) => a.on || a.date)].filter(Boolean).sort().at(-1);
  if (last && daysBetween(last, today) < 14) return null;
  const maxHr = plan.summary.maxHr;
  const eligible = collectRuns(plan, st).filter((r) => r.planned && r.planned.type !== 'race' && !r.planned.lighter && r.pace
    && r.km >= r.planned.km * 0.8 && daysBetween(r.date, today) <= 28 && (!last || r.date > last));
  const runs = eligible.slice(-5);
  if (runs.length < 4) return null;
  // in een herstelweek zit soms geen zware training: neem dan de laatste zware erbij
  if (!runs.some((r) => HARD.has(r.planned.type))) runs.unshift(...eligible.filter((r) => HARD.has(r.planned.type)).slice(-1));
  const fast = runs.map((r) => {
    const edge = fastEdgePace(r.planned);
    const hard = HARD.has(r.planned.type);
    const fb = r.feedback || {};
    const tooHeavy = fb.feel === 'zwaar' || (fb.rpe || 0) >= 9;
    const effortOk = !tooHeavy && (hard ? !(r.avgHr && r.avgHr > maxHr * 0.92) : easyEffort(r, maxHr));
    return { hard, dev: edge ? 1 - r.pace / edge : 0, effortOk };
  }).filter((x) => x.effortOk && x.dev >= 0.01);
  if (fast.length < Math.max(4, runs.length - 1) || !fast.some((x) => x.hard)) return null;
  const devs = fast.map((x) => x.dev).sort((a, b) => a - b);
  const dev = devs[Math.floor((devs.length - 1) / 2)];
  const vdot = plan.weeks.find((w) => today >= w.start && today <= w.end)?.vdot || plan.summary.vdot;
  const delta = Math.round(Math.min(1.5, Math.max(0.5, dev * vdot * 0.9)) * 10) / 10;
  return { delta, count: fast.length, of: runs.length };
}

export function analyze(plan, st, settings, today) {
  if (!plan) return [];
  const out = [];
  const weeks = plan.weeks;
  const cur = weeks.find((w) => today >= w.start && today <= w.end);
  const curVdot = cur?.vdot || plan.summary.vdot;
  const P = trainingPaces(curVdot, settings.paceSpread);
  const maxHr = plan.summary.maxHr;
  const runs = collectRuns(plan, st);
  const all = weeks.flatMap((w) => w.workouts).filter((w) => !w.removed);
  const done = (w) => !!(st.completed[w.id] || st.manualDone[w.id]);
  const dismissed = st.dismissed || {};
  const push = (x) => { if (!dismissed[x.id]) out.push(x); };

  // 1. Vorm uit wedstrijden of voluit gelopen runs
  const recentHard = runs.filter((r) => daysBetween(r.date, today) <= 28).map((r) => ({ r, est: runVdot(r, maxHr) })).filter((x) => x.est);
  if (recentHard.length) {
    const best = recentHard.sort((a, b) => b.est.vdot - a.est.vdot)[0];
    const gap = best.est.vdot - curVdot;
    if (gap >= 1) {
      push({
        id: `vdot-up-${best.r.date}`, level: 'good', title: 'Je bent sneller dan je schema denkt 🚀',
        text: `Op ${prettyDate(best.r.date)} liep je ${best.r.km.toFixed(1)} km in een tempo van ${formatPace(best.r.pace)} /km. Dat past bij VDOT ${best.est.vdot.toFixed(1)}, je schema rekent nu met ${curVdot.toFixed(1)}.`,
        action: { type: 'vdot', delta: Math.round(Math.min(gap, 3) * 10) / 10, label: `Tempo's aanpassen (+${Math.min(gap, 3).toFixed(1)})` },
      });
    } else if (best.est.isRace && gap <= -2) {
      push({
        id: `vdot-down-${best.r.date}`, level: 'warn', title: 'Wedstrijd langzamer dan verwacht',
        text: `Je wedstrijd op ${prettyDate(best.r.date)} past bij VDOT ${best.est.vdot.toFixed(1)} (schema: ${curVdot.toFixed(1)}). Een slechte dag kan, maar als het vaker zo voelt kun je je tempo's iets rustiger zetten.`,
        action: { type: 'vdot', delta: Math.round(gap / 2 * 10) / 10, label: `Tempo's rustiger (${(gap / 2).toFixed(1)})` },
      });
    }
  }

  // 1b. Structureel sneller dan het schema
  const autoAdj = settings.vdotAdjustments.find((a) => a.auto && daysBetween(a.on, today) >= 0 && daysBetween(a.on, today) <= 7);
  if (autoAdj) {
    push({ id: `auto-${autoAdj.on}`, level: 'good', title: 'Je tempo\'s zijn automatisch sneller gezet 🚀', text: `${autoAdj.why} Je conditiescore (VDOT) ging daarom ${String(autoAdj.delta).replace('.', ',')} omhoog en alle komende tempo's zijn aangepast.`, action: { type: 'undoAuto', label: 'Ongedaan maken' } });
  } else if (settings.autoPace?.enabled === false) {
    const a = autoPaceDelta(plan, st, settings, today);
    if (a) push({ id: `steady-fast-${today}`, level: 'good', title: 'Je loopt steeds sneller dan je schema', text: `${a.count} van je laatste ${a.of} trainingen waren sneller dan voorgeschreven, zonder dat het te zwaar was.`, action: { type: 'vdot', delta: a.delta, label: `Tempo's aanpassen (+${String(a.delta).replace('.', ',')})` } });
  }

  // 2. Gevoel bij de laatste kwaliteitstrainingen
  const qual = runs.filter((r) => r.planned && HARD.has(r.planned.type) && r.planned.type !== 'race' && r.feedback).slice(-3);
  const tooHard = qual.filter((r) => r.feedback.feel === 'zwaar' || (r.feedback.rpe || 0) >= 9).length;
  const tooEasy = qual.filter((r) => r.feedback.feel === 'makkelijk' || ((r.feedback.rpe || 10) <= 5)).length;
  if (qual.length >= 2 && tooHard >= 2) {
    push({ id: `feel-hard-${qual.at(-1).date}`, level: 'warn', title: 'Zware trainingen voelen te zwaar', text: `${tooHard} van je laatste ${qual.length} zware trainingen voelden (te) zwaar. Je tempo's iets rustiger zetten voorkomt overbelasting.`, action: { type: 'vdot', delta: -1, label: "Tempo's iets rustiger (−1)" } });
  } else if (qual.length >= 2 && tooEasy >= 2 && !autoAdj) {
    push({ id: `feel-easy-${qual.at(-1).date}`, level: 'good', title: 'Zware trainingen gaan makkelijk', text: `${tooEasy} van je laatste ${qual.length} kwaliteitstrainingen voelden makkelijk. Je bent er klaar voor om iets sneller te trainen.`, action: { type: 'vdot', delta: 0.7, label: "Tempo's iets sneller (+0,7)" } });
  }

  // 3. Rustige runs te snel
  const easyRuns = runs.filter((r) => r.planned && EASY_TYPES.has(r.planned.type) && r.pace && daysBetween(r.date, today) <= 21);
  const tooFast = easyRuns.filter((r) => r.pace < P.easy.fast - 8 && !easyEffort(r, maxHr));
  if (easyRuns.length >= 3 && tooFast.length / easyRuns.length >= 0.5) {
    push({ id: `easy-fast-${tooFast.at(-1).date}`, level: 'warn', title: 'Rustige lopen gaan te snel', text: `${tooFast.length} van je ${easyRuns.length} rustige lopen waren sneller dan ${formatPace(P.easy.fast)} /km. Rustig lopen bouwt je basis op; te snel maakt je vooral moe voor de zware trainingen. Probeer ${formatPace(P.easy.slow)}–${formatPace(P.easy.fast)} /km.` });
  }

  // 4. Gemiste trainingen of onverwachte pauze
  const last14 = all.filter((w) => w.date < today && daysBetween(w.date, today) <= 14 && w.type !== 'race');
  const missed = last14.filter((w) => !done(w));
  const lastRun = runs.length ? runs.at(-1).date : null;
  const sinceRun = lastRun ? daysBetween(lastRun, today) : null;
  const planSince = lastRun ? all.filter((w) => w.date > lastRun && w.date < today).length : 0;
  const trackingActive = runs.length > 0 || Object.keys(st.manualDone || {}).length > 0;
  if (trackingActive && sinceRun !== null && sinceRun >= 8 && planSince >= 2) {
    push({ id: `gap-${lastRun}`, level: 'warn', title: `${sinceRun} dagen niet gelopen`, text: 'Was je ziek, geblesseerd of onverwacht weg? Stel het schema bij, dan bouw je weer rustig op in plaats van meteen op het oude niveau verder te gaan.', action: { type: 'adjust', label: 'Schema bijstellen' } });
  } else if (trackingActive && last14.length >= 4 && missed.length >= 3 && missed.length / last14.length >= 0.4) {
    push({ id: `missed-${missed.at(-1).date}`, level: 'warn', title: `${missed.length} trainingen gemist in 2 weken`, text: 'Geen probleem, het leven gaat voor. Laat de app het schema afstemmen op wat je echt gelopen hebt.', action: { type: 'adjust', label: 'Schema bijstellen' } });
  } else if (trackingActive && last14.length >= 4 && missed.length === 0) {
    push({ id: `streak-${today.slice(0, 7)}-${Math.floor(Number(today.slice(8)) / 7)}`, level: 'good', title: 'Alles gedaan de afgelopen 2 weken 💪', text: `${last14.length} van de ${last14.length} trainingen voltooid. Dit is waar je vooruitgang vandaan komt.` });
  }

  // 5. Te veel gelopen
  const wkAgo = addDays(today, -7);
  const actual7 = runs.filter((r) => r.date > wkAgo && r.date <= today).reduce((a, r) => a + r.km, 0);
  const planned7 = all.filter((w) => w.date > wkAgo && w.date <= today).reduce((a, w) => a + w.km, 0);
  if (planned7 > 0 && actual7 > planned7 * 1.3 && actual7 - planned7 > 10) {
    push({ id: `over-${today}`, level: 'warn', title: 'Meer gelopen dan gepland', text: `Afgelopen 7 dagen: ${actual7.toFixed(0)} km tegen ${planned7.toFixed(0)} km gepland. Te snel opbouwen is de grootste oorzaak van blessures. Houd de komende dagen rustig.` });
  }

  // 6. Terugblik op vorige week (maandag en dinsdag)
  const wd = (new Date(today + 'T12:00:00Z').getUTCDay() + 6) % 7;
  const prev = cur ? weeks[cur.index - 1] : null;
  if (prev && wd <= 1 && prev.workouts.length && trackingActive) {
    const pw = prev.workouts.filter((w) => !w.removed);
    const pd = pw.filter(done);
    const km = runs.filter((r) => r.date >= prev.start && r.date <= prev.end).reduce((a, r) => a + r.km, 0);
    const ratio = pw.length ? pd.length / pw.length : 0;
    push({
      id: `review-${prev.start}`, level: ratio >= 0.8 ? 'good' : 'info', title: `Vorige week: ${pd.length} van ${pw.length} trainingen`,
      text: `${km.toFixed(1).replace('.', ',')} km gelopen van ${String(prev.plannedKm).replace('.', ',')} km gepland. ${ratio >= 0.8 ? 'Sterk bezig!' : ratio >= 0.5 ? 'Prima, pak deze week de belangrijkste trainingen (de zware en de duurloop).' : 'Lastige week? Doe deze week vooral de duurloop en één zware training.'}${cur.kind === 'recovery' ? ' Deze week is een herstelweek.' : ''}`,
    });
  }

  // 7. Komende afwezigheid en wedstrijd
  for (const a of settings.absences) {
    const until = daysBetween(today, a.start);
    if (until >= 0 && until <= 7) push({ id: `abs-${a.start}`, level: 'info', title: `Over ${until} dag(en) afwezig${a.label ? `: ${a.label}` : ''}`, text: 'Tip: het krachtcircuit zonder materiaal staat in je schema voor die periode. Na terugkomst begint het schema rustig.' });
  }
  if (plan.summary.raceDate) {
    const until = daysBetween(today, plan.summary.raceDate);
    if (until >= 0 && until <= 6) {
      const long = plan.summary.goal.meters >= 21000;
      push({ id: `race-${plan.summary.raceDate}`, level: 'info', title: `Nog ${until} dag(en) tot je wedstrijd 🏁`, text: `Slaap goed, niets nieuws proberen (schoenen, eten). ${long ? 'Eet de laatste 2 dagen extra koolhydraten en oefen je drinkstrategie. ' : ''}Start rustig: eerste kilometer rond ${formatPace(plan.summary.racePace + 3)} /km.` });
    }
  }
  return out;
}

/** Trainingstrouw en totalen voor statistieken. */
export function stats(plan, st, today) {
  const all = plan.weeks.flatMap((w) => w.workouts).filter((w) => !w.removed);
  const past = all.filter((w) => w.date < today || (w.date === today && (st.completed[w.id] || st.manualDone[w.id])));
  const done = past.filter((w) => st.completed[w.id] || st.manualDone[w.id]);
  const runs = collectRuns(plan, st);
  const kmRun = runs.reduce((a, r) => a + r.km, 0) + past.filter((w) => !st.completed[w.id] && st.manualDone[w.id]).reduce((a, w) => a + w.km, 0);
  const secRun = runs.reduce((a, r) => a + (r.seconds || 0), 0);
  const weekly = plan.weeks.map((w) => {
    const actual = runs.filter((r) => r.date >= w.start && r.date <= w.end).reduce((a, r) => a + r.km, 0)
      + w.workouts.filter((x) => !st.completed[x.id] && st.manualDone[x.id]).reduce((a, x) => a + x.km, 0);
    return { index: w.index, start: w.start, planned: w.plannedKm, actual: Math.round(actual * 10) / 10, phase: w.phase, status: w.status, vdot: w.vdot, past: w.start <= today };
  });
  // intensiteitsverdeling van het schema (minuten)
  let easyMin = 0, hardMin = 0;
  for (const w of all) for (const s of flat(w.steps)) {
    const pace = s.pace ? (s.pace.fast + s.pace.slow) / 2 : 360;
    const min = (s.time || (s.dist / 1000) * pace) / 60;
    if (['easy', 'long', 'recovery'].includes(s.zone)) easyMin += min; else hardMin += min;
  }
  return {
    sessionsPlanned: past.length, sessionsDone: done.length,
    compliance: past.length ? done.length / past.length : null,
    km: kmRun, hours: secRun / 3600, runs: runs.length,
    longest: Math.max(0, ...runs.map((r) => r.km)),
    weekly, easyShare: easyMin / Math.max(1, easyMin + hardMin), allRuns: runs,
  };
}

function flat(steps) {
  const out = [];
  for (const s of steps) if (s.kind === 'repeat') for (let i = 0; i < s.reps; i++) out.push(...flat(s.steps)); else out.push(s);
  return out;
}
