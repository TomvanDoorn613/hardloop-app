import { generatePlan, defaultSettings } from '../js/plan.js';
import { analyze, stats, runVdot, autoPaceDelta, fastEdgePace } from '../js/adapt.js';
import { addDays } from '../js/dates.js';
let fails = 0; const check = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) fails++; };
const s = defaultSettings();
s.fitness = { method: 'race', raceDistance: 5000, raceTime: 25 * 60, weeklyKm: 20, longestRunKm: 8 };
s.goal = { key: '10k', startDate: '2027-01-04', raceDate: '2027-03-21', useRaceDate: true };
s.schedule = { runDays: [1, 3, 6], longRunDay: 6 };
const plan = generatePlan(s);
const all = plan.weeks.flatMap(w => w.workouts);
const today = '2027-01-25';
const mk = (w, km, pace, extra = {}) => ({ activityId: 'a' + w.id, date: w.date, name: 'Run', km, seconds: km * pace, pace, avgHr: 150, ...extra });
// alles gedaan, rustige runs te snel
const st = { completed: {}, manualDone: {}, unplanned: [], feedback: {} };
for (const w of all.filter(w => w.date < today)) st.completed[w.id] = mk(w, w.km, 280, { avgHr: 172 });
let ins = analyze(plan, st, s, today);
console.log(ins.map(i => i.title));
check(ins.some(i => i.title.includes('te snel')), 'waarschuwt voor te snelle rustige lopen');
check(ins.some(i => i.title.includes('Alles gedaan')), 'complimenteert bij alles gedaan');
// snelle 5k parkrun
st.unplanned = [{ activityId: 'p1', date: '2027-01-23', name: 'Parkrun', km: 5, seconds: 21 * 60, pace: 252 }];
ins = analyze(plan, st, s, today);
const up = ins.find(i => i.action?.type === 'vdot' && i.action.delta > 0);
check(up && up.action.delta >= 1, 'stelt hogere VDOT voor na snelle parkrun: ' + up?.action.delta);
// gemist
const st2 = { completed: {}, manualDone: {}, unplanned: [], feedback: {} };
const early = all.filter(w => w.date < '2027-01-11');
for (const w of early) st2.completed[w.id] = mk(w, w.km, 380);
ins = analyze(plan, st2, s, today);
check(ins.some(i => i.action?.type === 'adjust'), 'stelt bijstellen voor na pauze');
// feedback zwaar
const st3 = { completed: {}, manualDone: {}, unplanned: [], feedback: {} };
for (const w of all.filter(w => w.date < today)) { st3.completed[w.id] = mk(w, w.km, 380); if (['fartlek','reps','intervals','threshold'].includes(w.type)) st3.feedback[w.id] = { feel: 'zwaar', rpe: 9 }; }
ins = analyze(plan, st3, s, today);
check(ins.some(i => i.action?.delta === -1), 'stelt rustiger tempo voor bij zware feedback');
const sts = stats(plan, st, today);
check(sts.compliance === 1 && sts.weekly.length === plan.weeks.length, 'statistieken kloppen');
check(sts.easyShare > 0.7 && sts.easyShare < 0.95, 'ongeveer 80/20 verdeling: ' + sts.easyShare.toFixed(2));
// VDOT-aanpassing werkt door in schema
const s2 = { ...s, vdotAdjustments: [{ date: '2027-02-01', delta: 2 }] };
const p2 = generatePlan(s2);
check(p2.weeks[5].vdot - plan.weeks[5].vdot > 1.9 && Math.abs(p2.weeks[1].vdot - plan.weeks[1].vdot) < 0.01, 'VDOT-aanpassing geldt vanaf datum');
// automatisch sneller bij structureel sneller lopen
const S = generatePlan(s).summary;
const past = all.filter((w) => w.date < today);
const run = (f, hr) => { const c = {}; for (const w of past) c[w.id] = mk(w, w.km, fastEdgePace(w) * f, { avgHr: hr(w) }); return { completed: c, manualDone: {}, unplanned: [], feedback: {} }; };
const isEasy = (w) => ['easy', 'long', 'strides', 'recovery'].includes(w.type);
const okHr = (w) => S.maxHr * (isEasy(w) ? 0.72 : 0.85);
const quick = run(0.97, okHr);
const N = (x) => ({ ...defaultSettings(), ...s, ...x });
const ad = autoPaceDelta(plan, quick, N(), today);
check(ad && ad.delta >= 0.5 && ad.delta <= 1.5, 'structureel 3% sneller geeft verhoging: ' + ad?.delta);
check(!autoPaceDelta(plan, run(1.02, okHr), N(), today), 'binnen het tempobereik: geen verhoging');
check(!autoPaceDelta(plan, run(0.97, (w) => S.maxHr * (isEasy(w) ? 0.86 : 0.9)), N(), today), 'rustige lopen te snel met hoge hartslag: geen verhoging');
check(!autoPaceDelta(plan, run(0.97, (w) => (isEasy(w) ? null : 150)), N(), today), 'zonder hartslag tellen rustige lopen niet mee');
const heavy = run(0.97, okHr); for (const w of past) heavy.feedback[w.id] = { feel: 'zwaar', rpe: 9 };
check(!autoPaceDelta(plan, heavy, N(), today), 'voelde te zwaar: geen verhoging');
check(!autoPaceDelta(plan, quick, N({ vdotAdjustments: [{ date: '2027-01-18', on: '2027-01-20', delta: 1 }] }), today), 'hooguit eens per 2 weken');
check(!autoPaceDelta(plan, quick, N({ autoPace: { enabled: true, since: '2027-01-24' } }), today), 'na ongedaan maken niet meteen opnieuw');
check(all.every((w) => fastEdgePace(w) > 0), 'elke training heeft een snelste tempo');
// namen van gewone trainingen tellen niet als wedstrijd
const named = (name, type) => runVdot({ km: 10, seconds: 3000, name, planned: type ? { type } : null }, 190);
for (const n of [...new Set(all.filter((w) => w.type !== 'race').map((w) => w.title)), 'W1 zo 27-12 Lange duurloop 12 km', 'Herstelloop', 'Rustige loop', 'Duurloop 14 km met 4 km marathontempo', 'Opscherpen voor de wedstrijd', '3 km op wedstrijdtempo', 'Avondloop'])
  check(!named(n), `geen wedstrijd: ${n}`);
for (const n of ['Zevenheuvelenloop', 'Dam tot Damloop', 'parkrun Kralingen', 'Halve marathon Egmond', 'Wedstrijd 10 km']) check(named(n)?.isRace, `wel een wedstrijd: ${n}`);
check(named('Lange duurloop', 'race')?.isRace, 'geplande wedstrijd telt altijd');
console.log(fails ? fails + ' FOUT' : 'Alles ok'); process.exit(fails ? 1 : 0);
