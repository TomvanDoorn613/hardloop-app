import { generatePlan, defaultSettings } from '../js/plan.js';
import { compactDetail, matchLaps, reviewRun } from '../js/feedback.js';
import { collectRuns } from '../js/adapt.js';
import { flattenSteps } from '../js/workouts.js';
import { addDays } from '../js/dates.js';
let fails = 0; const check = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) fails++; };
const s = defaultSettings();
s.fitness = { method: 'race', raceDistance: 5000, raceTime: 25 * 60, weeklyKm: 30, longestRunKm: 10 };
s.goal = { key: '10k', startDate: '2027-01-04', raceDate: '2027-04-11', useRaceDate: true };
s.schedule = { runDays: [1, 3, 5, 6], longRunDay: 6 };
const plan = generatePlan(s);
const all = plan.weeks.flatMap((w) => w.workouts);
const maxHr = plan.summary.maxHr;
const mid = (p) => (p.fast + p.slow) / 2;
const CALM = ['easy', 'long', 'recovery'];

/** Nagemaakte run in de vorm van intervals.icu: segs = [{ m, pace, hr }] */
function record(id, wo, segs, extra = {}) {
  const time = [0], distance = [0], heartrate = [segs[0].hr], icu = [];
  let t = 0, d = 0;
  for (const g of segs) {
    const sec = Math.round(g.m / 1000 * g.pace);
    for (let i = 0; i < sec; i++) { t++; d += g.m / sec; time.push(t); distance.push(d); heartrate.push(g.hr); }
    icu.push({ distance: g.m, moving_time: sec, average_heartrate: g.hr });
  }
  const hr = extra.noHr ? null : segs.reduce((a, g) => a + g.hr * g.m, 0) / d;
  return {
    run: { activityId: id, date: wo?.date || '2027-02-01', name: 'Run', km: d / 1000, seconds: t, pace: t / d * 1000, avgHr: hr, ...extra },
    streams: [{ type: 'time', data: time }, { type: 'distance', data: distance }, { type: 'heartrate', data: heartrate }], laps: { icu_intervals: icu },
  };
}
const fromPlan = (wo, f) => flattenSteps(wo.steps).map((st, i) => {
  const base = mid(st.pace), work = !CALM.includes(st.zone), pace = f ? f(st, base, i, work) : base;
  return { m: st.dist || st.time / pace * 1000, pace, hr: Math.round(maxHr * (work ? 0.88 : 0.72)) };
});
function review(rec, wo, feedback, prior = []) {
  const st = { completed: {}, unplanned: [], feedback: {} };
  const details = {};
  for (const p of [...prior, { rec, wo, feedback }]) {
    if (p.wo) st.completed[p.wo.id] = p.rec.run; else st.unplanned.push(p.rec.run);
    if (p.feedback) st.feedback[p.wo.id] = p.feedback;
    if (!p.noDetail) details[p.rec.run.activityId] = { ...compactDetail(p.rec.streams, p.rec.laps), woId: p.wo?.id || null, steps: p.wo?.steps || null };
  }
  const runs = collectRuns(plan, st);
  return reviewRun(runs.find((r) => r.activityId === rec.run.activityId), { runs, details, maxHr });
}
const text = (r) => [r.title, ...r.lines.map((l) => `${l.label}: ${l.text}`), r.tip].join('\n');

const easy = all.find((w) => w.type === 'easy');
const quality = all.find((w) => ['intervals', 'threshold', 'racepace'].includes(w.type) && w.steps.some((x) => x.kind === 'repeat' && x.reps >= 3));
const nWork = flattenSteps(quality.steps).filter((x) => !CALM.includes(x.zone)).length;

// splits
const flatRun = record('f', easy, [{ m: 5400, pace: 360, hr: 140 }]);
const cd = compactDetail(flatRun.streams, flatRun.laps);
check(cd.splits.length === 6 && cd.splits.slice(0, 5).every((x) => Math.abs(x.s / x.m * 1000 - 360) < 1) && cd.splits[5].m < 500, 'kilometertijden en laatste stukje kloppen');
const paused = JSON.parse(JSON.stringify(flatRun.streams));
paused[0].data = paused[0].data.map((t, i) => (i > 1000 ? t + 300 : t));
check(compactDetail(paused, null).splits.every((x) => Math.abs(x.s / x.m * 1000 - 360) < 5), 'pauze telt niet mee in de kilometertijd');
check(compactDetail(undefined, undefined).splits.length === 0, 'zonder meetpunten geen fout');

// rustig
let r = review(record('1', easy, fromPlan(easy)), easy);
check(r.title === 'Lekker rustig gelopen' && !r.tip && /Precies goed/.test(text(r)), 'rustige loop op tempo: compliment zonder tip');
r = review(record('2', easy, fromPlan(easy, (st, b) => b * 0.85).map((g) => ({ ...g, hr: Math.round(maxHr * 0.87) }))), easy);
check(/te snel/.test(r.title) && r.tip, 'rustige loop te snel met hoge hartslag: tip');
r = review(record('3', easy, fromPlan(easy, (st, b) => b * 0.85)), easy);
check(!/te snel/.test(r.title) && !r.tip, 'sneller met rustige hartslag: geen waarschuwing');
r = review(record('4', easy, fromPlan(easy, (st, b) => b * 1.15), { noHr: true }), easy);
check(!r.tip && /mag altijd/.test(text(r)) && !/Hartslag:/.test(text(r)), 'langzamer zonder hartslag: geen kritiek');
r = review(record('5', easy, fromPlan(easy)), easy, { feel: 'zwaar' });
check(/Gevoel/.test(text(r)) && r.tip, 'rustig maar voelde zwaar: benoemd');

