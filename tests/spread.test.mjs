import { trainingPaces, vdotFromRace, vdotFromEasyPace, paceGap, SPREAD, formatPace } from '../js/vdot.js';
import { generatePlan, defaultSettings, normalizeSettings, currentVdot } from '../js/plan.js';
let fails = 0; const check = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) fails++; };
const near = (a, b, d) => Math.abs(a - b) <= d;

const base = () => {
  const s = defaultSettings();
  s.fitness = { method: 'race', raceDistance: 5000, raceTime: 30 * 60, easyPace: 380, weeklyKm: 20, longestRunKm: 8 };
  s.goal = { ...s.goal, key: '10k', startDate: '2027-01-04', raceDate: '2027-03-21', useRaceDate: true };
  return s;
};

// bestaande gebruikers: niets verandert
const old = base(); delete old.paceSpread;
const strip = (p) => JSON.stringify({ ...p, generatedAt: null });
check(normalizeSettings(old).paceSpread === 100, 'oude instellingen krijgen het standaardgat');
check(strip(generatePlan(old)) === strip(generatePlan({ ...old, paceSpread: 100 })), 'standaard geeft hetzelfde schema');
for (const bad of [null, '', 'x', NaN]) check(normalizeSettings({ ...old, paceSpread: bad }).paceSpread === 100, `ongeldige waarde ${bad} wordt standaard`);

// volgorde en breedte blijven kloppen voor elk niveau en elke stand
let order = true, width = true, fastSame = true, monotone = true;
for (let min = 15; min <= 45; min++) {
  const v = vdotFromRace(5000, min * 60), std = trainingPaces(v);
  let prev = 0;
  for (let sp = SPREAD.min; sp <= SPREAD.max; sp += SPREAD.step) {
    const P = trainingPaces(v, sp);
    if (!(P.recovery.fast >= P.easy.fast && P.recovery.slow >= P.easy.slow && P.easy.fast > P.marathon.fast && P.easy.fast >= P.threshold.slow)) order = false;
    if (P.easy.slow - P.easy.fast < 19.9) width = false;
    for (const k of ['threshold', 'tenK', 'fiveK', 'interval', 'repetition']) if (P[k].fast !== std[k].fast) fastSame = false;
    if (paceGap(P) < prev) monotone = false;
    prev = paceGap(P);
  }
}
check(order, 'rustig blijft langzamer dan marathontempo en drempel');
check(width, 'rustig bereik blijft minstens 20 s breed');
check(fastSame, 'snelle tempo\'s blijven gelijk bij een recente tijd');
check(monotone, 'schuifbalk verder geeft nooit een kleiner gat');

// langzamere loper: 8:00 rustig wordt rond 6:20-6:40
const P = trainingPaces(vdotFromRace(5000, 30 * 60), SPREAD.min);
check(P.easy.fast <= 380 && P.easy.slow >= 380 && P.easy.slow < 402, `kleinste gat bij 5 km in 30:00: rustig ${formatPace(P.easy.fast)}-${formatPace(P.easy.slow)}`);

// niveau op rustig tempo: dat tempo blijft staan en de snelle kant schuift
for (const sp of [0, 50, 100, 140]) {
  const v = vdotFromEasyPace(380, sp), Q = trainingPaces(v, sp);
  check(near((Q.easy.fast + Q.easy.slow) / 2, 380, 12), `rustig blijft rond 6:20 bij ${sp}% (snel ${formatPace(Q.repetition.fast)})`);
}
// 6:20 rustig en 5:30 kort en snel is haalbaar op de kleinste stand
{
  const Q = trainingPaces(vdotFromEasyPace(380, 0), 0);
  check(near(Q.easy.fast, 380, 1) && near((Q.repetition.fast + Q.repetition.slow) / 2, 330, 6), `kleinste gat bij rustig 6:20: ${formatPace(Q.easy.fast)}-${formatPace(Q.easy.slow)}, snel ${formatPace(Q.repetition.fast)}-${formatPace(Q.repetition.slow)}`);
}
check(currentVdot({ ...base(), fitness: { method: 'easy', easyPace: 380 }, paceSpread: 50 }) < vdotFromEasyPace(380), 'kleiner gat geeft rustigere snelle tempo\'s');

// werkt door in het schema, met dezelfde trainingen op dezelfde dagen
const a = generatePlan(base()), b = generatePlan({ ...base(), paceSpread: 40 });
const wa = a.weeks.flatMap((w) => w.workouts), wb = b.weeks.flatMap((w) => w.workouts);
check(wa.map((w) => w.id + w.type).join() === wb.map((w) => w.id + w.type).join(), 'zelfde trainingen op dezelfde dagen');
const longs = (x) => x.filter((w) => w.type === 'long').map((w) => w.steps[0].pace.slow);
check(longs(wb).every((p, i) => p < longs(wa)[i]), 'duurlopen gaan sneller');
check(a.summary.racePace === b.summary.racePace, 'wedstrijdtempo verandert niet');
console.log(fails ? `${fails} fouten` : 'Alles ok');
process.exit(fails ? 1 : 0);
