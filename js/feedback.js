// Feedback na een gelopen run: vergelijkt wat je liep met wat er gepland stond en zegt dat in gewone taal.
// Verandert niets aan het schema; dat doet de coach in adapt.js.

import { formatPace } from './vdot.js';
import { daysBetween, prettyDate } from './dates.js';
import { flattenSteps } from './workouts.js';

const CALM_ZONES = new Set(['recovery', 'easy', 'long']);
const CALM_TYPES = new Set(['easy', 'recovery', 'long', 'strides']);
/** Onder ongeveer 79% van je maximum is een loop echt rustig (zelfde grens als de coach). */
const CALM_HR = 0.79;

const nl = (x, d = 1) => x.toFixed(d).replace('.', ',');
const mean = (xs) => xs.reduce((a, x) => a + x, 0) / xs.length;
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const range = (p) => `${formatPace(p.slow)}–${formatPace(p.fast)} /km`;
const mid = (p) => (p.fast + p.slow) / 2;
const secs = (x) => `${Math.round(x)} ${Math.round(x) === 1 ? 'seconde' : 'seconden'}`;

// ---------- Ruwe gegevens van intervals.icu compact maken ----------

/**
 * Bewaart per run alleen wat de feedback nodig heeft (het gaat in localStorage):
 * splits en laps als { m, s, hr } en drift: hoeveel procent je hartslag opliep ten opzichte van je tempo.
 */
export function compactDetail(streams, intervals) {
  const get = (type) => (Array.isArray(streams) ? streams : []).find((x) => x?.type === type)?.data || [];
  const time = get('time'), dist = get('distance'), heart = get('heartrate');
  const parts = []; // stukjes waarin je echt bewoog
  for (let i = 1; i < Math.min(time.length, dist.length); i++) {
    const s = time[i] - time[i - 1], m = dist[i] - dist[i - 1];
    if (!(s > 0) || !(m / s >= 0.5)) continue; // stilstaan of pauze telt niet mee
    parts.push({ m, s, hr: heart[i] || null });
  }
  const sum = (ps) => {
    const h = ps.filter((p) => p.hr), hs = h.reduce((a, p) => a + p.s, 0);
    return {
      m: Math.round(ps.reduce((a, p) => a + p.m, 0)), s: Math.round(ps.reduce((a, p) => a + p.s, 0)),
      hr: hs ? Math.round(h.reduce((a, p) => a + p.hr * p.s, 0) / hs) : null,
    };
  };
  const splits = [];
  let cur = [], curM = 0;
  for (const p of parts) {
    cur.push(p); curM += p.m;
    if (curM >= 1000) { splits.push(sum(cur)); cur = []; curM -= 1000; }
  }
  if (curM >= 300 && cur.length) splits.push(sum(cur));

  const laps = (intervals?.icu_intervals || [])
    .map((x) => ({ m: Math.round(x.distance || 0), s: Math.round(x.moving_time || x.elapsed_time || 0), hr: x.average_heartrate ? Math.round(x.average_heartrate) : null }))
    .filter((x) => x.m > 0 && x.s > 0);

  return { splits, laps, drift: heartDrift(parts, sum) };
}

/** De eerste 5 minuten tellen niet mee, want dan loopt je hartslag altijd nog op. */
function heartDrift(parts, sum) {
  let t = 0;
  const rest = parts.filter((p) => (t += p.s) > 300);
  const total = rest.reduce((a, p) => a + p.s, 0);
  if (total < 30 * 60) return null;
  let u = 0;
  const first = [], second = [];
  for (const p of rest) { u += p.s; (u <= total / 2 ? first : second).push(p); }
  const a = sum(first), b = sum(second);
  if (!a.hr || !b.hr) return null;
  return Math.round(((a.m / a.s / a.hr) / (b.m / b.s / b.hr) - 1) * 1000) / 10;
}

// ---------- Rondes van het horloge naast de geplande stappen leggen ----------

const paceOf = (x) => x.s / x.m * 1000;

function sizeFits(step, lap) {
  return step.dist ? Math.abs(lap.m / step.dist - 1) <= 0.12 : Math.abs(lap.s - step.time) <= Math.max(5, step.time * 0.12);
}