// blokken
r = review(record('6', quality, fromPlan(quality)), quality);
check(r.blocks?.length === nWork && r.blocks.every((b) => b.verdict === 'op') && /precies volgens plan/.test(r.title), `alle ${nWork} blokken herkend en op tempo`);
let k = 0;
r = review(record('7', quality, fromPlan(quality, (st, b, i, w) => (w ? b * (0.98 + 0.08 * k++ / nWork) : b))), quality);
check(/te hard begonnen|te hoog/.test(r.title) && /zakte/.test(text(r)), 'terugval aan het eind: ' + r.title);
r = review(record('8', quality, fromPlan(quality, (st, b, i, w) => (w ? b * 0.94 : b))), quality);
check(/sneller dan gevraagd/.test(r.title), 'blokken te snel');
const firstReps = fromPlan(quality).slice(0, 1 + 2 * (nWork - 1));
r = review(record('9', quality, firstReps), quality);
check(r.blocks?.length === nWork - 1 && /terug/.test(text(r)), 'overgeslagen blok wordt gezien');
const autolap = record('10', quality, fromPlan(quality));
autolap.laps = { icu_intervals: Array.from({ length: 9 }, () => ({ distance: 1000, moving_time: 320 })) };
r = review(autolap, quality);
check(!r.blocks && /vanaf je horloge/.test(r.tip), 'automatische kilometerrondes worden niet als blokken gezien');
check(matchLaps(quality.steps, []) === null, 'geen rondes');

// elke training in het schema geeft leesbare feedback en vindt zijn blokken terug
let bad = [], missed = [];
for (const wo of all) for (const noDetail of [false, true]) {
  const rec = record('x', wo, fromPlan(wo));
  const st = { completed: { [wo.id]: rec.run }, unplanned: [], feedback: {} };
  const details = noDetail ? {} : { x: { ...compactDetail(rec.streams, rec.laps), woId: wo.id, steps: wo.steps } };
  const runs = collectRuns(plan, st);
  const out = reviewRun(runs[0], { runs, details, maxHr });
  if (/NaN|undefined|Infinity|null/.test(text(out)) || !out.lines.length) bad.push(wo.title);
  const work = flattenSteps(wo.steps).filter((x) => !CALM.includes(x.zone)).length;
  if (!noDetail && work && !['strides', 'race'].includes(wo.type) && out.blocks?.length !== work) missed.push(`${wo.title} ${out.blocks?.length}/${work}`);
}
check(!bad.length, 'alle trainingen geven nette tekst ' + bad.join(', '));
check(!missed.length, 'blokken teruggevonden in elke zware training ' + missed.join(', '));

// vooruitgang, geplande stappen van toen, losse run, wedstrijd
const easies = all.filter((w) => w.type === 'easy' || w.type === 'strides');
const last = easies.find((w) => w.date >= addDays(easies[3].date, 14));
const prior = easies.slice(0, 4).map((w, i) => ({ wo: w, rec: record('p' + i, w, fromPlan(w)) }));
r = review(record('11', last, fromPlan(last, (st, b) => b * 0.94)), last, null, prior);
check(/Je wordt fitter/.test(text(r)), 'sneller bij gelijke hartslag: vooruitgang');
r = review(record('12', null, [{ m: 6000, pace: 380, hr: 130 }]), null);
check(r.title === 'Extra run gelopen' && r.splits.length === 6, 'losse run');
const race = all.find((w) => w.type === 'race');
const rs = flattenSteps(race.steps).find((x) => x.zone === 'race');
r = review(record('13', race, [{ m: rs.dist, pace: mid(rs.pace) - 6, hr: 175 }]), race);
check(/sneller dan gepland/.test(text(r)), 'wedstrijd sneller dan doel');
const oldSteps = JSON.parse(JSON.stringify(easy.steps)); for (const x of oldSteps) if (x.pace) x.pace = { fast: 480, slow: 500 };
const rec = record('14', easy, [{ m: easy.km * 1000, pace: 490, hr: 130 }]);
const runs = collectRuns(plan, { completed: { [easy.id]: rec.run }, unplanned: [], feedback: {} });
r = reviewRun(runs[0], { runs, details: { 14: { splits: [], laps: [], drift: null, woId: easy.id, steps: oldSteps } }, maxHr });
check(/Precies goed/.test(text(r)), 'tempo\'s van toen gelden, ook als het schema later wijzigt');
console.log(fails ? fails + ' FOUT' : 'Alles ok'); process.exit(fails ? 1 : 0);
