// Willekeurige profielen: het schema moet altijd geldig en veilig zijn.
import { generatePlan, defaultSettings, GOALS } from '../js/plan.js';
import { toIntervalsText } from '../js/intervals.js';
import { addDays } from '../js/dates.js';

let seed = Number(process.env.SEED || 42);
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const N = Number(process.env.N || 3000);
const problems = {};
function bad(key, info) { (problems[key] ||= []).push(info); }

for (let i = 0; i < N; i++) {
  const s = defaultSettings();
  s.profile.age = 16 + Math.floor(rnd() * 55);
  s.profile.experience = pick(['beginner', 'gemiddeld', 'gevorderd']);
  s.fitness.method = pick(['race', 'easy']);
  s.fitness.raceDistance = pick([3000, 5000, 10000, 21097.5]);
  s.fitness.raceTime = s.fitness.raceDistance / 1000 * (200 + rnd() * 260);
  s.fitness.easyPace = 270 + rnd() * 240;
  s.fitness.weeklyKm = Math.round(rnd() * 70);
  s.fitness.longestRunKm = Math.round(rnd() * 25);
  s.goal.key = pick(Object.keys(GOALS));
  s.goal.startDate = addDays('2027-01-01', Math.floor(rnd() * 7));
  const weeks = 2 + Math.floor(rnd() * 30);
  s.goal.raceDate = addDays(s.goal.startDate, weeks * 7 - Math.floor(rnd() * 6));
  s.goal.weeks = weeks;
  s.goal.targetTime = rnd() < 0.5 ? null : GOALS[s.goal.key].meters / 1000 * (200 + rnd() * 250);
  const nd = 2 + Math.floor(rnd() * 6);
  const days = new Set(); while (days.size < nd) days.add(Math.floor(rnd() * 7));
  s.schedule.runDays = [...days];
  s.schedule.longRunDay = rnd() < 0.8 ? pick([...days]) : Math.floor(rnd() * 7);
  s.absences = [];
  const na = Math.floor(rnd() * 3);
  for (let a = 0; a < na; a++) {
    const st = addDays(s.goal.startDate, Math.floor(rnd() * weeks * 7));
    s.absences.push({ id: 'a' + a, start: st, end: addDays(st, Math.floor(rnd() * 25)), type: rnd() < 0.7 ? 'none' : 'limited', runsPossible: Math.floor(rnd() * 4), crossTraining: rnd() < 0.5 });
  }
  s.prefs = { ambition: pick(['rustig', 'normaal', 'ambitieus']), maxWeeklyKm: rnd() < 0.2 ? 20 + Math.round(rnd() * 50) : null, maxLongKm: rnd() < 0.2 ? 8 + Math.round(rnd() * 20) : null, quality: pick(['auto', 'auto', '0', '1', '2']), recoveryEvery: pick(['auto', 'auto', '3', '4', '5']) };
  s.extras = { strengthPerWeek: Math.floor(rnd() * 4), mobility: rnd() < 0.5 };
  if (rnd() < 0.3) s.extraRaces = [{ date: addDays(s.goal.startDate, Math.floor(rnd() * weeks * 7)), distance: pick([5000, 10000]) }];
  const p = generatePlan(s);
  const tag = `#${i} ${s.goal.key} ${s.profile.experience} ${weeks}w ${nd}d vol${s.fitness.weeklyKm}`;
  if (p.error) { if (weeks > 1) bad('error', tag + ' ' + p.error); continue; }
  const absent = new Set();
  for (const a of s.absences) if (a.type !== 'limited') for (let d = a.start; d <= a.end; d = addDays(d, 1)) absent.add(d);
  const all = p.weeks.flatMap((w) => w.workouts);
  const raceDay = GOALS[s.goal.key].taper ? s.goal.raceDate : null;
  for (const w of all) {
    if (!(w.km > 0) || !isFinite(w.minutes)) bad('ongeldige afstand', tag + ' ' + w.id);
    if (absent.has(w.date) && w.type !== 'race') bad('training tijdens afwezigheid', tag + ' ' + w.date);
    if (w.date < s.goal.startDate) bad('voor start', tag + ' ' + w.date);
    if (raceDay && w.date > raceDay) bad('na wedstrijd', tag + ' ' + w.date);
    if (w.type === 'long' && w.km > 34) bad('duurloop te lang', tag + ' ' + w.km);
    if (w.type !== 'race' && w.type !== 'long' && w.km > 25) bad('training te lang', tag + ' ' + w.type + ' ' + w.km);
    const txt = toIntervalsText(w);
    if (/NaN|undefined|Infinity/.test(txt)) bad('workouttekst kapot', tag + ' ' + w.id);
    for (const st of JSON.stringify(w.steps).match(/"(fast|slow)":[-\d.e]+/g) || []) {
      const v = Number(st.split(':')[1]); if (!(v > 120 && v < 1200)) bad('tempo onrealistisch', tag + ' ' + st);
    }
  }
  if (s.prefs.maxLongKm) for (const w of all) if (w.type === 'long' && w.km > Math.max(4, s.prefs.maxLongKm) + 0.5) bad('max duurloop genegeerd', tag + ' ' + w.km);
  for (const w of p.weeks) for (const x of w.extras || []) {
    if (!x.exercises?.length) bad('lege extra', tag);
    const r = w.workouts.find((y) => y.date === addDays(x.date, 1) && !y.removed);
    if (x.type === 'strength' && !x.optional && r && (['intervals', 'threshold', 'racepace', 'race'].includes(r.type))) bad('kracht voor zware dag', tag + ' ' + x.date);
  }
  const dates = all.map((w) => w.date);
  if (new Set(dates).size !== dates.length) bad('2 trainingen op 1 dag', tag);
  if (raceDay && !all.some((w) => w.type === 'race' && w.date === raceDay) && !absent.has(raceDay)) bad('geen wedstrijd', tag);
  // geen twee zware dagen achter elkaar
  const hard = new Set(['intervals', 'threshold', 'racepace', 'reps', 'fartlek']);
  const hardDays = all.filter((w) => hard.has(w.type) || (w.type === 'long' && w.km > 12)).map((w) => w.date).sort();
  for (let k = 1; k < hardDays.length; k++) if (addDays(hardDays[k - 1], 1) === hardDays[k]) bad('zware dagen achter elkaar', tag + ' ' + hardDays[k]);
  // volumestijging
  for (let k = 1; k < p.weeks.length; k++) {
    const a = p.weeks[k - 1], b = p.weeks[k];
    if (k === 1 && s.goal.startDate !== p.weeks[0].start) continue; // eerste week was ingekort
    if (a.status === 'partial' || b.status === 'partial') continue;
    if (a.plannedKm >= 15 && b.kind === 'build' && a.kind === 'build' && b.plannedKm > Math.max(a.plannedKm * 1.25 + 3, s.fitness.weeklyKm * 1.15, 30)) bad('volumesprong', `${tag} w${k + 1} ${a.plannedKm}->${b.plannedKm}`);
  }
  const ret = p.weeks.filter((w) => w.kind === 'return');
  for (const w of ret) if (w.workouts.some((x) => hard.has(x.type))) bad('zwaar in terugkeerweek', tag);
}
let total = 0;
for (const [k, v] of Object.entries(problems)) { total += v.length; console.log(`${k}: ${v.length}×  bv. ${v.slice(0, 3).join(' | ')}`); }
console.log(total ? `\n${total} problemen in ${N} schema's` : `\nAlle ${N} schema's ok`);
process.exit(total ? 1 : 0);
