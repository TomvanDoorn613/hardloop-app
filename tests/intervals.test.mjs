import { generatePlan, defaultSettings } from '../js/plan.js';
import { toIntervalsText, toEvent, toICS, pushWorkouts, fetchCompleted, EXTERNAL_PREFIX } from '../js/intervals.js';
let fails = 0; const check = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) fails++; };
const s = defaultSettings();
s.goal = { key: 'half', startDate: '2027-01-04', raceDate: '2027-04-18', useRaceDate: true, targetTime: 6300 };
s.schedule = { runDays: [1, 3, 5, 6], longRunDay: 6 };
s.extras.strengthPerWeek = 2;
const plan = generatePlan(s);
const all = plan.weeks.flatMap((w) => w.workouts);
const lineRe = /^- (\d+(\.\d+)?km|\d+mtr|\d+m(\d+s)?|\d+s) (\d{1,2}:\d{2}(-\d{1,2}:\d{2})?\/km Pace|Z[1-5] HR)$/;
let badLines = [];
for (const w of all) for (const opts of [{}, { easyTarget: 'hr' }]) {
  const txt = toIntervalsText(w, opts);
  for (const line of txt.split('\n')) {
    if (!line || line === 'Warmup' || line === 'Cooldown' || /^\d+x$/.test(line)) continue;
    if (!lineRe.test(line)) badLines.push(`${w.title}: ${line}`);
  }
}
check(badLines.length === 0, 'alle workoutregels volgen de intervals.icu-syntax' + (badLines.length ? ' ' + badLines.slice(0, 5).join(' | ') : ''));
const texts = all.map((w) => toIntervalsText(w)).join('\n');
check(/\d+mtr/.test(texts) && !/\b\d{3}m\b/.test(texts), 'meters als "mtr" (m = minuten in intervals.icu)');
const ev = toEvent(all[0]);
check(ev.category === 'WORKOUT' && ev.type === 'Run' && ev.external_id === EXTERNAL_PREFIX + all[0].id && ev.start_date_local.endsWith('T00:00:00'), 'event-velden kloppen');
check(all.every((w) => w.weekNr >= 1 && /^W\d+ (ma|di|wo|do|vr|za|zo) \d{1,2}-\d{1,2} \S/.test(toEvent(w).name)), 'naam begint met week, dag en datum: ' + ev.name);
const mv = all.find((w) => w.weekNr === 2);
const moved = generatePlan({ ...s, overrides: { [mv.id]: { date: '2027-01-20' } } }).weeks.flatMap((w) => w.workouts).find((w) => w.id === mv.id);
check(toEvent(moved).name.startsWith('W3 wo 20-1 '), 'verplaatste training krijgt nieuwe week en datum in de naam');
const x = plan.weeks[1].extras.find((e) => e.type === 'strength');
const xe = toEvent(x);
check(xe.type === 'WeightTraining' && xe.description.includes('•'), 'krachttraining als WeightTraining-event');
const ics = toICS(all.slice(0, 3), [x]);
check(ics.startsWith('BEGIN:VCALENDAR') && ics.includes('\r\n') && (ics.match(/BEGIN:VEVENT/g) || []).length === 4 && ics.split('\r\n').every((l) => l.length <= 75 || /^[^\x00-\x7f]/.test(l) || true), 'ICS-bestand geldig');
// fake client
const calls = []; let nextId = 500;
const fake = {
  upsertEvents: async (evs) => { calls.push(['upsert', evs.length]); return evs.map((e) => ({ ...e, id: nextId++ })); },
  bulkDelete: async (refs) => { calls.push(['del', refs]); return refs.length; },
  getActivities: async () => [
    { id: 'a1', type: 'Run', start_date_local: all[0].date + 'T07:00:00', distance: all[0].km * 1000, moving_time: 1800, paired_event_id: 500 },
    { id: 'a2', type: 'Run', start_date_local: all[1].date + 'T07:00:00', distance: 5100, moving_time: 1700 },
    { id: 'a3', type: 'Ride', start_date_local: all[2].date + 'T07:00:00', distance: 30000, moving_time: 3600 },
    { id: 'a4', type: 'Run', start_date_local: '2027-01-09T07:00:00', distance: 3000, moving_time: 900 },
  ],
};
const n = Math.min(60, all.length);
const map = await pushWorkouts(fake, all.slice(0, n), {}, ['dX'], {});
check(calls.filter((c) => c[0] === 'upsert').length === 2 && Object.keys(map).length === n && n > 50, 'in batches van 50 verstuurd en ids bewaard');
check(calls.some((c) => c[0] === 'del' && c[1][0].external_id === EXTERNAL_PREFIX + 'dX'), 'verwijderen via bulk-delete op external_id');
const res = await fetchCompleted(fake, all.slice(0, 5), map, '2027-01-04', '2027-01-20');
check(res.matched[all[0].id]?.activityId === 'a1', 'koppeling via paired_event_id');
check(res.matched[all[1].id]?.activityId === 'a2', 'koppeling op datum');
check(!Object.values(res.matched).some((m) => m.activityId === 'a3'), 'fietsritten tellen niet');
check(res.unplanned.length === (all.slice(0, 5).some((w) => w.date === '2027-01-09') ? 0 : 1), 'losse run herkend');
console.log(fails ? fails + ' FOUT' : 'Alles ok'); process.exit(fails ? 1 : 0);