/**
 * Zoekt per geplande stap de bijbehorende ronde, op volgorde. Geeft null als de rondes niet bij de training horen,
 * bijvoorbeeld als je horloge gewoon elke kilometer een ronde maakte.
 */
export function matchLaps(steps, laps) {
  if (!laps?.length) return null;
  const flat = flattenSteps(steps);
  const full = laps.slice(0, -1);
  if (full.length >= 3 && full.filter((l) => Math.abs(l.m - 1000) <= 15).length >= full.length * 0.9) return null;
  const n = flat.length, k = laps.length;
  const score = (i, j) => {
    if (!sizeFits(flat[i], laps[j])) return 0;
    const target = flat[i].pace ? mid(flat[i].pace) : paceOf(laps[j]);
    return 1 + 0.5 * Math.max(0, 1 - Math.abs(paceOf(laps[j]) / target - 1) / 0.3);
  };
  const best = Array.from({ length: n + 1 }, () => new Array(k + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = k - 1; j >= 0; j--) {
    const s = score(i, j);
    best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], s ? s + best[i + 1][j + 1] : 0);
  }
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < k;) {
    const s = score(i, j);
    if (s && best[i][j] === s + best[i + 1][j + 1]) { pairs.push({ step: flat[i], ...laps[j] }); i++; j++; }
    else if (best[i][j] === best[i + 1][j]) i++; else j++;
  }
  const work = flat.filter((s) => !CALM_ZONES.has(s.zone)).length;
  const got = pairs.filter((p) => !CALM_ZONES.has(p.step.zone)).length;
  if (pairs.length < k * 0.6 || got < Math.max(1, work * 0.4)) return null;
  return pairs;
}

/** Snelle stukken van een duurloop uit de kilometertijden halen (alleen hele kilometers binnen het stuk). */
function workFromSplits(steps, splits) {
  const out = [];
  let at = 0;
  for (const step of flattenSteps(steps)) {
    if (!step.dist) return null;
    const from = Math.ceil(at / 1000 - 0.05), to = Math.floor((at + step.dist) / 1000 + 0.05);
    at += step.dist;
    if (CALM_ZONES.has(step.zone)) continue;
    const ks = splits.slice(from, to);
    if (ks.length < to - from || !ks.length) return null;
    out.push({ step, m: ks.reduce((a, x) => a + x.m, 0), s: ks.reduce((a, x) => a + x.s, 0), hr: null });
  }
  return out.length ? out : null;
}

/** Snelle blokken met oordeel: 'op' tempo, 'snel' of 'traag'. Een paar seconden speling, want GPS is niet exact. */
function workBlocks(steps, detail, type) {
  const matched = matchLaps(steps, detail?.laps);
  const blocks = matched ? matched.filter((p) => !CALM_ZONES.has(p.step.zone))
    : type === 'long' && detail?.splits ? workFromSplits(steps, detail.splits) : null;
  return blocks?.map((b) => {
    const pace = paceOf(b), t = b.step.pace, slack = Math.max(3, pace * 0.015);
    return { m: b.m, s: b.s, hr: b.hr, pace, target: t, size: b.step.dist || b.step.time, verdict: !t ? 'op' : pace < t.fast - slack ? 'snel' : pace > t.slow + slack ? 'traag' : 'op' };
  }) || null;
}

// ---------- Feedback ----------

/**
 * run: samenvatting uit collectRuns (met planned en feedback). ctx: { runs, details, maxHr }.
 * details[activityId] = compactDetail(...) plus steps: de stappen zoals ze golden toen je de run liep.
 */
