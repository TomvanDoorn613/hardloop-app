import { generatePlan, defaultSettings } from '../js/plan.js';
import { formatPace, formatTime } from '../js/vdot.js';
import { toIntervalsText } from '../js/intervals.js';

let failures = 0;
function check(cond, msg) { if (!cond) { failures++; console.log('FAIL:', msg); } else console.log('ok  ', msg); }

function show(plan, verbose = false) {
  for (const w of plan.weeks) {
    console.log(`W${w.index + 1} ${w.start} ${w.phase.padEnd(8)} ${(w.kind || w.status).padEnd(9)} ${String(w.plannedKm).padStart(5)} km  vdot ${w.vdot?.toFixed(1)}  ${w.workouts.map(x => x.date.slice(8) + ':' + x.type + '(' + x.km + ')').join(' ')}`);
    if (verbose) w.notes.forEach(n => console.log('     -', n));
  }
  console.log('warnings:', plan.warnings);
}

const s = defaultSettings();
s.profile.age = 24; s.profile.heightCm = 185; s.profile.experience = 'gemiddeld';
s.fitness = { method: 'race', raceDistance: 5000, raceTime: 22 * 60 + 30, weeklyKm: 25, longestRunKm: 12 };
s.goal = { key: 'half', targetTime: 1 * 3600 + 40 * 60, startDate: '2027-01-04', raceDate: '2027-04-18', useRaceDate: true, raceName: 'Halve marathon' };
s.schedule = { runDays: [1, 3, 5, 6], longRunDay: 6 };
s.absences = [{ id: 'a1', start: '2027-02-08', end: '2027-02-19', type: 'none', label: 'Oefening' }, { id: 'a2', start: '2027-03-15', end: '2027-03-19', type: 'limited', runsPossible: 2, label: 'Cursus' }];
const plan = generatePlan(s);
show(plan, true);
console.log(plan.summary.feasibility, formatTime(plan.summary.predictedNow), formatTime(plan.summary.predictedRace), formatPace(plan.summary.racePace));

const all = plan.weeks.flatMap(w => w.workouts);
check(!all.some(w => w.date >= '2027-02-08' && w.date <= '2027-02-19'), 'geen trainingen tijdens afwezigheid');
check(all.at(-1).type === 'race' && all.at(-1).date === '2027-04-18', 'wedstrijd op wedstrijddag');
const ret = plan.weeks.find(w => w.start === '2027-02-22');
check(ret.kind === 'return' && !ret.workouts.some(w => ['intervals','threshold','racepace','fartlek'].includes(w.type)), 'terugkeerweek zonder zware trainingen');
check(plan.weeks.every(w => !w.workouts.length || new Set(w.workouts.map(x=>x.date)).size === w.workouts.length), 'max 1 training per dag');
check(all.every(w => w.km > 0 && isFinite(w.minutes)), 'afstanden geldig');
for (let i = 1; i < plan.weeks.length; i++) {
  const a = plan.weeks[i-1], b = plan.weeks[i];
  if (a.plannedKm > 0 && b.kind === 'build' && a.kind === 'build') check(b.plannedKm <= a.plannedKm * 1.2 + 2, `week ${i+1} stijgt niet te hard (${a.plannedKm} -> ${b.plannedKm})`);
}

// Marathon voor beginner, 3 dagen
const m = defaultSettings();
m.profile.experience = 'beginner'; m.profile.age = 45;
m.fitness = { method: 'easy', easyPace: 6 * 60 + 30, weeklyKm: 18, longestRunKm: 10 };
m.goal = { key: 'marathon', targetTime: null, startDate: '2027-01-06', raceDate: '2027-06-13', useRaceDate: true };
m.schedule = { runDays: [1, 3, 6], longRunDay: 6 };
const mp = generatePlan(m); show(mp);
check(Math.max(...mp.weeks.flatMap(w=>w.workouts).filter(w=>w.type==='long').map(w=>w.km)) <= 32, 'langste duurloop <= 32 km');

// fit-doel, 8 weken, 5 dagen
const f = defaultSettings();
f.goal = { key: 'fit', startDate: '2027-01-04', weeks: 8, useRaceDate: false };
f.schedule = { runDays: [0, 1, 3, 4, 6], longRunDay: 6 };
const fp = generatePlan(f); show(fp);
check(fp.weeks.length === 8, '8 weken');

// workouttekst
const q = all.find(w => w.type === 'threshold' || w.type === 'intervals');
console.log('\n' + q.title + '\n' + toIntervalsText(q));
const lr = all.find(w => w.type === 'long' && w.title.includes('sneller'));
if (lr) console.log('\n' + lr.title + '\n' + toIntervalsText(lr));
const st = all.find(w => w.type === 'strides');
console.log('\n' + st.title + '\n' + toIntervalsText(st));

console.log(failures ? `\n${failures} FOUT(EN)` : '\nAlles ok');
process.exit(failures ? 1 : 0);