export function reviewRun(run, ctx) {
  const wo = run.planned;
  const detail = ctx.details?.[run.activityId];
  const steps = (detail?.woId === wo?.id && detail?.steps) || wo?.steps;
  const maxHr = ctx.maxHr;
  const hrPart = run.avgHr && maxHr ? run.avgHr / maxHr : null;
  const lines = [];
  const add = (label, text) => lines.push({ label, text });
  const splits = detail?.splits?.length ? detail.splits.map((x) => ({ ...x, pace: paceOf(x) })) : null;
  const fb = run.feedback || {};
  const rpe = fb.rpe ?? run.rpe ?? null;
  const heavy = fb.feel === 'zwaar' || rpe >= 9;
  const light = fb.feel === 'makkelijk' || (rpe && rpe <= 4);
  const hilly = run.elevation && run.km && run.elevation / run.km >= 12;
  let title = 'Lekker gelopen', tip = '', blocks = null;
  const result = () => ({ title, lines, tip, blocks, splits });

  if (!wo) {
    title = 'Extra run gelopen';
    if (hrPart) add('Hartslag', `Gemiddeld ${Math.round(run.avgHr)}, dat is ${Math.round(hrPart * 100)}% van je maximum. ${hrPart <= CALM_HR ? 'Een rustige loop dus.' : hrPart >= 0.88 ? 'Dat was een zware inspanning.' : 'Dat is steviger dan een rustige loop.'}`);
    addSplits(add, splits, run);
    addProgress(add, run, ctx, hrPart);
    if (hrPart > CALM_HR) tip = 'Deze run stond niet in je schema. Doe het de dag erna rustig aan.';
    return result();
  }

  const ratio = wo.km ? run.km / wo.km : 1;
  const short = ratio < 0.85;
  const hasWork = wo.type !== 'race' && flattenSteps(steps).some((s) => !CALM_ZONES.has(s.zone)) && wo.type !== 'strides';

  if (wo.type === 'race') {
    // het schema telt het inlopen mee, maar de meeste mensen nemen alleen de wedstrijd op
    const race = flattenSteps(steps).find((s) => s.zone === 'race');
    const only = race && Math.abs(run.km * 1000 / race.dist - 1) <= 0.06;
    title = 'Wedstrijd gelopen, gefeliciteerd';
    if (only) {
      const diff = run.pace - mid(race.pace);
      add('Tempo', `Je liep gemiddeld ${formatPace(run.pace)} /km. Je doeltempo was ${formatPace(mid(race.pace))} /km. ${Math.abs(diff) <= 3 ? 'Precies volgens plan.' : diff < 0 ? `Dat is ${secs(-diff)} per kilometer sneller dan gepland. Knap!` : `Dat is ${secs(diff)} per kilometer langzamer dan gepland.`}`);
      addSplits(add, splits, run, true);
    } else add('Tempo', `De opname is ${nl(run.km)} km en bevat dus waarschijnlijk ook je in- of uitlopen. Daarom vergelijk ik het tempo niet met je doel.`);
    tip = 'Neem de komende dagen de tijd om te herstellen, ook als je benen goed voelen.';
    return result();
  }

  if (hasWork) {
    blocks = workBlocks(steps, detail, wo.type);
    if (blocks) {
      const planned = flattenSteps(steps).filter((s) => !CALM_ZONES.has(s.zone)).length;
      const n = blocks.length, on = blocks.filter((b) => b.verdict === 'op').length;
      const fast = blocks.filter((b) => b.verdict === 'snel').length, slow = n - on - fast;
      const avg = blocks.reduce((a, b) => a + b.s, 0) / blocks.reduce((a, b) => a + b.m, 0) * 1000;
      const goal = blocks[0].target ? ` Het doel was ${range(blocks[0].target)}.` : '';
      if (n === 1) add('Tempo', `Het snelle stuk ging in ${formatPace(avg)} /km.${goal}`);
      else add('Tempo', `${on === n ? `Alle ${n} snelle blokken waren op tempo` : [on && `${on} op tempo`, fast && `${fast} sneller`, slow && `${slow} langzamer`].filter(Boolean).join(', ').replace(/^/, `Van je ${n} snelle blokken: `)}, gemiddeld ${formatPace(avg)} /km.${goal}`);

      const third = Math.max(1, Math.floor(n / 3));
      const change = n >= 3 ? mean(blocks.slice(-third).map((b) => b.pace)) / mean(blocks.slice(0, third).map((b) => b.pace)) - 1 : 0;
      if (n >= 3) add('Opbouw', change > 0.025 ? `Aan het eind zakte je tempo: je laatste blok ging in ${formatPace(blocks.at(-1).pace)} /km, je eerste in ${formatPace(blocks[0].pace)} /km.`
        : change < -0.01 ? 'Je werd steeds sneller. Dat betekent dat je je krachten goed verdeelde.' : 'Mooi gelijkmatig, van het eerste tot het laatste blok.');
      if (n < planned) add('Afstand', `Ik zie ${n} van de ${planned} snelle blokken terug.`);

      const faded = change > 0.025;
      if (slow > n / 2 && !(faded && blocks[0].verdict !== 'traag')) {
        title = 'Stevig gewerkt, het tempo lag net te hoog';
        tip = hilly ? 'Het parcours had veel hoogtemeters, dus een lager tempo is logisch. Loop zoiets liever op gevoel.' : 'Eén zo\'n training zegt weinig. Voelt het vaker te snel, zet dan je tempo\'s iets rustiger.';
      } else if (faded) {
        title = 'Goed gewerkt, iets te hard begonnen';
        tip = 'Begin de eerste blokken aan de rustige kant van je doeltempo. Dan houd je het tot het eind vol.';
      } else if (fast > n / 2) {
        title = 'Sterk gelopen, sneller dan gevraagd';
        tip = heavy ? 'Het voelde ook zwaar. Houd je volgende keer aan het doeltempo, dan herstel je sneller.'
          : wo.type === 'threshold' || wo.type === 'racepace' ? 'Bij deze training gaat het juist om het doeltempo. Sneller levert niet meer op en kost je extra herstel.' : 'Houd in de gaten of je de volgende dagen fris blijft.';
      } else title = n < planned ? 'Goed gelopen, wel ingekort' : 'Goed gelopen, precies volgens plan';
      const prev = previousWork(run, ctx, blocks);
      if (prev && prev.pace / avg - 1 >= 0.01) add('Vooruitgang', `Je snelle stukken gingen ${secs(prev.pace - avg)} per kilometer sneller dan bij dezelfde soort training op ${prettyDate(prev.date, false)}.`);
    } else {
      title = short ? 'Training ingekort' : 'Training gedaan';
      add('Tempo', `Je liep gemiddeld ${formatPace(run.pace)} /km over de hele run, met inlopen en rust erbij.`);
      if (detail) tip = 'Ik kon de snelle blokken niet terugvinden. Start de training vanaf je horloge, dan kan ik elk blok beoordelen.';
    }
    if (hrPart >= 0.92) add('Hartslag', `Gemiddeld ${Math.round(run.avgHr)}, dat is ${Math.round(hrPart * 100)}% van je maximum. Erg hoog voor een hele training.`);
  } else {
    const target = flattenSteps(steps).find((s) => CALM_ZONES.has(s.zone) && s.pace)?.pace;
    const calm = hrPart ? hrPart <= CALM_HR : null;
    const tooFast = target && run.pace < target.fast - 5, slower = target && run.pace > target.slow + 5;
    title = wo.type === 'long' ? 'Mooie duurloop' : 'Lekker rustig gelopen';
    if (target) add('Tempo', `Gemiddeld ${formatPace(run.pace)} /km, gepland was ${range(target)}. ${
      tooFast ? (calm ? 'Sneller dan gepland, maar je hartslag bleef rustig.' : 'Dat is sneller dan gepland.')
        : slower ? (hilly ? 'Met zoveel hoogtemeters is dat logisch.' : 'Rustiger mag altijd bij deze training.') : 'Precies goed.'}`);
    if (hrPart) add('Hartslag', `Gemiddeld ${Math.round(run.avgHr)}, dat is ${Math.round(hrPart * 100)}% van je maximum. ${calm ? 'Dat hoort bij een rustige loop.' : 'Dat is hoog voor een rustige loop.'}`);
    if (calm === false) {
      title = tooFast ? 'Goed gelopen, wel te snel voor een rustige dag' : 'Goed gelopen, je hartslag was wel hoog';
      tip = tooFast ? 'Loop deze training volgende keer rustiger. Je moet makkelijk kunnen praten.' : 'Warmte, weinig slaap of vermoeidheid kan meespelen. Wandel gerust een stukje als je hartslag oploopt.';
    } else if (tooFast && calm === null) {
      title = 'Goed gelopen, sneller dan gepland';
      tip = 'Kon je onderweg makkelijk praten? Dan is het goed. Zo niet, loop dan volgende keer rustiger.';
    }
    addSplits(add, splits, run);
    if (detail?.drift != null && wo.type !== 'strides') {
      if (detail.drift <= 5) add('Uithouding', 'Je hartslag bleef tot het eind in verhouding met je tempo. Een teken van een goede basis.');
      else if (detail.drift >= 8) add('Uithouding', 'In de tweede helft liep je hartslag op ten opzichte van je tempo. Dat gebeurt bij warmte, te weinig drinken of een te snel begin.');
    }
    addProgress(add, run, ctx, hrPart);
  }

  if (short && !blocks) add('Afstand', `${nl(run.km)} van de ${nl(wo.km)} km. Ook een kortere run telt mee.`);
  else if (ratio > 1.2 && run.km - wo.km >= 1.5) {
    add('Afstand', `${nl(run.km)} km, dat is ${nl(run.km - wo.km)} km meer dan gepland.`);
    tip ||= 'Extra kilometers zijn verleidelijk, maar rustig opbouwen voorkomt blessures.';
  }
  const before = ctx.runs.filter((r) => r.date < run.date);
  if (before.length >= 3 && run.km >= 5 && run.km > Math.max(...before.map((r) => r.km)) + 0.2) add('Mijlpaal', `Dit is je langste run van dit schema tot nu toe: ${nl(run.km)} km.`);
  if (heavy) {
    add('Gevoel', CALM_TYPES.has(wo.type) ? 'Je vond het zwaar, terwijl dit een rustige training was. Neem je rust serieus de komende dagen.' : 'Je vond het zwaar. Dat mag bij deze training, als het maar niet elke keer zo is.');
    if (CALM_TYPES.has(wo.type)) tip ||= 'Voelt je volgende training ook zwaar? Maak hem dan lichter met de knop "Niet fit".';
  } else if (light && !CALM_TYPES.has(wo.type)) add('Gevoel', 'Het voelde makkelijk. Dat is een goed teken voor je vorm.');
  return result();
}

function addSplits(add, splits, run, race = false) {
  const full = (splits || []).filter((x) => x.m >= 950);
  if (full.length < 4) return;
  const half = Math.floor(full.length / 2);
  const change = mean(full.slice(-half).map((x) => x.pace)) / mean(full.slice(0, half).map((x) => x.pace)) - 1;
  if (change > 0.04) add('Opbouw', `Je begon sneller dan je eindigde: de tweede helft ging ${secs(change * run.pace)} per kilometer langzamer.${race ? ' Een rustiger begin levert vaak een betere eindtijd op.' : ''}`);
  else if (change < -0.02) add('Opbouw', 'De tweede helft ging sneller dan de eerste. Goed verdeeld.');
  else add('Opbouw', 'Heel gelijkmatig gelopen.');
}

/** Bij rustige lopen: loop je sneller bij dezelfde hartslag dan een paar weken geleden? */
function addProgress(add, run, ctx, hrPart) {
  if (!hrPart || hrPart > CALM_HR || !run.pace) return;
  const eff = (r) => 1 / (r.pace * r.avgHr);
  const older = ctx.runs.filter((r) => r.avgHr && r.pace && r.km >= 3 && r.avgHr <= ctx.maxHr * CALM_HR
    && (!r.planned || CALM_TYPES.has(r.planned.type)) && daysBetween(r.date, run.date) >= 10 && daysBetween(r.date, run.date) <= 60);
  if (older.length < 3) return;
  const gain = eff(run) / median(older.map(eff)) - 1;
  if (gain >= 0.03) add('Vooruitgang', `Bij dezelfde hartslag loop je nu ongeveer ${secs(gain * run.pace)} per kilometer sneller dan een paar weken geleden. Je wordt fitter.`);
}

/** Vorige training van dezelfde soort met ongeveer even lange blokken. */
function previousWork(run, ctx, blocks) {
  const prev = ctx.runs.filter((r) => r.planned?.type === run.planned.type && r.date < run.date && daysBetween(r.date, run.date) <= 70).reverse();
  for (const r of prev) {
    const d = ctx.details?.[r.activityId];
    const b = d && workBlocks((d.woId === r.planned.id && d.steps) || r.planned.steps, d, r.planned.type);
    if (b?.length && Math.abs(b[0].size / blocks[0].size - 1) <= 0.25) return { date: r.date, pace: b.reduce((a, x) => a + x.s, 0) / b.reduce((a, x) => a + x.m, 0) * 1000 };
  }
  return null;
}
