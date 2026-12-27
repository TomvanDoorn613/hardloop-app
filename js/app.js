import { generatePlan, defaultSettings, normalizeSettings, GOALS, PHASES, allWorkouts, findWeekForDate, currentVdot } from './plan.js';
import { formatPace, formatTime, parseTime, ZONE_INFO, predictRaceTime, trainingPaces, paceGap, SPREAD } from './vdot.js';
import { todayStr, addDays, prettyDate, DAY_NAMES, DAY_SHORT, daysBetween, weekday, mondayOf, isoWeekNumber } from './dates.js';
import { loadState, saveState, exportState, hashString, emptyState } from './store.js';
import { IntervalsClient, pushWorkouts, cleanupOrphans, fetchCompleted, toIntervalsText, toEvent, eventName, explainError, saveSettingsNote, loadSettingsNote, toICS } from './intervals.js';
import { analyze, autoPaceDelta, stats, runVdot, collectRuns } from './adapt.js';
import { compactDetail, reviewRun } from './feedback.js';
import { extraToText } from './extras.js';
import { flattenSteps } from './workouts.js';
import { icon } from './icons.js';

let state = loadState();
const $app = document.getElementById('app');

const ZONE_COLORS = { ...Object.fromEntries(Object.entries(ZONE_INFO).map(([k, v]) => [k, v.color])), race: 'var(--z-race)' };
const zoneColor = (z) => ZONE_COLORS[z] || 'var(--muted)';
/** Achtergrondkleur (met leesbare tekst erop) voor het kleurvlak van een training. */
const fieldStyle = (z) => `--field:var(--f-${ZONE_COLORS[z] ? z : 'recovery'});--on-field:${z === 'race' ? '#16181d' : '#fff'}`;
const titleOf = (wo) => esc(wo.title.replace(/^🏁\s*/, ''));
const TYPE_LABEL = {
  easy: 'Rustig', recovery: 'Herstel', strides: 'Versnellingen', fartlek: 'Fartlek', reps: 'Snelheid', threshold: 'Drempel',
  intervals: 'Interval', racepace: 'Wedstrijdtempo', sharpener: 'Opscherpen', long: 'Duurloop', race: 'Wedstrijd',
};

// ---------- Hulpjes ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(msg, ms = 3200) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}
function persist() { saveState(state); renderSyncStatus(); scheduleSettingsSync(); }

// Instellingen automatisch in intervals.icu bewaren, zodat laptop en telefoon gelijk lopen.
let syncTimer = null;
function scheduleSettingsSync() {
  if (!state.settings || !client().configured) return;
  const h = hashString(JSON.stringify(state.settings));
  if (h === state.settingsSyncedHash) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    try {
      await saveSettingsNote(client(), state.settings, state.settings.goal.startDate);
      state.settingsSyncedHash = h;
      saveState(state);
    } catch { /* volgende keer opnieuw */ }
  }, 4000);
}
function client() { return new IntervalsClient(state.intervals); }
/** Voer een tempowijziging door en werk trainingen die al op je Garmin stonden meteen bij. */
async function changePaces(change) {
  const today = todayStr();
  const onWatch = allWorkouts(state.plan).filter((w) => w.date >= today && !state.completed[w.id] && syncedState(w) === 'synced').map((w) => w.id);
  change();
  regenerate(); persist();
  const outdated = onWatch.map(findWorkout).filter((w) => w && !w.removed && syncedState(w) === 'changed');
  if (outdated.length && client().configured) await doPush(outdated);
}
async function autoAdjustPaces() {
  if (!state.settings.autoPace?.enabled) return;
  const today = todayStr();
  const a = autoPaceDelta(state.plan, state, state.settings, today);
  if (!a) return;
  await changePaces(() => state.settings.vdotAdjustments.push({
    date: mondayOf(today), on: today, delta: a.delta, auto: true, reason: 'Automatisch: steeds sneller dan het schema',
    why: `${a.count} van je laatste ${a.of} trainingen waren sneller dan voorgeschreven, zonder dat het te zwaar was.`,
  }));
}
async function undoAdjustment(i) {
  await changePaces(() => {
    const [a] = state.settings.vdotAdjustments.splice(i, 1);
    // niet meteen opnieuw automatisch verhogen op basis van dezelfde runs
    if (a?.auto) state.settings.autoPace = { ...state.settings.autoPace, since: todayStr() };
  });
  render();
}
function garminOpts() { return { easyTarget: state.settings?.garmin?.easyTarget || 'pace' }; }
function workoutHash(wo) { return hashString(JSON.stringify(toEvent(wo, garminOpts()))); }
function allExtras() { return state.plan ? state.plan.weeks.flatMap((w) => w.extras || []) : []; }
function findExtra(id) { return allExtras().find((x) => x.id === id); }
function fmtKm(x) { return `${(Math.round(x * 10) / 10).toLocaleString('nl-NL')} km`; }
function fmtMin(m) { return m >= 60 ? `${Math.floor(m / 60)}u${String(m % 60).padStart(2, '0')}` : `${m} min`; }
function paceRange(p) { return p ? `${formatPace(p.slow)}–${formatPace(p.fast)}` : ''; }

function regenerate() {
  if (!state.settings) { state.plan = null; return; }
  const plan = generatePlan(state.settings, state.reanchor ? { reanchor: state.reanchor } : {});
  state.plan = plan.error ? null : plan;
  if (plan.error) toast(plan.error, 5000);
}

function statusOf(wo) {
  const today = todayStr();
  if (wo.removed) return 'removed';
  if (state.completed[wo.id] || state.manualDone[wo.id]) return 'done';
  if (wo.date < today) return 'missed';
  if (wo.date === today) return 'today';
  return 'planned';
}
function syncedState(wo) {
  if (!state.eventMap[wo.id]) return 'none';
  return state.pushedHash[wo.id] === workoutHash(wo) ? 'synced' : 'changed';
}
function statusChip(wo) {
  const s = statusOf(wo);
  const c = state.completed[wo.id];
  if (s === 'done') return `<span class="chip good">${icon('check')}${c ? fmtKm(c.km) : 'gedaan'}</span>`;
  if (s === 'missed') return '<span class="chip bad">gemist</span>';
  if (s === 'removed') return '<span class="chip">overgeslagen</span>';
  const sy = syncedState(wo);
  if (sy === 'synced') return `<span class="chip info" title="Staat in intervals.icu / Garmin">${icon('watch')}op Garmin</span>`;
  if (sy === 'changed') return `<span class="chip warn" title="Gewijzigd sinds verzenden">${icon('watch')}bijwerken</span>`;
  return '';
}

// ---------- Navigatie ----------
const views = { vandaag: renderToday, schema: renderSchema, stats: renderStats, tempos: renderTempos, profiel: renderProfile, koppeling: renderConnect };
function currentView() {
  const v = location.hash.replace('#', '').split('/')[0];
  return views[v] ? v : (state.plan ? 'vandaag' : 'profiel');
}
function render() {
  const v = currentView();
  document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('active', a.dataset.view === v));
  setField(null);
  views[v]();
  renderSyncStatus();
}
/** Laat de bovenbalk (en de statusbalk van de telefoon) meekleuren met de training van vandaag. */
function setField(zone) {
  document.body.classList.toggle('has-field', !!zone);
  document.body.style.cssText = !zone ? '' : zone === 'rust' ? '--field:var(--panel-2);--on-field:var(--text)' : fieldStyle(zone);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(document.querySelector('.topbar')).backgroundColor);
}
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

function renderSyncStatus() {
  const el = document.getElementById('syncStatus');
  if (!state.intervals.athleteId || !state.intervals.apiKey) { el.innerHTML = '<a href="#koppeling">Garmin niet gekoppeld</a>'; return; }
  el.textContent = state.lastSync ? `Gesynchroniseerd ${timeAgo(state.lastSync)}` : 'Gekoppeld met intervals.icu';
}
function timeAgo(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 90) return 'zojuist';
  if (s < 3600) return `${Math.round(s / 60)} min geleden`;
  if (s < 86400) return `${Math.round(s / 3600)} uur geleden`;
  return `${Math.round(s / 86400)} dagen geleden`;
}

// ---------- Weergave: training ----------
function workoutRow(wo) {
  const today = todayStr();
  const cls = ['workout'];
  if (wo.removed) cls.push('removed');
  if (wo.date === today) cls.push('today');
  if (wo.date < today) cls.push('past');
  if (statusOf(wo) === 'done') cls.push('done');
  const d = wo.date;
  return `<div class="${cls.join(' ')}" data-wo="${esc(wo.id)}" role="button" tabindex="0">
    <div class="day"><b>${DAY_SHORT[weekday(d)]}</b>${prettyDate(d, false)}</div>
    <div><div class="title">${titleOf(wo)}</div>
      <div class="meta"><span>${fmtKm(wo.km)}</span><span>${fmtMin(wo.minutes)}</span>${wo.userNote ? `<span title="Notitie">${icon('note')}</span>` : ''}${statusChip(wo)}</div></div>
    <div class="shape">${structureSvg(wo, 30)}</div>
  </div>`;
}

function bindWorkoutClicks(root = $app) {
  root.querySelectorAll('[data-wo]').forEach((el) => {
    const open = () => openWorkout(el.dataset.wo);
    el.addEventListener('click', open);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
}

const INTENSITY = { recovery: 0.25, easy: 0.4, long: 0.45, marathon: 0.6, halfMarathon: 0.65, threshold: 0.72, tenK: 0.78, race: 0.8, fiveK: 0.85, interval: 0.92, repetition: 1 };
function structureSvg(wo, h = 56, onField = false) {
  const steps = flattenSteps(wo.steps).map((s) => {
    const pace = s.pace ? (s.pace.fast + s.pace.slow) / 2 : 360;
    return { sec: s.time || (s.dist / 1000) * pace, z: s.zone, main: s.section === 'main' };
  });
  const total = steps.reduce((a, s) => a + s.sec, 0) || 1;
  let x = 0;
  const W = 600;
  return `<svg class="chart" viewBox="0 0 ${W} ${h}" preserveAspectRatio="none" style="height:${h}px" aria-hidden="true">${steps.map((s) => {
    const w = s.sec / total * W, ht = (INTENSITY[s.z] || 0.4) * (h - 2);
    const r = `<rect x="${x.toFixed(1)}" y="${(h - ht).toFixed(1)}" width="${Math.max(0.8, w - (onField ? 2 : 0.8)).toFixed(1)}" height="${ht.toFixed(1)}" ${onField ? `fill="currentColor" opacity="${s.main && (INTENSITY[s.z] || 0.4) >= (INTENSITY[wo.zone] || 0.4) ? 1 : 0.45}"` : `fill="${zoneColor(s.z)}"`}/>`;
    x += w; return r;
  }).join('')}</svg>`;
}

/** Kleurvlak met titel, cijfers en verloop van een training: bovenaan Vandaag en in het trainingsvenster. */
function trainingHead(wo, { when, tag = 'h1', actions = '', chartH = 96 }) {
  const main = flattenSteps(wo.steps).find((s) => s.section === 'main' && s.zone === wo.zone && s.pace);
  return `<div class="when">${when}</div>
    <${tag} class="field-title">${titleOf(wo)}</${tag}>
    <dl class="facts"><div><dt>Afstand</dt><dd>${fmtKm(wo.km)}</dd></div><div><dt>Duur</dt><dd>${fmtMin(wo.minutes)}</dd></div>
      ${main ? `<div><dt>${wo.type === 'easy' || wo.type === 'long' || wo.type === 'recovery' ? 'Tempo' : 'Tempo kern'}</dt><dd>${paceRange(main.pace)}</dd></div>` : ''}</dl>
    <div class="profile">${structureSvg(wo, Math.max(...flattenSteps(wo.steps).map((s) => INTENSITY[s.zone] || 0.4)) < 0.5 ? chartH * 0.6 : chartH, true)}</div>${actions}`;
}
const longDate = (d) => `${DAY_NAMES[weekday(d)].replace(/^./, (c) => c.toUpperCase())} ${prettyDate(d, false)}`;

function stepsHtml(steps) {
  const li = (s) => `<li><span class="bar" style="background:${zoneColor(s.zone)}"></span>
      <span>${esc(s.label || '')} <span class="muted small">${s.dist ? fmtKm(s.dist / 1000) : fmtDurNice(s.time)}</span></span>
      <span class="pace">${s.pace ? paceRange(s.pace) + ' /km' : ''}</span></li>`;
  return `<ul class="steps">${steps.map((s) => s.kind === 'repeat'
    ? `<li style="display:block;border:none"><div class="rep"><div class="rephead">${s.reps}× herhalen</div><ul class="steps">${s.steps.map(li).join('')}</ul></div></li>`
    : li(s)).join('')}</ul>`;
}
function fmtDurNice(sec) {
  const m = Math.floor(sec / 60), s = sec % 60;
  return m ? `${m}:${String(s).padStart(2, '0')} min` : `${s} sec`;
}

function findWorkout(id) {
  return state.plan?.weeks.flatMap((w) => w.workouts).find((w) => w.id === id);
}

function openWorkout(id) {
  const wo = findWorkout(id);
  if (!wo) return;
  const c = state.completed[wo.id];
  const st = statusOf(wo);
  const sy = syncedState(wo);
  const configured = client().configured;
  const mainPace = flattenSteps(wo.steps).filter((s) => s.section === 'main' && s.dist).map((s) => s.pace);
  let compare = '';
  if (c) {
    const targetPace = mainPace.length ? mainPace.reduce((a, p) => a + (p.fast + p.slow) / 2, 0) / mainPace.length : null;
    compare = `<div class="alert good"><b>Voltooid:</b> ${esc(c.name)}<br>
      ${fmtKm(c.km)} in ${formatTime(c.seconds)}, gemiddeld ${formatPace(c.pace)} /km${c.avgHr ? `, ${Math.round(c.avgHr)} bpm` : ''}${c.load ? `, belasting ${Math.round(c.load)}` : ''}<br>
      <span class="small">Gepland: ${fmtKm(wo.km)} (${Math.round(c.km / wo.km * 100)}%)${targetPace && wo.type === 'easy' ? `, doeltempo ${formatPace(targetPace)} /km` : ''}</span>
      ${c.url ? `<br><a href="${esc(c.url)}" target="_blank" rel="noopener">Bekijk in intervals.icu</a>` : ''}</div>`;
  }
  document.getElementById('modalBody').innerHTML = `
    <div class="field-block" style="${fieldStyle(wo.zone)}">${trainingHead(wo, { when: `${longDate(wo.date)}, ${(PHASES[wo.phase]?.label || '').toLowerCase()}`, tag: 'h2', chartH: 64 })}</div>
    ${statusChip(wo) && st !== 'done' ? `<div class="row">${statusChip(wo)}</div>` : ''}
    ${compare}
    ${c ? `<div id="runReview">${reviewHtml(c.activityId)}</div>` : ''}
    ${st === 'done' ? feedbackHtml(wo) : ''}
    <p>${esc(wo.notes || '')}</p>
    ${stepsHtml(wo.steps)}
    ${wo.userNote ? `<div class="alert info">${icon('note')} ${esc(wo.userNote)}</div>` : ''}
    <div class="row" style="margin:.8rem 0">
      ${wo.date >= todayStr() && !wo.removed ? `<button class="primary" id="mPush" ${configured ? '' : 'disabled title="Koppel eerst intervals.icu"'}>${icon('watch')}${sy === 'synced' ? 'Opnieuw naar Garmin' : 'Naar Garmin'}</button>` : ''}
      ${st !== 'done' ? `<button id="mDone">${icon('check')}Gedaan</button>` : (state.manualDone[wo.id] ? '<button id="mUndone">Niet gedaan</button>' : '')}
      <button id="mRemove">${wo.removed ? 'Toch doen' : 'Overslaan'}</button>
      ${wo.date >= todayStr() && !wo.removed && wo.type !== 'race' ? `<button id="mLight">${wo.lighter ? 'Originele training' : 'Niet fit: lichter maken'}</button>` : ''}
    </div>
    ${!configured && wo.date >= todayStr() ? '<p class="small muted">Koppel intervals.icu onder <a href="#koppeling">Garmin</a> om trainingen naar je horloge te sturen.</p>' : ''}
    <details class="plain"><summary>Verplaatsen of notitie</summary>
      <div class="grid grid-2" style="margin-top:.6rem">
        <div class="field"><label for="mDate">Nieuwe datum</label><input type="date" id="mDate" value="${wo.date}"></div>
        <div class="field"><label for="mNote">Notitie</label><input id="mNote" value="${esc(wo.userNote || '')}" placeholder="bijv. met loopgroep"></div>
      </div>
      ${swapOptions(wo)}
      <div class="row"><button id="mSave">Opslaan</button>${state.settings.overrides[wo.id] ? '<button class="ghost" id="mReset">Terug naar origineel</button>' : ''}</div>
    </details>
    <details class="plain" style="margin-top:.6rem"><summary>Workouttekst voor intervals.icu</summary>
      <pre class="code">${esc(toIntervalsText(wo))}</pre></details>`;
  showModal();
  openRunId = c?.activityId || null;
  if (c) refreshReview(c.activityId);

  const setOverride = (patch) => {
    const o = { ...(state.settings.overrides[wo.id] || {}), ...patch };
    Object.keys(o).forEach((k) => (o[k] === undefined || o[k] === '' || o[k] === false) && delete o[k]);
    if (Object.keys(o).length) state.settings.overrides[wo.id] = o; else delete state.settings.overrides[wo.id];
    regenerate(); persist();
  };
  const on = (sel, fn) => document.getElementById(sel)?.addEventListener('click', fn);
  on('mPush', async (e) => {
    e.target.disabled = true;
    await doPush([findWorkout(wo.id)]);
    closeModal(); render();
  });
  on('mDone', () => { state.manualDone[wo.id] = true; persist(); closeModal(); render(); toast('Lekker gedaan!'); });
  on('mLight', () => {
    setOverride({ lighter: wo.lighter ? undefined : true });
    closeModal(); render();
    toast(wo.lighter ? 'Originele training terug' : 'Training is nu een rustige loop. Stuur hem opnieuw naar Garmin.', 4500);
  });
  on('mUndone', () => { delete state.manualDone[wo.id]; persist(); closeModal(); render(); });
  on('mRemove', async () => {
    const removing = !wo.removed;
    setOverride({ removed: removing || undefined });
    if (removing && state.eventMap[wo.id] && client().configured) {
      try { await pushWorkouts(client(), [], state.eventMap, [wo.id]).then((m) => { state.eventMap = m; delete state.pushedHash[wo.id]; persist(); }); toast('Overgeslagen en van Garmin verwijderd'); }
      catch (err) { toast(explainError(err), 6000); }
    }
    closeModal(); render();
  });
  bindFeedback(wo);
  on('mSave', () => {
    const swapId = document.getElementById('mSwap')?.value;
    if (swapId) {
      const other = findWorkout(swapId);
      const od = other.date, wd = wo.date;
      const setDate = (w, d) => {
        const o = { ...(state.settings.overrides[w.id] || {}) };
        if (d === w.origDate) delete o.date; else o.date = d;
        if (Object.keys(o).length) state.settings.overrides[w.id] = o; else delete state.settings.overrides[w.id];
      };
      setDate(wo, od); setDate(other, wd);
      regenerate(); persist(); closeModal(); render();
      toast('Trainingen gewisseld. Stuur ze opnieuw naar Garmin om bij te werken.', 4500);
      return;
    }
    const date = document.getElementById('mDate').value;
    const note = document.getElementById('mNote').value.trim();
    setOverride({ date: date && date !== wo.origDate ? date : undefined, note: note || undefined });
    closeModal(); render();
    if (syncedState(findWorkout(wo.id)) === 'changed') toast('Opgeslagen. Stuur de training opnieuw naar Garmin om hem bij te werken.', 5000);
    else toast('Opgeslagen');
  });
  on('mReset', () => { delete state.settings.overrides[wo.id]; regenerate(); persist(); closeModal(); render(); });
}

function swapOptions(wo) {
  const week = state.plan.weeks.find((w) => w.workouts.some((x) => x.id === wo.id));
  const others = (week?.workouts || []).filter((x) => x.id !== wo.id && !x.removed && x.date >= todayStr());
  if (!others.length || wo.date < todayStr()) return '';
  return `<div class="field"><label for="mSwap">Of wissel met een andere training deze week</label><select id="mSwap"><option value="">Niet wisselen</option>
    ${others.map((x) => `<option value="${x.id}">${DAY_SHORT[weekday(x.date)]} ${prettyDate(x.date, false)}: ${esc(x.title)}</option>`).join('')}</select></div>`;
}

const FEELS = [['makkelijk', 'Makkelijk'], ['goed', 'Goed'], ['zwaar', 'Te zwaar']];
function feedbackHtml(wo) {
  const c = state.completed[wo.id];
  const fb = state.feedback[wo.id] || {};
  const rpe = fb.rpe ?? c?.rpe ?? '';
  return `<div class="panel"><b>Hoe voelde het?</b>
    <div class="row" style="margin:.4rem 0">${FEELS.map(([k, l]) => `<button class="small ${fb.feel === k ? 'primary' : ''}" data-feel="${k}">${l}</button>`).join('')}</div>
    <div class="row"><label for="fbRpe" style="margin:0">Inspanning (RPE 1–10)</label>
      <select id="fbRpe" style="width:auto"><option value="">-</option>${Array.from({ length: 10 }, (_, i) => `<option ${Number(rpe) === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></div>
    <div class="hint">De coach gebruikt dit om je tempo's bij te sturen.</div></div>`;
}
function bindFeedback(wo) {
  const save = (patch) => { state.feedback[wo.id] = { ...(state.feedback[wo.id] || {}), ...patch, date: wo.date }; persist(); redrawReview(state.completed[wo.id]?.activityId); };
  document.querySelectorAll('[data-feel]').forEach((b) => b.addEventListener('click', () => {
    save({ feel: b.dataset.feel });
    document.querySelectorAll('[data-feel]').forEach((x) => x.classList.toggle('primary', x === b));
    toast('Bedankt!', 1500);
  }));
  document.getElementById('fbRpe')?.addEventListener('change', (e) => save({ rpe: Number(e.target.value) || null }));
}

// ---------- Feedback op een gelopen run ----------
function findRun(activityId) {
  return collectRuns(state.plan, state).find((r) => String(r.activityId) === String(activityId));
}
function review(run) {
  return reviewRun(run, { runs: collectRuns(state.plan, state), details: state.runDetails, maxHr: state.plan.summary.maxHr });
}
const VERDICT = { op: 'op tempo', snel: 'sneller', traag: 'langzamer' };
function reviewHtml(activityId) {
  const run = findRun(activityId);
  if (!run) return '';
  const r = review(run);
  const table = (rows, head) => `<table><thead><tr>${head.map((h, i) => `<th${i ? ' class="num"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((c) => `<tr>${c.map((x, i) => `<td${i ? ' class="num"' : ''}>${x}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  return `<section class="review"><h3>${esc(r.title)}</h3>
    <dl>${r.lines.map((l) => `<div><dt>${esc(l.label)}</dt><dd>${esc(l.text)}</dd></div>`).join('')}</dl>
    ${r.tip ? `<p class="tip"><b>Voor de volgende keer:</b> ${esc(r.tip)}</p>` : ''}
    ${r.blocks ? `<details class="plain"><summary>Snelle blokken</summary>${table(r.blocks.map((b, i) => [i + 1, `${formatPace(b.pace)} /km`, b.hr || '–', VERDICT[b.verdict]]), ['Blok', 'Tempo', 'Hartslag', 'Doel'])}</details>` : ''}
    ${r.splits ? `<details class="plain"><summary>Kilometertijden</summary>${table(r.splits.map((s, i) => [s.m >= 950 ? i + 1 : `laatste ${s.m} m`, `${formatPace(s.pace)} /km`, s.hr || '–']), ['Km', 'Tempo', 'Hartslag'])}</details>` : ''}</section>`;
}
function redrawReview(activityId) {
  const box = document.getElementById('runReview');
  if (box && activityId) box.innerHTML = reviewHtml(activityId);
}
/** Kilometertijden en rondes van één run ophalen. De geplande stappen gaan mee, zodat de feedback klopt als je schema later wijzigt. */
async function loadRunDetail(run) {
  const c = client();
  const [streams, laps] = await Promise.allSettled([c.getActivityStreams(run.activityId), c.getActivityIntervals(run.activityId)]);
  if (streams.status === 'rejected' && laps.status === 'rejected') return false;
  const old = state.runDetails[run.activityId];
  state.runDetails[run.activityId] = {
    ...compactDetail(streams.value, laps.value), woId: run.planned?.id || null,
    steps: old && old.woId === run.planned?.id ? old.steps : run.planned?.steps || null,
  };
  return true;
}
const needsDetail = (run) => client().configured && run?.activityId && (!state.runDetails[run.activityId] || state.runDetails[run.activityId].woId !== (run.planned?.id || null));
async function refreshReview(activityId) {
  const run = findRun(activityId);
  if (!needsDetail(run) || !(await loadRunDetail(run))) return;
  persist();
  if (document.getElementById('runReview')?.isConnected && openRunId === activityId) redrawReview(activityId);
}
let openRunId = null;
/** Een losse run (niet in het schema) openen. */
function openRun(activityId) {
  const run = findRun(activityId);
  if (!run) return;
  if (run.planned) { openWorkout(run.planned.id); return; }
  openRunId = activityId;
  document.getElementById('modalBody').innerHTML = `<div class="muted small">${prettyDate(run.date)}</div><h2>${esc(run.name)}</h2>
    <p>${fmtKm(run.km)} in ${formatTime(run.seconds)}, gemiddeld ${formatPace(run.pace)} /km</p>
    <div id="runReview">${reviewHtml(activityId)}</div>
    ${run.url ? `<p><a href="${esc(run.url)}" target="_blank" rel="noopener">Bekijk in intervals.icu</a></p>` : ''}`;
  showModal();
  refreshReview(activityId);
}
/** Kaart op Vandaag met de feedback op je laatste run, tot je hem wegklikt of twee dagen later. */
function lastRunCard() {
  const run = collectRuns(state.plan, state).at(-1);
  if (!run?.activityId || daysBetween(run.date, todayStr()) > 2 || state.dismissed[`run-${run.activityId}`]) return '';
  const r = review(run);
  return `<section class="card review"><div class="row between keep"><h2>${esc(r.title)}</h2>
      <button class="ghost small" id="hideRun" data-run="${esc(run.activityId)}" aria-label="Verbergen">${icon('close')}</button></div>
    <p class="muted">Je laatste run, ${prettyDate(run.date)}, ${fmtKm(run.km)}</p>
    ${r.lines.slice(0, 2).map((l) => `<p>${esc(l.text)}</p>`).join('')}
    <button class="small" data-run-open="${esc(run.activityId)}">Bekijk alle feedback</button></section>`;
}
function bindRunClicks(root = $app) {
  root.querySelectorAll('[data-run-open]').forEach((el) => el.addEventListener('click', () => openRun(el.dataset.runOpen)));
}

function showModal() {
  const m = document.getElementById('modal');
  m.hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeModal() {
  document.getElementById('modal').hidden = true;
  document.body.style.overflow = '';
}
document.getElementById('modal').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

// ---------- Vandaag ----------
function renderToday() {
  if (!state.plan) {
    $app.innerHTML = `<div class="card empty"><h1>Welkom bij je eigen loopschema</h1>
      <p class="muted">Vul je gegevens en je doel in, dan maakt de app een schema dat precies bij jou past. Met je afwezige weken erin verwerkt.</p>
      <a class="btn primary" href="#profiel">Schema maken</a></div>`;
    return;
  }
  const plan = state.plan;
  const today = todayStr();
  const s = plan.summary;
  const all = allWorkouts(plan);
  const todayWo = all.find((w) => w.date === today);
  const next = all.filter((w) => w.date > today).slice(0, 4);
  const week = findWeekForDate(plan, today) || (today < plan.summary.startDate ? plan.weeks[0] : plan.weeks.at(-1));
  const weekWos = week.workouts.filter((w) => !w.removed);
  const doneKm = weekWos.reduce((a, w) => a + (state.completed[w.id]?.km || (state.manualDone[w.id] ? w.km : 0)), 0);
  const daysToRace = s.raceDate ? daysBetween(today, s.raceDate) : null;
  const pending = all.filter((w) => w.date >= today && w.date <= addDays(today, 13) && syncedState(w) !== 'synced');

  let hero;
  if (today < s.startDate) {
    setField('rust');
    hero = `<section class="hero"><div class="when">Je schema start ${prettyDate(s.startDate)}</div><h1 class="field-title">Nog ${daysBetween(today, s.startDate)} dagen</h1>
      <p>Blijf tot die tijd rustig lopen zoals je gewend bent.</p></section>`;
  } else if (todayWo && !todayWo.removed) {
    setField(todayWo.zone);
    hero = `<section class="hero">${trainingHead(todayWo, { when: `Vandaag, ${longDate(today).toLowerCase()}`, actions: `<div class="row"><button class="on-field" data-open="${todayWo.id}">Bekijk training</button>${statusChip(todayWo)}</div>` })}</section>`;
  } else {
    const n = next[0];
    setField('rust');
    hero = `<section class="hero"><div class="when">Vandaag, ${longDate(today).toLowerCase()}</div><h1 class="field-title">Rustdag</h1>
      <p>${n ? `${DAY_NAMES[weekday(n.date)].replace(/^./, (c) => c.toUpperCase())} loop je weer: <b>${titleOf(n)}</b>, ${fmtKm(n.km)}.` : 'Geen trainingen meer gepland.'}</p></section>`;
  }

  const insights = analyze(plan, state, state.settings, today);
  const todayExtras = (week.extras || []).filter((x) => x.date === today);
  $app.innerHTML = `
    ${hero}
    ${todayExtras.length ? `<div class="card tight">${todayExtras.map(extraRow).join('')}</div>` : ''}
    ${lastRunCard()}
    ${insights.map(insightCard).join('')}
    <section class="card">
      <div class="row between"><h2>Deze week</h2><span class="muted">${prettyDate(week.start, false)} – ${prettyDate(week.end, false)}</span></div>
      ${weekStrip(week)}
      <p class="weeksum"><b>${fmtKm(doneKm)}</b> van ${fmtKm(week.plannedKm)} gelopen</p>
      ${week.notes.length ? `<ul class="notes">${week.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    </section>
    <section class="card">
      <div class="row between keep"><h2>${s.isRace ? (daysToRace > 0 ? `Nog ${daysToRace} ${daysToRace === 1 ? 'dag' : 'dagen'} tot ${esc(state.settings.goal.raceName || s.goal.label)}` : daysToRace === 0 ? 'Vandaag is je wedstrijd' : 'Je wedstrijd zit erop') : esc(s.goal.label)}</h2>
        <a href="#schema">Heel schema</a></div>
      <div class="road" role="img" aria-label="Week ${week.index + 1} van ${plan.weeks.length}">${plan.weeks.map((w) => `<i class="${w.index < week.index ? 'past' : w.index === week.index ? 'now' : ''}${w.status === 'absent' ? ' gone' : ''}"></i>`).join('')}</div>
      <div class="row between muted"><span>Week ${week.index + 1} van ${plan.weeks.length}, ${PHASES[week.phase]?.label.toLowerCase()}${week.kind === 'recovery' ? ', herstelweek' : ''}</span>
        <span>VDOT ${(week.vdot || s.vdot).toFixed(1).replace('.', ',')}${s.goalVdot ? `, doel ${s.goalVdot.toFixed(1).replace('.', ',')}` : ''}</span></div>
    </section>
    ${pending.length && client().configured ? `<div class="alert info row between"><span>${pending.length} training(en) in de komende 2 weken staan nog niet (actueel) op je Garmin.</span><button class="small primary" id="pushSoon">Nu versturen</button></div>` : ''}
    ${!client().configured ? `<div class="alert info">Koppel je Garmin via intervals.icu om trainingen met één klik naar je horloge te sturen. <a href="#koppeling">Instellen</a></div>` : ''}
    <div class="grid grid-2">
      <div class="card"><h2>Komende trainingen</h2>${next.length ? next.map((w) => workoutRow(w)).join('') : '<p class="muted">Geen trainingen meer gepland.</p>'}</div>
      <div class="card"><div class="row between"><h2>Recent gelopen</h2>${client().configured ? `<button class="small" id="syncNow">${icon('refresh')}Ophalen</button>` : ''}</div>${recentHtml()}</div>
    </div>`;
  bindWorkoutClicks();
  bindExtraClicks();
  bindInsights();
  bindRunClicks();
  document.getElementById('hideRun')?.addEventListener('click', (e) => { state.dismissed[`run-${e.currentTarget.dataset.run}`] = true; persist(); render(); });
  $app.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openWorkout(b.dataset.open)));
  document.getElementById('pushSoon')?.addEventListener('click', async (e) => { e.target.disabled = true; await doPush(pending); render(); });
  document.getElementById('syncNow')?.addEventListener('click', async (e) => { e.target.disabled = true; await doFetch(); render(); });
}

function insightCard(x) {
  return `<div class="alert ${x.level === 'good' ? 'good' : x.level === 'warn' ? 'warn' : 'info'}" data-insight="${esc(x.id)}">
    <div class="row between"><b>${esc(x.title.replace(/\s*🏁/, ''))}</b><button class="ghost small" data-dismiss="${esc(x.id)}" aria-label="Verbergen">${icon('close')}</button></div>
    <div>${esc(x.text)}</div>
    ${x.action ? `<div class="row" style="margin-top:.5rem"><button class="small primary" data-act="${esc(x.id)}">${esc(x.action.label)}</button></div>` : ''}</div>`;
}

function bindInsights() {
  const today = todayStr();
  const list = analyze(state.plan, state, state.settings, today);
  $app.querySelectorAll('[data-dismiss]').forEach((b) => b.addEventListener('click', () => {
    state.dismissed[b.dataset.dismiss] = true; persist(); render();
  }));
  $app.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => {
    const x = list.find((i) => i.id === b.dataset.act);
    if (!x) return;
    if (x.action.type === 'vdot') {
      state.settings.vdotAdjustments.push({ date: mondayOf(today), on: today, delta: x.action.delta, reason: x.title });
      state.dismissed[x.id] = true;
      regenerate(); persist(); render();
      toast(`Tempo's aangepast. Stuur je komende trainingen opnieuw naar Garmin om ze bij te werken.`, 5000);
    } else if (x.action.type === 'undoAuto') {
      undoAdjustment(state.settings.vdotAdjustments.findLastIndex((a) => a.auto));
    } else if (x.action.type === 'adjust') {
      state.dismissed[x.id] = true; persist();
      location.hash = '#schema'; setTimeout(openAdjustDialog, 60);
    }
  }));
}

function extraRow(x) {
  const done = state.extrasDone[x.id];
  return `<div class="workout extra ${done ? 'done' : ''}" data-extra="${esc(x.id)}" role="button" tabindex="0">
    <div class="day"><b>${DAY_SHORT[weekday(x.date)]}</b>${prettyDate(x.date, false)}</div>
    <div><div class="title">${esc(x.title)}</div>
      <div class="meta"><span>${x.minutes} min</span>${x.afterRun ? '<span>na het lopen</span>' : ''}${x.optional ? '<span>optioneel</span>' : ''}${done ? `<span class="chip good">${icon('check')}gedaan</span>` : ''}</div></div>
    <div class="shape word">${x.type === 'mobility' ? 'mobiliteit' : 'kracht'}</div></div>`;
}

function bindExtraClicks(root = $app) {
  root.querySelectorAll('[data-extra]').forEach((el) => {
    const open = () => openExtra(el.dataset.extra);
    el.addEventListener('click', open);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
}

function openExtra(id) {
  const x = findExtra(id);
  if (!x) return;
  const done = state.extrasDone[x.id];
  document.getElementById('modalBody').innerHTML = `
    <div class="muted small">${longDate(x.date)}, ongeveer ${x.minutes} min</div>
    <h2>${esc(x.title)}</h2>
    <p>${esc(x.notes)}</p>
    <table><thead><tr><th>Oefening</th><th class="num">Sets × herh.</th></tr></thead><tbody>
    ${x.exercises.map((e) => `<tr><td><b>${esc(e.name)}</b><br><span class="small muted">${esc(e.how)}</span><br><span class="small" style="color:var(--accent-2)">${esc(e.target)}</span></td><td class="num nowrap">${e.sets}× ${esc(e.reps)}</td></tr>`).join('')}
    </tbody></table>
    <div class="row" style="margin-top:.8rem"><button class="primary" id="xDone">${done ? 'Niet gedaan' : 'Gedaan'}</button></div>`;
  showModal();
  document.getElementById('xDone').addEventListener('click', () => {
    if (done) delete state.extrasDone[x.id]; else state.extrasDone[x.id] = true;
    persist(); closeModal(); render();
  });
}

function weekStrip(week) {
  const today = todayStr();
  const max = Math.max(...week.workouts.filter((w) => !w.removed).map((w) => w.km), 1);
  return `<div class="weekstrip">${Array.from({ length: 7 }, (_, i) => {
    const d = addDays(week.start, i);
    const wo = week.workouts.find((w) => w.date === d && !w.removed);
    const st = wo ? statusOf(wo) : null;
    const inner = `<span class="col">${wo ? `<span class="kms">${Math.round(wo.km)}</span><span class="pillar ${st}" style="height:${Math.round(18 + wo.km / max * 62)}%;--c:${zoneColor(wo.zone)}">${st === 'done' ? icon('check') : ''}</span>` : '<span class="none"></span>'}</span>
      <span class="dn">${DAY_SHORT[i]}</span><b>${Number(d.slice(8))}</b>`;
    const label = `${longDate(d)}: ${wo ? `${titleOf(wo)}, ${fmtKm(wo.km)}${st === 'done' ? ', gedaan' : st === 'missed' ? ', gemist' : ''}` : 'rust'}`;
    return `<div class="d ${d === today ? 'today' : ''} ${wo ? 'has' : ''}" ${wo ? `data-wo="${wo.id}" role="button" tabindex="0"` : ''} title="${label}" ${wo ? `aria-label="${label}"` : ''}>${inner}</div>`;
  }).join('')}</div>`;
}

function recentHtml() {
  const plan = state.plan;
  const items = [];
  for (const w of allWorkouts(plan)) if (state.completed[w.id]) items.push({ ...state.completed[w.id], planned: w });
  for (const u of state.unplanned || []) items.push({ ...u, planned: null });
  items.sort((a, b) => (a.date < b.date ? 1 : -1));
  if (!items.length) return `<p class="muted">${client().configured ? 'Nog geen runs opgehaald.' : 'Koppel intervals.icu om je gelopen trainingen hier te zien.'}</p>`;
  return `<table><tbody>${items.slice(0, 6).map((a) => `<tr ${a.planned ? `data-wo="${a.planned.id}"` : `data-run-open="${esc(a.activityId)}"`} style="cursor:pointer">
    <td><b>${prettyDate(a.date)}</b><br><span class="small muted">${esc(a.planned ? a.planned.title : a.name + ' (ongepland)')}</span></td>
    <td class="num">${fmtKm(a.km)}<br><span class="small muted">${formatPace(a.pace)} /km</span></td></tr>`).join('')}</tbody></table>`;
}

// ---------- Schema ----------
function renderSchema() {
  if (!state.plan) { location.hash = '#profiel'; return; }
  const plan = state.plan, s = plan.summary, today = todayStr();
  const maxKm = Math.max(...plan.weeks.map((w) => w.plannedKm), 1);
  const curWeek = findWeekForDate(plan, today);
  const all = allWorkouts(plan);
  const future = all.filter((w) => w.date >= today);
  const changed = future.filter((w) => syncedState(w) === 'changed').length;
  const orphaned = Object.keys(state.eventMap).filter((id) => { const w = findWorkout(id); return !w || w.removed; });

  $app.innerHTML = `
    <div class="row between" style="margin-bottom:.6rem">
      <div><h1>${esc(state.settings.goal.raceName || s.goal.label)}</h1>
        <div class="muted small">${prettyDate(s.startDate)} – ${prettyDate(s.endDate)}, ${s.nWeeks} weken, ${fmtKm(s.totalKm)} totaal</div></div>
      <div class="row">
        <button id="pushAll" class="primary" ${client().configured ? '' : 'disabled title="Koppel eerst intervals.icu"'}>${icon('watch')}Schema naar Garmin</button>
        <button id="adjust" title="Pas de komende weken aan op wat je echt gelopen hebt">${icon('adjust')}Bijstellen</button>
        <div class="seg"><label><input type="radio" name="sv" value="lijst" ${state.view?.schema !== 'kalender' ? 'checked' : ''}>Lijst</label><label><input type="radio" name="sv" value="kalender" ${state.view?.schema === 'kalender' ? 'checked' : ''}>Kalender</label></div>
      </div>
    </div>
    ${plan.warnings.map((w) => `<div class="alert warn">${esc(w)}</div>`).join('')}
    ${changed || orphaned.length ? `<div class="alert info">${changed ? `${changed} training(en) zijn gewijzigd sinds je ze naar Garmin stuurde. ` : ''}${orphaned.length ? `${orphaned.length} oude training(en) moeten nog van Garmin af. ` : ''}Klik op "Schema naar Garmin" om bij te werken.</div>` : ''}
    <div class="card">
      <div class="grid grid-4">
        <div class="stat"><div class="label">Voorspelling nu</div><div class="value">${formatTime(s.predictedNow)}</div><div class="sub">${esc(s.goal.label)}</div></div>
        <div class="stat"><div class="label">Verwacht op wedstrijddag</div><div class="value">${formatTime(s.predictedRace)}</div><div class="sub">bij goed volgen van het schema</div></div>
        <div class="stat"><div class="label">${s.goalVdot ? 'Doeltijd' : 'Piekvolume'}</div><div class="value">${s.goalVdot ? formatTime(state.settings.goal.targetTime) : fmtKm(s.peakVol)}</div><div class="sub">${s.feasibility ? esc(s.feasibility.level) : 'per week'}</div></div>
        <div class="stat"><div class="label">${s.isRace ? 'Wedstrijdtempo' : 'Trainingsweken'}</div><div class="value">${s.isRace ? formatPace(s.racePace) : s.trainingWeeks}</div><div class="sub">${s.isRace ? 'per km' : 'zonder afwezigheid'}</div></div>
      </div>
      ${s.feasibility ? `<p class="small" style="margin-top:.7rem">${esc(s.feasibility.text)}</p>` : ''}
      <div class="volume-chart" title="Weekvolume">${plan.weeks.map((w) => {
    const done = w.workouts.reduce((a, x) => a + (state.completed[x.id]?.km || (state.manualDone[x.id] ? x.km : 0)), 0);
    const anyDone = w.start <= today;
    return `<div class="vbar ${curWeek && w.index === curWeek.index ? 'cur' : ''}" data-week="${w.index}" title="Week ${w.index + 1}: ${w.plannedKm} km gepland${anyDone ? `, ${Math.round(done * 10) / 10} km gelopen` : ''}" style="height:${Math.max(2, w.plannedKm / maxKm * 100)}%">
        <div class="done" style="height:${w.plannedKm ? Math.min(100, done / w.plannedKm * 100) : 0}%"></div></div>`;
  }).join('')}</div>
      ${phaseStrip(plan)}
    </div>
    ${state.view?.schema === 'kalender' ? calendarHtml(plan) : plan.weeks.map((w, i) => `${w.phase !== plan.weeks[i - 1]?.phase ? `<h2 class="phase">${PHASES[w.phase].label}<small>${esc(PHASES[w.phase].desc)}</small></h2>` : ''}${weekCard(w, curWeek)}`).join('')}`;
  bindWorkoutClicks();
  bindExtraClicks();
  $app.querySelectorAll('input[name="sv"]').forEach((r) => r.addEventListener('change', () => { state.view = { ...(state.view || {}), schema: r.value }; persist(); render(); }));
  $app.querySelectorAll('.vbar').forEach((b) => b.addEventListener('click', () => {
    const el = document.getElementById(`week-${b.dataset.week}`);
    el.open = true; el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  $app.querySelectorAll('[data-busy]').forEach((b) => b.addEventListener('click', () => toggleBusy(plan.weeks[Number(b.dataset.busy)])));
  document.getElementById('pushAll').addEventListener('click', () => openPushDialog());
  document.getElementById('adjust').addEventListener('click', () => openAdjustDialog());
  if (curWeek && state.view?.schema !== 'kalender') setTimeout(() => document.getElementById(`week-${curWeek.index}`)?.scrollIntoView({ block: 'center' }), 0);
}

/** Fasenamen onder een weekgrafiek, elk zo breed als het aantal weken dat de fase duurt. */
function phaseStrip(plan) {
  const runs = [];
  for (const w of plan.weeks) { if (runs.at(-1)?.phase === w.phase) runs.at(-1).n++; else runs.push({ phase: w.phase, n: 1 }); }
  return `<div class="phases">${runs.map((r) => `<span style="flex:${r.n}">${PHASES[r.phase].label}</span>`).join('')}</div>`;
}

function calendarHtml(plan) {
  const today = todayStr();
  return `<div class="card cal"><div class="cal-grid cal-head"><div></div>${DAY_SHORT.map((d) => `<div>${d}</div>`).join('')}</div>
    ${plan.weeks.map((w) => `<div class="cal-grid ${w.status === 'absent' ? 'absent' : ''}">
      <div class="cal-wk" title="${PHASES[w.phase].label}"><b>${w.index + 1}</b><span>${Math.round(w.plannedKm)}k</span></div>
      ${Array.from({ length: 7 }, (_, i) => {
    const d = addDays(w.start, i);
    const wo = w.workouts.find((x) => x.date === d && !x.removed);
    const ex = (w.extras || []).filter((x) => x.date === d);
    const st = wo ? statusOf(wo) : null;
    return `<div class="cal-day ${d === today ? 'today' : ''} ${wo ? 'has' : ''}" ${wo ? `data-wo="${wo.id}"` : ''}>
          <span class="cal-date">${Number(d.slice(8))}${d.slice(8) === '01' ? `<span class="hide-sm"> ${prettyDate(d, false).split(' ')[1]}</span>` : ''}</span>
          ${wo ? `<span class="cal-wo" ><i class="dot" style="background:${zoneColor(wo.zone)}"></i>${st === 'done' ? icon('check') : st === 'missed' ? icon('close') : ''}<span class="cal-type">${esc(TYPE_LABEL[wo.type] || wo.type)}</span><b>${String(Math.round(wo.km * 10) / 10).replace('.', ',')}</b></span>` : ''}
          ${ex.map((x) => `<span class="cal-ex" title="${esc(x.title)}">${x.type === 'mobility' ? 'mob' : 'kracht'}</span>`).join('')}</div>`;
  }).join('')}</div>`).join('')}</div>`;
}

function weekCard(w, curWeek) {
  const today = todayStr();
  const isCur = curWeek && w.index === curWeek.index;
  const kindChip = {
    recovery: '<span class="chip info">herstelweek</span>', return: '<span class="chip warn">terugkeer</span>', limited: '<span class="chip warn">beperkt</span>',
    race: '<span class="chip">wedstrijd</span>', taper: '<span class="chip">taper</span>',
  }[w.kind] || '';
  const statusChipW = w.status === 'absent' ? '<span class="chip warn">afwezig</span>' : w.status === 'partial' ? '<span class="chip warn">deels afwezig</span>' : '';
  const open = isCur || (!curWeek && w.index === 0) || (w.end >= today && w.start <= addDays(today, 7));
  return `<details class="card week ${isCur ? 'current' : ''} ${w.status === 'absent' ? 'absent' : ''}" id="week-${w.index}" ${open ? 'open' : ''}>
    <summary><span class="wk">Week ${w.index + 1}</span><span class="muted dates">${prettyDate(w.start, false)} – ${prettyDate(w.end, false)}<span class="hide-sm">, kalenderweek ${isoWeekNumber(w.start)}</span></span>
      <span class="chips">${kindChip}${statusChipW}</span>
      <span class="mini" aria-hidden="true">${w.workouts.filter((x) => !x.removed).map((x) => `<i style="background:${zoneColor(x.zone)}"></i>`).join('')}</span>
      <span class="km">${fmtKm(w.plannedKm)}</span></summary>
    <div class="body">
      ${w.notes.length ? `<ul class="notes">${w.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
      ${w.end >= today && w.workouts.length > 2 ? `<div class="row busy"><button class="small" data-busy="${w.index}">${state.settings.busyWeeks?.[w.start] ? 'Normale week' : 'Drukke week: alleen de belangrijkste trainingen'}</button></div>` : ''}
      ${[...w.workouts.map((x) => ({ d: x.date, o: 0, h: workoutRow(x) })), ...(w.extras || []).map((x) => ({ d: x.date, o: 1, h: extraRow(x) }))]
    .sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.o - b.o)).map((x) => x.h).join('') || '<p class="muted small">Geen trainingen deze week.</p>'}
    </div></details>`;
}

function toggleBusy(week) {
  const busy = state.settings.busyWeeks || (state.settings.busyWeeks = {});
  const today = todayStr();
  const keepTypes = new Set(['long', 'race', 'racepace', 'threshold', 'intervals', 'sharpener']);
  if (busy[week.start]) {
    for (const id of busy[week.start]) {
      const o = state.settings.overrides[id];
      if (o) { delete o.removed; if (!Object.keys(o).length) delete state.settings.overrides[id]; }
    }
    delete busy[week.start];
    toast('Week weer normaal');
  } else {
    const live = week.workouts.filter((w) => !w.removed && w.date >= today);
    // houd de duurloop en de belangrijkste zware training; de rest valt weg
    const hard = live.filter((w) => keepTypes.has(w.type) && w.type !== 'long');
    const keep = new Set(live.filter((w) => w.type === 'long' || w.type === 'race').map((w) => w.id));
    if (hard[0]) keep.add(hard[0].id);
    if (keep.size === 0 && live[0]) keep.add(live[0].id);
    const drop = live.filter((w) => !keep.has(w.id)).map((w) => w.id);
    for (const id of drop) state.settings.overrides[id] = { ...(state.settings.overrides[id] || {}), removed: true };
    busy[week.start] = drop;
    toast(`${drop.length} training(en) overgeslagen. Je houdt de belangrijkste over.`, 4000);
  }
  regenerate(); persist(); render();
}

function openPushDialog() {
  const today = todayStr();
  const all = allWorkouts(state.plan).filter((w) => w.date >= today);
  const soon = all.filter((w) => w.date <= addDays(today, 13));
  document.getElementById('modalBody').innerHTML = `<h2>Trainingen naar Garmin sturen</h2>
    <p>De trainingen gaan naar je intervals.icu-agenda. intervals.icu zet ze daarna automatisch door naar Garmin Connect, waarna ze op je horloge staan bij <i>Training → Trainingskalender</i> of <i>Workouts</i>.</p>
    <div class="stack">
      <button class="primary" id="pSoon">Komende 2 weken (${soon.length} trainingen)</button>
      <button id="pAll">Hele resterende schema (${all.length} trainingen)</button>
    </div>
    <p class="small muted" style="margin-top:.8rem">Al verstuurde trainingen worden bijgewerkt in plaats van dubbel gezet. Overgeslagen of verwijderde trainingen worden van je Garmin gehaald.</p>`;
  showModal();
  document.getElementById('pSoon').addEventListener('click', async (e) => { e.target.disabled = true; await doPush(soon); closeModal(); render(); });
  document.getElementById('pAll').addEventListener('click', async (e) => { e.target.disabled = true; await doPush(all); closeModal(); render(); });
}

function openAdjustDialog() {
  const today = todayStr();
  const from = addDays(today, -14);
  const recent = Object.values(state.completed).concat(state.unplanned || []).filter((a) => a.date >= from && a.date < today);
  const km2w = recent.reduce((a, x) => a + x.km, 0);
  const longest = Math.max(0, ...recent.map((a) => a.km));
  document.getElementById('modalBody').innerHTML = `<h2>Schema bijstellen</h2>
    <p>Liep het anders dan gepland, bijvoorbeeld door ziekte of een onverwachte oefening? Pas dan de komende weken aan op wat je de laatste twee weken echt gelopen hebt. Afgelopen weken blijven zoals ze waren.</p>
    <div class="grid grid-2">
      <div class="field"><label for="aKm">Gemiddeld per week (afgelopen 2 weken)</label><input id="aKm" type="number" step="0.5" min="0" value="${recent.length ? Math.round(km2w / 2 * 2) / 2 : ''}" placeholder="km"><div class="hint">${recent.length ? `Op basis van ${recent.length} opgehaalde runs.` : 'Geen opgehaalde runs gevonden, vul zelf in.'}</div></div>
      <div class="field"><label for="aLong">Langste recente loop (km)</label><input id="aLong" type="number" step="0.5" min="0" value="${longest || ''}"></div>
    </div>
    <div class="field"><label for="aRace">Recente wedstrijd of tijdrit (optioneel, past je tempo's aan)</label>
      <div class="row"><select id="aRaceDist" style="width:auto">${raceDistOptions(5000)}</select><input id="aRaceTime" placeholder="mm:ss of u:mm:ss" style="width:10rem"></div></div>
    <div class="row"><button class="primary" id="aGo">Bijstellen vanaf deze week</button>${state.reanchor ? '<button class="ghost" id="aClear">Bijstelling ongedaan maken</button>' : ''}</div>`;
  showModal();
  document.getElementById('aGo').addEventListener('click', () => {
    const vol = Number(document.getElementById('aKm').value) || null;
    const longKm = Number(document.getElementById('aLong').value) || null;
    const t = parseTime(document.getElementById('aRaceTime').value);
    const dist = Number(document.getElementById('aRaceDist').value);
    let vdot = null;
    if (isFinite(t) && t > 0) {
      const tmp = normalizeSettings({ ...state.settings, fitness: { ...state.settings.fitness, method: 'race', raceDistance: dist, raceTime: t } });
      vdot = currentVdot(tmp);
    }
    const prev = JSON.parse(JSON.stringify(state.plan.weeks));
    state.reanchor = { fromDate: mondayOf(today), vol, longKm, vdot };
    regenerate();
    // afgelopen weken ongewijzigd laten
    state.plan.weeks = state.plan.weeks.map((w, i) => (w.end < mondayOf(today) && prev[i] ? prev[i] : w));
    persist(); closeModal(); render();
    toast('Schema bijgesteld. Vergeet niet de wijzigingen naar Garmin te sturen.', 5000);
  });
  document.getElementById('aClear')?.addEventListener('click', () => { delete state.reanchor; regenerate(); persist(); closeModal(); render(); });
}

// ---------- Synchronisatie-acties ----------
async function doPush(workouts) {
  const c = client();
  if (!c.configured) { toast('Koppel eerst intervals.icu'); location.hash = '#koppeling'; return; }
  const today = todayStr();
  const toSend = workouts.filter((w) => w && !w.removed && w.date >= today);
  const pushExtras = !!state.settings.garmin?.pushExtras;
  if (pushExtras && toSend.length) {
    const lo = toSend.reduce((a, w) => (w.date < a ? w.date : a), toSend[0].date);
    const hi = toSend.reduce((a, w) => (w.date > a ? w.date : a), toSend[0].date);
    toSend.push(...allExtras().filter((x) => x.date >= lo && x.date <= hi && !x.optional));
  }
  const removed = Object.keys(state.eventMap).filter((id) => {
    if (id.startsWith('x')) { const x = findExtra(id); return (!x || !pushExtras) && (!x || x.date >= today); }
    const w = findWorkout(id); return (!w || w.removed) && (!w || w.date >= today);
  });
  try {
    toast(`Bezig met versturen van ${toSend.length} training(en)…`, 10000);
    state.eventMap = await pushWorkouts(c, toSend, state.eventMap, removed, garminOpts());
    for (const w of toSend) state.pushedHash[w.id] = workoutHash(w);
    for (const id of removed) delete state.pushedHash[id];
    // trainingen uit een oud schema (of van een ander apparaat) opruimen
    try {
      const keep = [...allWorkouts(state.plan).map((w) => w.id), ...(pushExtras ? allExtras().filter((x) => !x.optional).map((x) => x.id) : [])];
      const n = await cleanupOrphans(c, keep, today, addDays(state.plan.summary.endDate, 7));
      if (n) toast(`${n} verouderde training(en) van Garmin verwijderd`, 3000);
    } catch { /* opruimen is niet kritiek */ }
    state.lastPush = new Date().toISOString();
    persist();
    toast(`${toSend.length} training(en) naar intervals.icu gestuurd. Ze verschijnen zo in Garmin Connect.`, 5000);
  } catch (e) {
    toast(explainError(e), 8000);
  }
}

async function doFetch(silent = false) {
  const c = client();
  if (!c.configured || !state.plan) return;
  try {
    const all = allWorkouts(state.plan);
    const from = state.plan.summary.startDate;
    const res = await fetchCompleted(c, all.filter((w) => w.date <= todayStr()), state.eventMap, from);
    state.completed = res.matched;
    state.unplanned = res.unplanned;
    state.lastSync = new Date().toISOString();
    persist();
    if (!silent) toast(`${Object.keys(res.matched).length} voltooide training(en) gekoppeld${res.unplanned.length ? `, ${res.unplanned.length} losse run(s)` : ''}.`);
    await autoAdjustPaces();
    // details voor de feedback, alleen van je laatste runs; oudere volgen als je ze opent
    const recent = collectRuns(state.plan, state).filter((r) => needsDetail(r) && daysBetween(r.date, todayStr()) <= 14).slice(-6);
    if (recent.length && (await Promise.all(recent.map(loadRunDetail))).some(Boolean)) persist();
  } catch (e) {
    if (!silent) toast(explainError(e), 8000);
  }
}

// ---------- Statistieken ----------
function svgBars(weekly, maxKm, curIdx) {
  const W = window.innerWidth < 700 ? 420 : 720, H = 200, pl = 34, pb = 22, pt = 8;
  const n = weekly.length, bw = (W - pl - 6) / n;
  const y = (v) => pt + (H - pt - pb) * (1 - v / maxKm);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(maxKm * f));
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Kilometers per week, gepland en gelopen">
    <g class="grid">${ticks.map((t) => `<line x1="${pl}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text x="${pl - 6}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join('')}</g>
    ${weekly.map((w, i) => {
    const x = pl + i * bw + bw * 0.12, bwi = bw * 0.76;
    return `<g><title>Week ${i + 1}: ${w.planned} km gepland${w.past ? `, ${w.actual} km gelopen` : ''}</title>
        <rect x="${x}" y="${y(w.planned)}" width="${bwi}" height="${Math.max(0, H - pb - y(w.planned))}" fill="var(--fill)" ${i === curIdx ? 'stroke="var(--text)" stroke-width="1.5"' : ''}/>
        ${w.past && w.actual > 0 ? `<rect x="${x + bwi * 0.2}" y="${y(Math.min(w.actual, maxKm))}" width="${bwi * 0.6}" height="${Math.max(0, H - pb - y(Math.min(w.actual, maxKm)))}" fill="var(--text)"/>` : ''}
        ${n <= 26 || i % 2 === 0 ? `<text x="${x + bwi / 2}" y="${H - 6}" text-anchor="middle">${i + 1}</text>` : ''}</g>`;
  }).join('')}</svg>`;
}

function svgLine(points, opts) {
  // points: [{x: 0..1, y, label, kind}]
  const W = opts.W || 460, H = opts.H || 220, pl = 40, pb = 14, pt = 12, pr = 8;
  const ys = points.map((p) => p.y).concat(opts.extraY || []);
  let lo = Math.min(...ys), hi = Math.max(...ys);
  if (opts.invert) [lo, hi] = [lo, hi];
  const pad = (hi - lo) * 0.15 || 1; lo -= pad; hi += pad;
  const X = (f) => pl + f * (W - pl - pr);
  const Y = (v) => opts.invert ? pt + (H - pt - pb) * ((v - lo) / (hi - lo)) : pt + (H - pt - pb) * (1 - (v - lo) / (hi - lo));
  const ticks = Array.from({ length: 4 }, (_, i) => lo + (hi - lo) * (i + 0.5) / 4);
  const line = points.filter((p) => p.kind === 'line');
  const dots = points.filter((p) => p.kind === 'dot');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.label)}">
    <g class="grid">${ticks.map((t) => `<line x1="${pl}" x2="${W - pr}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${pl - 6}" y="${Y(t) + 4}" text-anchor="end">${opts.fmt(t)}</text>`).join('')}</g>
    ${line.length ? `<polyline fill="none" stroke="${opts.lineColor || 'var(--text)'}" stroke-width="2.5" points="${line.map((p) => `${X(p.x)},${Y(p.y)}`).join(' ')}"/>` : ''}
    ${opts.todayX != null ? `<line x1="${X(opts.todayX)}" x2="${X(opts.todayX)}" y1="${pt}" y2="${H - pb}" stroke="var(--muted)" stroke-dasharray="4 4"/><text x="${X(opts.todayX) + 4}" y="${pt + 10}">vandaag</text>` : ''}
    ${dots.map((p) => `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="5" fill="${p.color || 'var(--z-marathon)'}"><title>${esc(p.label)}</title></circle>`).join('')}
  </svg>`;
}

function renderStats() {
  if (!state.plan) { location.hash = '#profiel'; return; }
  const plan = state.plan, today = todayStr();
  const S = stats(plan, state, today);
  const curWeek = findWeekForDate(plan, today);
  const maxKm = Math.max(5, ...S.weekly.map((w) => Math.max(w.planned, w.actual)));
  const t0 = plan.weeks[0].start, t1 = plan.weeks.at(-1).end, span = Math.max(1, daysBetween(t0, t1));
  const fx = (d) => Math.min(1, Math.max(0, daysBetween(t0, d) / span));
  const vdotPts = plan.weeks.map((w) => ({ x: fx(addDays(w.start, 3)), y: w.vdot, kind: 'line' }));
  const est = S.allRuns.map((r) => ({ r, e: runVdot(r, plan.summary.maxHr) })).filter((x) => x.e && x.r.date >= t0);
  for (const { r, e } of est) vdotPts.push({ x: fx(r.date), y: e.vdot, kind: 'dot', label: `${prettyDate(r.date)}: ${r.km.toFixed(1)} km in ${formatTime(r.seconds)} → VDOT ${e.vdot.toFixed(1)}`, color: e.isRace ? 'var(--z-race)' : 'var(--z-marathon)' });
  const easyRuns = S.allRuns.filter((r) => r.planned && ['easy', 'long', 'recovery', 'strides'].includes(r.planned.type) && r.pace && r.pace < 900);
  const extrasPast = allExtras().filter((x) => x.date <= today && !x.optional);
  const extrasDone = extrasPast.filter((x) => state.extrasDone[x.id]).length;
  const comp = S.compliance;
  $app.innerHTML = `
    <h1>Statistieken</h1>
    <div class="grid grid-4 stats">
      <div class="stat"><div class="label">Gelopen</div><div class="value">${fmtKm(S.km)}</div><div class="sub">${S.runs} runs, ${S.hours.toFixed(1).replace('.', ',')} uur</div></div>
      <div class="stat"><div class="label">Trainingstrouw</div><div class="value">${comp == null ? '–' : Math.round(comp * 100) + '%'}</div><div class="sub">${S.sessionsDone} van ${S.sessionsPlanned} trainingen</div></div>
      <div class="stat"><div class="label">Langste run</div><div class="value">${S.longest ? fmtKm(S.longest) : '–'}</div><div class="sub">tijdens dit schema</div></div>
      <div class="stat"><div class="label">Kracht & mobiliteit</div><div class="value">${extrasDone}/${extrasPast.length}</div><div class="sub">sessies gedaan</div></div>
    </div>
    <div class="card"><div class="row between"><h2>Kilometers per week</h2><div class="legend"><span><i class="dot" style="background:var(--fill)"></i>Gepland</span><span><i class="dot" style="background:var(--text)"></i>Gelopen</span></div></div>
      ${svgBars(S.weekly, maxKm, curWeek?.index)}
      <div style="padding-left:${window.innerWidth < 700 ? 8 : 4.7}%">${phaseStrip(plan)}</div></div>
    <div class="grid grid-2">
      <div class="card"><h2>Conditie (VDOT)</h2>
        ${svgLine(vdotPts, { label: 'VDOT-verloop', fmt: (v) => v.toFixed(1), todayX: today >= t0 && today <= t1 ? fx(today) : null, extraY: plan.summary.goalVdot ? [plan.summary.goalVdot] : [] })}
        <p class="small muted">Lijn: verwachte VDOT volgens je schema. Punten: gemeten uit wedstrijden (geel) en voluit gelopen runs (blauw).${plan.summary.goalVdot ? ` Je doel vraagt VDOT ${plan.summary.goalVdot.toFixed(1)}.` : ''}</p></div>
      <div class="card"><h2>Tempo rustige lopen</h2>
        ${easyRuns.length >= 2 ? svgLine(easyRuns.map((r) => ({ x: fx(r.date), y: r.pace, kind: 'dot', label: `${prettyDate(r.date)}: ${formatPace(r.pace)} /km${r.avgHr ? ` bij ${Math.round(r.avgHr)} bpm` : ''}`, color: r.avgHr && r.avgHr > plan.summary.hrZones[1].hi ? 'var(--z-threshold)' : 'var(--z-easy)' })), { label: 'Tempo rustige lopen', fmt: (v) => formatPace(v), invert: true, extraY: [curWeek?.paces?.easy.fast || plan.summary.paces.easy.fast, curWeek?.paces?.easy.slow || plan.summary.paces.easy.slow] }) : '<p class="muted">Nog te weinig rustige lopen opgehaald.</p>'}
        <p class="small muted">Oranje punten: hartslag boven zone 2. Bij gelijke hartslag sneller lopen = fitter.</p></div>
    </div>
    <div class="card"><h2>Intensiteit van je schema</h2>
      <div class="progress split"><div style="width:${Math.round(S.easyShare * 100)}%;background:var(--z-easy)"></div></div>
      <p class="small">${Math.round(S.easyShare * 100)}% rustig, ${100 - Math.round(S.easyShare * 100)}% stevig of snel. Goede schema's zitten rond 80/20: het meeste rustig, een klein deel echt zwaar.</p></div>
    <div class="card"><h2>Logboek</h2>${S.allRuns.length ? `<table><thead><tr><th>Datum</th><th>Training</th><th class="num">Afstand</th><th class="num">Tempo</th><th class="num hide-sm">Hartslag</th><th class="hide-sm">Gevoel</th></tr></thead><tbody>
      ${[...S.allRuns].reverse().map((r) => `<tr ${r.planned ? `data-wo="${r.planned.id}"` : `data-run-open="${esc(r.activityId)}"`} style="cursor:pointer"><td class="nowrap">${prettyDate(r.date)}</td><td>${esc(r.planned ? r.planned.title : r.name)}${r.planned ? '' : ' <span class="chip">los</span>'}</td>
        <td class="num">${r.km.toFixed(1).replace('.', ',')}${r.planned ? `<span class="small muted">/${String(r.planned.km).replace('.', ',')}</span>` : ''}</td><td class="num">${formatPace(r.pace)}</td><td class="num hide-sm">${r.avgHr ? Math.round(r.avgHr) : '–'}</td>
        <td class="hide-sm">${r.feedback?.feel ? FEELS.find((f) => f[0] === r.feedback.feel)?.[1] || '' : ''}${r.feedback?.rpe ? ` ${r.feedback.rpe}` : ''}</td></tr>`).join('')}</tbody></table>` : `<p class="muted">${client().configured ? 'Nog geen runs opgehaald.' : 'Koppel intervals.icu om je runs hier te zien.'}</p>`}</div>
    ${state.settings.vdotAdjustments.length ? `<div class="card"><h2>Tempo-aanpassingen</h2><table><tbody>${state.settings.vdotAdjustments.map((a, i) => `<tr><td>${prettyDate(a.date)}</td><td>${esc(a.reason || 'Handmatig')}</td><td class="num">${a.delta > 0 ? '+' : ''}${a.delta}</td><td class="num"><button class="ghost small" data-undo="${i}">Ongedaan maken</button></td></tr>`).join('')}</tbody></table></div>` : ''}`;
  bindWorkoutClicks();
  bindRunClicks();
  $app.querySelectorAll('[data-undo]').forEach((b) => b.addEventListener('click', () => {
    undoAdjustment(Number(b.dataset.undo));
  }));
}

// ---------- Tempo's ----------
function renderTempos() {
  const settings = state.settings || defaultSettings();
  const vdot = state.plan?.summary.vdot ?? currentVdot(settings);
  const plan = state.plan;
  const curWeek = plan && findWeekForDate(plan, todayStr());
  const vNow = curWeek?.vdot || vdot;
  const P = trainingPaces(vNow, settings.paceSpread);
  const s = plan?.summary;
  const dists = [['5 km', 5000], ['10 km', 10000], ['15 km', 15000], ['Halve marathon', 21097.5], ['Marathon', 42195]];
  const zonesOrder = ['recovery', 'easy', 'long', 'marathon', 'halfMarathon', 'threshold', 'tenK', 'fiveK', 'interval', 'repetition'];
  $app.innerHTML = `
    <h1>Jouw tempo's</h1>
    <p class="muted">Berekend uit je huidige niveau met de VDOT-methode van Jack Daniels. Tijdens het schema schuiven je tempo's langzaam mee met je verwachte vooruitgang.</p>
    <div class="grid grid-3 stats">
      <div class="stat"><div class="label">VDOT nu</div><div class="value">${vNow.toFixed(1)}</div><div class="sub">startwaarde ${vdot.toFixed(1)}</div></div>
      <div class="stat"><div class="label">Verwacht aan het eind</div><div class="value">${s ? s.finalVdot.toFixed(1) : '-'}</div><div class="sub">${s?.goalVdot ? `doel vraagt ${s.goalVdot.toFixed(1)}` : ''}</div></div>
      <div class="stat"><div class="label">Drempeltempo</div><div class="value">${formatPace((P.threshold.fast + P.threshold.slow) / 2)}</div><div class="sub">per km</div></div>
    </div>
    ${plan ? spreadCard(settings) : ''}
    <div class="grid grid-2">
      <div class="card"><h2>Trainingszones</h2><table><thead><tr><th>Zone</th><th class="num">Tempo /km</th></tr></thead><tbody>
        ${zonesOrder.map((z) => `<tr><td><span class="dot" style="background:${zoneColor(z)}"></span> <b>${ZONE_INFO[z].label}</b><br><span class="small muted">${zoneDesc(z, settings.paceSpread)}</span></td><td class="num nowrap">${paceRange(P[z])}</td></tr>`).join('')}
        ${s?.isRace ? `<tr><td><span class="dot" style="background:${zoneColor('race')}"></span> <b>Doel-wedstrijdtempo</b><br><span class="small muted">Gebruikt in de specifieke trainingen.</span></td><td class="num">${formatPace(s.racePace)}</td></tr>` : ''}
      </tbody></table></div>
      <div>
        <div class="card"><h2>Voorspelde tijden</h2><table><thead><tr><th>Afstand</th><th class="num">Nu</th><th class="num">Eind schema</th></tr></thead><tbody>
          ${dists.map(([l, m]) => `<tr><td>${l}</td><td class="num">${formatTime(predictRaceTime(vNow, m))}</td><td class="num">${s ? formatTime(predictRaceTime(s.finalVdot, m)) : '-'}</td></tr>`).join('')}
        </tbody></table><p class="small muted">Voorspellingen gaan uit van goede training voor die afstand.</p></div>
        ${s ? `<div class="card"><h2>Hartslagzones</h2><table><tbody>${s.hrZones.map((z) => `<tr><td>${z.name}</td><td class="num">${z.lo}–${z.hi} bpm</td></tr>`).join('')}</tbody></table>
          <p class="small muted">Max. hartslag ${s.maxHr} bpm${settings.profile.maxHr ? '' : ' (geschat op leeftijd; vul je echte max in onder Doel voor betere zones)'}${settings.profile.restHr ? `, rust ${settings.profile.restHr} bpm (Karvonen)` : ''}.</p></div>
        <div class="card"><h2>Cadans</h2><p>Bij jouw lengte (${settings.profile.heightCm} cm) is een cadans van ongeveer <b>${s.cadence.easy}</b> stappen/min bij rustig lopen en <b>${s.cadence.fast}</b> bij snel lopen een goed richtpunt. Meer kleine pasjes vermindert de belasting op knieën en schenen.</p></div>` : ''}
      </div>
    </div>
    ${s?.isRace ? pacingCard(s) : ''}
    <div class="card"><h2>Trainingsvormen in je schema</h2>
      <table><tbody>${[
    ['Rustige duurloop', 'easy', 'De basis. Bouwt je aerobe motor, haarvaten en mitochondriën op. Ongeveer 80% van je kilometers.'],
    ['Lange duurloop', 'long', 'Uithoudingsvermogen, vetverbranding en mentale hardheid. Elke week iets langer, met af en toe een snelle finish.'],
    ['Versnellingen', 'repetition', 'Korte, ontspannen sprintjes na een rustige loop. Verbetert loopeconomie zonder vermoeidheid.'],
    ['Fartlek', 'tenK', 'Speels wisselen van tempo. Ideaal in de basisfase om aan snelheid te wennen.'],
    ['Drempeltraining', 'threshold', 'Comfortabel zwaar. Verhoogt het tempo dat je lang kunt volhouden; de belangrijkste training voor 10 km tot marathon.'],
    ['Intervallen', 'interval', 'Blokken van 3 tot 5 minuten op hoge intensiteit. Vergroot je VO2max, je motor.'],
    ['Wedstrijdtempo', 'race', 'Leert je lichaam en hoofd het doeltempo kennen. Belangrijk in de laatste weken voor de wedstrijd.'],
    ['Herstelloop', 'recovery', 'Heel rustig, om de doorbloeding op gang te houden na zware dagen.'],
  ].map(([n, z, d]) => `<tr><td><span class="dot" style="background:${zoneColor(z)}"></span> <b>${n}</b><br><span class="small muted">${d}</span></td></tr>`).join('')}</tbody></table></div>
    ${state.settings ? `<div class="card"><h2>Automatisch meegroeien</h2>
      <label style="display:flex;gap:.5rem;align-items:center;color:var(--text);font-weight:500"><input type="checkbox" id="autoPace" ${state.settings.autoPace.enabled ? 'checked' : ''}> Tempo's automatisch sneller zetten als ik steeds sneller loop dan het schema</label>
      <p class="small muted">De app kijkt naar je laatste 5 trainingen. Zijn er minstens 4 sneller dan voorgeschreven, waaronder een zware training, en was het volgens je hartslag en gevoel niet te zwaar? Dan gaan je tempo's iets omhoog, hooguit eens per 2 weken. Trainingen die al op je Garmin staan worden meteen bijgewerkt. Een te snelle rustige loop met hoge hartslag telt niet mee.</p></div>` : ''}
    ${client().configured ? `<div class="card"><h2>Drempeltempo in intervals.icu</h2><p>Zonder drempeltempo in intervals.icu komen de tempodoelen niet goed op je Garmin. Stel het hier met één klik in (${formatPace((P.threshold.fast + P.threshold.slow) / 2)} /km).</p><button id="setThr" class="primary">Drempeltempo instellen</button></div>` : ''}`;
  $app.querySelectorAll('input[name="pc"]').forEach((r) => r.addEventListener('change', () => { state.view = { ...(state.view || {}), pacing: r.value }; persist(); render(); }));
  if (plan) bindSpreadCard();
  document.getElementById('autoPace')?.addEventListener('change', (e) => { state.settings.autoPace = { ...state.settings.autoPace, enabled: e.target.checked }; persist(); });
  document.getElementById('setThr')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await client().setRunThresholdPace((P.threshold.fast + P.threshold.slow) / 2); toast('Drempeltempo ingesteld in intervals.icu'); }
    catch (err) { toast(explainError(err), 8000); }
    e.target.disabled = false;
  });
}

function zoneDesc(z, spread) {
  if (spread < 100 && z === 'marathon') return 'Iets sneller dan je voorspelde marathontempo, passend bij je kleinere gat.';
  if (spread < 100 && z === 'halfMarathon') return 'Iets sneller dan je voorspelde tempo op de halve marathon, passend bij je kleinere gat.';
  return ZONE_INFO[z].desc;
}

/** Tempo's van deze week als het gat tussen rustig en snel op `spread` staat. */
function pacesWithSpread(spread) {
  const settings = { ...state.settings, paceSpread: spread };
  const plan = generatePlan(settings, { reanchor: state.reanchor });
  const vdot = findWeekForDate(plan, todayStr())?.vdot || plan.summary.vdot;
  return { P: trainingPaces(vdot, spread), racePace: plan.summary.racePace };
}

function spreadCard(settings) {
  const fixed = settings.fitness.method === 'easy'
    ? 'Je ingevulde rustige tempo blijft de basis, dus vooral je snelle tempo\'s schuiven.'
    : 'Je snelle tempo\'s komen uit je recente tijd en blijven gelijk, dus je rustige tempo schuift.';
  return `<div class="card" id="spreadCard"><h2>Gat tussen rustig en snel</h2>
    <p class="muted">Is rustig lopen in je schema zo langzaam dat het geen rennen meer is? Maak het gat dan kleiner. ${fixed}</p>
    <input type="range" id="spread" class="spread" min="${SPREAD.min}" max="${SPREAD.max}" step="${SPREAD.step}" value="${settings.paceSpread}" aria-label="Gat tussen rustig en snel tempo">
    <div class="spread-ends small muted"><span>Klein gat</span><span>Groot gat</span></div>
    <div class="spread-stats">
      <div class="stat"><div class="label">Rustig</div><div class="value" id="spEasy"></div><div class="sub">per km</div></div>
      <div class="stat"><div class="label">Kort en snel</div><div class="value" id="spFast"></div><div class="sub">per km</div></div>
      <div class="stat"><div class="label">Gat</div><div class="value" id="spGap"></div><div class="sub" id="spStd"></div></div>
    </div>
    <p class="small" id="spWarn" role="status" hidden></p>
    <div class="row" style="margin-top:.8rem"><button id="spSave" class="primary" disabled>Toepassen op mijn schema</button><button id="spReset">Standaard</button></div></div>`;
}

function bindSpreadCard() {
  const el = (id) => document.getElementById(id);
  const slider = el('spread');
  const std = paceGap(pacesWithSpread(SPREAD.standard).P);
  const show = () => {
    const spread = Number(slider.value);
    const { P, racePace } = pacesWithSpread(spread);
    el('spEasy').textContent = paceRange(P.easy);
    el('spFast').textContent = paceRange(P.repetition);
    el('spGap').textContent = formatPace(paceGap(P));
    el('spStd').textContent = spread === SPREAD.standard ? 'standaard' : `standaard ${formatPace(std)}`;
    slider.setAttribute('aria-valuetext', `Rustig ${paceRange(P.easy)}, snel ${paceRange(P.repetition)} per km`);
    let warn = '';
    if (racePace && P.easy.fast < racePace) warn = `Je rustige tempo is nu sneller dan je wedstrijdtempo (${formatPace(racePace)} /km). Loop je dit echt ontspannen? Dan ben je waarschijnlijk fitter dan je schema denkt: vul bij Doel een recentere tijd in.`;
    else if (spread <= 40) warn = 'Rustig ligt nu dicht bij je drempeltempo. Je moet nog makkelijk kunnen praten. Lukt dat niet, maak het gat dan iets groter, anders herstel je te weinig.';
    el('spWarn').textContent = warn; el('spWarn').hidden = !warn;
    el('spSave').disabled = spread === state.settings.paceSpread;
    el('spReset').disabled = spread === SPREAD.standard;
  };
  slider.addEventListener('input', show);
  el('spReset').addEventListener('click', () => { slider.value = SPREAD.standard; show(); });
  el('spSave').addEventListener('click', async (e) => {
    e.target.disabled = true;
    const spread = Number(slider.value);
    toast('Je tempo\'s zijn aangepast'); // vóór het versturen, zodat een foutmelding zichtbaar blijft
    await changePaces(() => {
      state.settings.paceSpread = spread;
      // eerdere runs niet met de nieuwe tempo's vergelijken om automatisch te versnellen
      state.settings.autoPace = { ...state.settings.autoPace, since: todayStr() };
    });
    render();
  });
  show();
}

function pacingCard(s) {
  const dist = s.goal.meters;
  const target = state.settings.goal.targetTime || s.predictedRace;
  const pace = target / (dist / 1000);
  const strategy = state.view?.pacing || 'negatief';
  const nKm = Math.ceil(dist / 1000 - 0.001);
  // negatieve split: eerste helft ~1,5% langzamer, tweede helft sneller; eerste km extra rustig
  const factor = (k) => {
    if (strategy === 'gelijk') return 1;
    const half = k < nKm / 2;
    let f = half ? 1.012 : 0.988;
    if (k === 0) f += 0.01;
    return f;
  };
  let raw = Array.from({ length: nKm }, (_, k) => pace * factor(k) * Math.min(1, dist / 1000 - k));
  const corr = target / raw.reduce((a, b) => a + b, 0);
  raw = raw.map((x) => x * corr);
  let cum = 0;
  const rows = raw.map((sec, k) => { cum += sec; const kmLen = Math.min(1, dist / 1000 - k); return { km: k + 1, len: kmLen, pace: sec / kmLen, cum }; });
  const show = rows.filter((r) => nKm <= 21 || r.km % 5 === 0 || r.km === 1 || r.km === nKm || r.km === 21);
  return `<div class="card"><div class="row between"><h2>Wedstrijdplan: ${esc(s.goal.label)} in ${formatTime(target)}</h2>
    <div class="seg"><label><input type="radio" name="pc" value="negatief" ${strategy !== 'gelijk' ? 'checked' : ''}>Negatieve split</label><label><input type="radio" name="pc" value="gelijk" ${strategy === 'gelijk' ? 'checked' : ''}>Gelijkmatig</label></div></div>
    <p class="small muted">${strategy === 'gelijk' ? 'Elke kilometer even snel.' : 'Rustig starten en de tweede helft iets sneller: de meest succesvolle aanpak voor de meeste lopers.'} ${state.settings.goal.targetTime ? '' : 'Gebaseerd op je verwachte eindtijd; vul een doeltijd in onder Doel om dit aan te passen.'}</p>
    <table><thead><tr><th>Km</th><th class="num">Tempo</th><th class="num">Doorkomst</th></tr></thead><tbody>
    ${show.map((r) => `<tr><td>${r.len < 1 ? `${(dist / 1000).toFixed(1).replace('.', ',')} (finish)` : r.km}</td><td class="num">${formatPace(r.pace)}</td><td class="num">${formatTime(r.cum)}</td></tr>`).join('')}
    </tbody></table></div>`;
}

// ---------- Profiel & doel ----------
function raceDistOptions(sel) {
  return [[1609, '1 mijl'], [3000, '3 km'], [5000, '5 km'], [10000, '10 km'], [15000, '15 km'], [16093, '10 mijl'], [21097.5, 'Halve marathon'], [42195, 'Marathon']]
    .map(([m, l]) => `<option value="${m}" ${Number(sel) === m ? 'selected' : ''}>${l}</option>`).join('');
}

function renderProfile() {
  const s = normalizeSettings(state.settings || defaultSettings());
  const p = s.profile, f = s.fitness, g = s.goal, sc = s.schedule;
  const fresh = !state.settings;
  $app.innerHTML = `
    <h1>${fresh ? 'Maak je schema' : 'Doel & profiel'}</h1>
    <p class="muted">${fresh ? 'Vul zo veel mogelijk in. Alles is later aan te passen; het schema wordt dan opnieuw berekend.' : 'Pas iets aan en klik op "Schema bijwerken". Je verplaatste en afgevinkte trainingen blijven bewaard.'}</p>
    ${fresh ? `<div class="panel"><h3>Zo werkt het</h3><ol class="steps-howto">
      <li><b>Vul hieronder je gegevens, doel en afwezigheid in.</b> De app maakt een schema dat rekening houdt met je niveau, je beschikbare dagen en periodes dat je weg bent.</li>
      <li><b>Koppel je Garmin</b> via het tabblad Garmin (gratis, via intervals.icu).</li>
      <li><b>Stuur trainingen naar je horloge</b> met één klik. Na het lopen komen je runs vanzelf terug, en de app stuurt je schema bij.</li>
      <li>Op je telefoon: open de app en kies <i>Toevoegen aan beginscherm</i>.</li></ol></div>` : ''}
    <form id="pf" autocomplete="off">
    <div class="card"><h2>Over jou</h2>
      <div class="grid grid-4">
        <div class="field"><label for="name">Naam</label><input id="name" value="${esc(p.name)}"></div>
        <div class="field"><label for="age">Leeftijd</label><input id="age" type="number" min="10" max="99" value="${p.age}" required></div>
        <div class="field"><label for="height">Lengte (cm)</label><input id="height" type="number" min="120" max="230" value="${p.heightCm}"></div>
        <div class="field"><label for="weight">Gewicht (kg, optioneel)</label><input id="weight" type="number" min="30" max="200" step="0.1" value="${p.weightKg ?? ''}"></div>
      </div>
      <div class="grid grid-4">
        <div class="field"><label for="sex">Geslacht</label><select id="sex"><option value="m" ${p.sex === 'm' ? 'selected' : ''}>Man</option><option value="v" ${p.sex === 'v' ? 'selected' : ''}>Vrouw</option><option value="x" ${p.sex === 'x' ? 'selected' : ''}>Anders</option></select></div>
        <div class="field"><label for="exp">Loopervaring</label><select id="exp">
          <option value="beginner" ${p.experience === 'beginner' ? 'selected' : ''}>Beginner (&lt; 1 jaar)</option>
          <option value="gemiddeld" ${p.experience === 'gemiddeld' ? 'selected' : ''}>Gemiddeld (1–3 jaar)</option>
          <option value="gevorderd" ${p.experience === 'gevorderd' ? 'selected' : ''}>Gevorderd (3+ jaar, veel km)</option></select></div>
        <div class="field"><label for="maxhr">Max. hartslag (optioneel)</label><input id="maxhr" type="number" min="120" max="230" value="${p.maxHr ?? ''}" placeholder="geschat"></div>
        <div class="field"><label for="resthr">Rusthartslag (optioneel)</label><input id="resthr" type="number" min="30" max="100" value="${p.restHr ?? ''}"></div>
      </div>
      <div class="field"><label for="inj">Blessures of aandachtspunten (optioneel)</label><input id="inj" value="${esc(p.injuries)}" placeholder="bijv. scheenbeenvliesontsteking vorig jaar"></div>
    </div>

    <div class="card"><h2>Huidig niveau</h2>
      <div class="field"><div class="seg">
        <label><input type="radio" name="method" value="race" ${f.method === 'race' ? 'checked' : ''}>Recente tijd</label>
        <label><input type="radio" name="method" value="easy" ${f.method === 'easy' ? 'checked' : ''}>Rustig tempo</label></div></div>
      <div id="mRace" class="grid grid-2" ${f.method === 'race' ? '' : 'hidden'}>
        <div class="field"><label for="rdist">Afstand</label><select id="rdist">${raceDistOptions(f.raceDistance)}</select></div>
        <div class="field"><label for="rtime">Tijd (mm:ss of u:mm:ss)</label><input id="rtime" value="${f.raceTime ? formatTime(f.raceTime) : ''}" placeholder="25:00"><div class="hint">Een wedstrijd of een voluit gelopen tijdrit uit de laatste 2 maanden.</div></div>
      </div>
      <div id="mEasy" class="field" ${f.method === 'easy' ? '' : 'hidden'}>
        <label for="epace">Je normale rustige tempo (min/km)</label><input id="epace" value="${formatPace(f.easyPace)}" placeholder="6:00" style="max-width:10rem">
        <div class="hint">Het tempo waarop je een gesprek kunt voeren. Minder nauwkeurig dan een tijd, maar prima om mee te beginnen.</div></div>
      <div class="grid grid-2">
        <div class="field"><label for="wkm">Huidige km per week</label><input id="wkm" type="number" min="0" step="1" value="${f.weeklyKm}"><div class="hint">Gemiddelde van de laatste 4 weken.</div></div>
        <div class="field"><label for="lrun">Langste loop recent (km)</label><input id="lrun" type="number" min="0" step="0.5" value="${f.longestRunKm}"></div>
      </div>
      <div class="small muted" id="vdotPreview"></div>
      <div class="hint">Voelt rustig te langzaam of te snel? Het gat tussen rustig en snel stel je in bij Tempo's.</div>
    </div>

    <div class="card"><h2>Doel</h2>
      <div class="grid grid-2">
        <div class="field"><label for="goal">Waar train je voor?</label><select id="goal">${Object.entries(GOALS).map(([k, v]) => `<option value="${k}" ${g.key === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select></div>
        <div class="field race-only"><label for="rname">Naam wedstrijd (optioneel)</label><input id="rname" value="${esc(g.raceName)}" placeholder="bijv. Egmond halve marathon"></div>
      </div>
      <div class="grid grid-3">
        <div class="field"><label for="start">Startdatum schema</label><input id="start" type="date" value="${g.startDate}"></div>
        <div class="field race-only"><label for="rdate">Wedstrijddatum</label><input id="rdate" type="date" value="${g.raceDate}"></div>
        <div class="field fit-only"><label for="weeks">Aantal weken</label><input id="weeks" type="number" min="2" max="52" value="${g.weeks}"></div>
        <div class="field race-only"><label for="ttime">Doeltijd (optioneel)</label><input id="ttime" value="${g.targetTime ? formatTime(g.targetTime) : ''}" placeholder="bijv. 1:45:00"></div>
      </div>
      <div class="hint" id="weeksInfo"></div>
      <label class="race-only" style="display:flex;gap:.5rem;align-items:center;margin-top:.5rem;color:var(--text);font-weight:500"><input type="checkbox" id="force" ${g.forceTargetPace ? 'checked' : ''}> Train op mijn doeltempo, ook als de app het te ambitieus vindt</label>
    </div>

    <div class="card"><h2>Trainingsdagen</h2>
      <div class="field"><label>Op welke dagen kun je lopen?</label><div class="daypicker">${DAY_SHORT.map((d, i) => `<label><input type="checkbox" name="rd" value="${i}" ${sc.runDays.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}</div>
        <div class="hint">3 tot 5 dagen werkt voor de meeste lopers het best.</div></div>
      <div class="field" style="max-width:16rem"><label for="lday">Dag voor de lange duurloop</label><select id="lday">${DAY_NAMES.map((d, i) => `<option value="${i}" ${sc.longRunDay === i ? 'selected' : ''}>${d}</option>`).join('')}</select></div>
    </div>

    <div class="card"><h2>Afwezigheid</h2>
      <p class="muted small">Weet je nu al dat je een periode niet of nauwelijks kunt lopen, bijvoorbeeld door een oefening, vakantie of cursus? Voeg die toe. Het schema bouwt eromheen: geen trainingen in die periode, en daarna een rustige terugkeer met aangepast volume en tempo.</p>
      <div id="absList"></div>
      <button type="button" id="addAbs">+ Afwezigheid toevoegen</button>
    </div>

    <div class="card"><h2>Kracht, mobiliteit en oefenwedstrijden</h2>
      <div class="grid grid-2">
        <div class="field"><label for="str">Krachttrainingen per week</label><select id="str">${[0, 1, 2, 3].map((n) => `<option value="${n}" ${Number(s.extras.strengthPerWeek) === n ? 'selected' : ''}>${n === 0 ? 'Geen' : n + '×'}</option>`).join('')}</select>
          <div class="hint">Kracht voorkomt blessures en maakt je efficiënter. 1–2× per week is ideaal, op rustige dagen.</div></div>
        <div class="field"><label>&nbsp;</label><label style="display:flex;gap:.5rem;align-items:center;color:var(--text);font-weight:500"><input type="checkbox" id="mob" ${s.extras.mobility ? 'checked' : ''}> Mobiliteit en stretchen na de duurloop</label></div>
      </div>
      <label>Oefenwedstrijden (bijv. een parkrun of 10 km als test)</label>
      <div id="xrList"></div>
      <button type="button" id="addXr">+ Oefenwedstrijd toevoegen</button>
    </div>

    <details class="card"><summary style="cursor:pointer"><h2 style="display:inline">Voorkeuren (optioneel)</h2></summary>
      <div class="grid grid-2" style="margin-top:.8rem">
        <div class="field"><label for="amb">Hoe ambitieus?</label><select id="amb">
          <option value="rustig" ${s.prefs.ambition === 'rustig' ? 'selected' : ''}>Rustig: minder kilometers, lager blessurerisico</option>
          <option value="normaal" ${s.prefs.ambition === 'normaal' ? 'selected' : ''}>Normaal</option>
          <option value="ambitieus" ${s.prefs.ambition === 'ambitieus' ? 'selected' : ''}>Ambitieus: meer kilometers, sneller opbouwen</option></select></div>
        <div class="field"><label for="qual">Zware trainingen per week</label><select id="qual">
          ${[['auto', 'Automatisch (aanbevolen)'], ['0', 'Geen (alleen rustig)'], ['1', '1'], ['2', '2']].map(([v, l]) => `<option value="${v}" ${String(s.prefs.quality) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="field"><label for="maxkm">Maximaal km per week</label><input id="maxkm" type="number" min="10" max="200" value="${s.prefs.maxWeeklyKm ?? ''}" placeholder="geen limiet"></div>
        <div class="field"><label for="maxlong">Langste duurloop maximaal (km)</label><input id="maxlong" type="number" min="5" max="40" value="${s.prefs.maxLongKm ?? ''}" placeholder="automatisch"></div>
        <div class="field"><label for="rec">Herstelweek</label><select id="rec">
          ${[['auto', 'Automatisch (op basis van leeftijd en ervaring)'], ['3', 'Elke 3e week'], ['4', 'Elke 4e week'], ['5', 'Elke 5e week']].map(([v, l]) => `<option value="${v}" ${String(s.prefs.recoveryEvery) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      </div></details>

    <div class="row savebar">
      <button class="primary" type="submit" style="font-size:1.05rem;padding:.75rem 1.3rem">${fresh ? 'Schema maken' : 'Schema bijwerken'}</button>
    </div>
    </form>`;

  let absences = JSON.parse(JSON.stringify(s.absences));
  const renderAbs = () => {
    document.getElementById('absList').innerHTML = absences.map((a, i) => `<div class="absence" data-i="${i}">
      <div class="grid grid-4">
        <div class="field"><label>Van</label><input type="date" data-k="start" value="${a.start || ''}"></div>
        <div class="field"><label>Tot en met</label><input type="date" data-k="end" value="${a.end || ''}"></div>
        <div class="field"><label>Soort</label><select data-k="type"><option value="none" ${a.type !== 'limited' ? 'selected' : ''}>Helemaal niet lopen</option><option value="limited" ${a.type === 'limited' ? 'selected' : ''}>Beperkt lopen</option></select></div>
        <div class="field"><label>Omschrijving</label><input data-k="label" value="${esc(a.label || '')}" placeholder="bijv. oefening"></div>
        ${a.type === 'limited' ? `<div class="field"><label>Loopjes per week mogelijk</label><input type="number" min="0" max="4" data-k="runsPossible" value="${a.runsPossible ?? 2}"></div>` : ''}
        <div class="field" style="grid-column:span 2"><label style="display:flex;gap:.4rem;align-items:center;color:var(--text);font-weight:500"><input type="checkbox" data-k="crossTraining" ${a.crossTraining ? 'checked' : ''}> Ik blijf wel fysiek actief (marsen, kracht, fietsen)</label></div>
      </div>
      <button type="button" class="ghost danger small" data-del="${i}" aria-label="Verwijderen">${icon('trash')}</button></div>`).join('') || '<p class="small muted">Geen afwezigheid ingepland.</p>';
    document.querySelectorAll('#absList [data-k]').forEach((el) => el.addEventListener('change', () => {
      const i = Number(el.closest('[data-i]').dataset.i);
      const k = el.dataset.k;
      absences[i][k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
      if (k === 'start' && (!absences[i].end || absences[i].end < el.value)) absences[i].end = addDays(el.value, 6);
      if (k === 'type' || k === 'start') renderAbs();
    }));
    document.querySelectorAll('#absList [data-del]').forEach((b) => b.addEventListener('click', () => { absences.splice(Number(b.dataset.del), 1); renderAbs(); }));
  };
  renderAbs();
  let xraces = JSON.parse(JSON.stringify(s.extraRaces));
  const renderXr = () => {
    document.getElementById('xrList').innerHTML = xraces.map((r, i) => `<div class="absence" data-x="${i}"><div class="grid grid-4">
      <div class="field"><label>Datum</label><input type="date" data-xk="date" value="${r.date || ''}"></div>
      <div class="field"><label>Afstand</label><select data-xk="distance">${raceDistOptions(r.distance)}</select></div>
      <div class="field"><label>Naam</label><input data-xk="name" value="${esc(r.name || '')}" placeholder="bijv. parkrun"></div>
      <div class="field"><label>Doeltijd (optioneel)</label><input data-xk="targetTime" value="${r.targetTime ? formatTime(r.targetTime) : ''}" placeholder="mm:ss"></div>
    </div><button type="button" class="ghost danger small" data-xdel="${i}" aria-label="Verwijderen">${icon('trash')}</button></div>`).join('') || '<p class="small muted">Geen oefenwedstrijden.</p>';
    document.querySelectorAll('#xrList [data-xk]').forEach((el) => el.addEventListener('change', () => {
      const i = Number(el.closest('[data-x]').dataset.x), k = el.dataset.xk;
      xraces[i][k] = k === 'distance' ? Number(el.value) : k === 'targetTime' ? (parseTime(el.value) || null) : el.value;
    }));
    document.querySelectorAll('#xrList [data-xdel]').forEach((b) => b.addEventListener('click', () => { xraces.splice(Number(b.dataset.xdel), 1); renderXr(); }));
  };
  renderXr();
  document.getElementById('addXr').addEventListener('click', () => {
    xraces.push({ id: `r${Date.now()}`, date: addDays(mondayOf(todayStr()), 26), distance: 5000, name: '' });
    renderXr();
  });
  document.getElementById('addAbs').addEventListener('click', () => {
    const st = addDays(mondayOf(todayStr()), 28);
    absences.push({ id: `a${Date.now()}`, start: st, end: addDays(st, 6), type: 'none', label: 'Oefening', runsPossible: 2, crossTraining: true });
    renderAbs();
  });

  const form = document.getElementById('pf');
  const val = (id) => document.getElementById(id).value;
  const num = (id) => { const v = val(id); return v === '' ? null : Number(v); };

  const updateVisibility = () => {
    const isFit = val('goal') === 'fit';
    form.querySelectorAll('.race-only').forEach((el) => { el.hidden = isFit; });
    form.querySelectorAll('.fit-only').forEach((el) => { el.hidden = !isFit; });
    const method = form.querySelector('input[name="method"]:checked').value;
    document.getElementById('mRace').hidden = method !== 'race';
    document.getElementById('mEasy').hidden = method !== 'easy';
    const st = val('start'), rd = val('rdate');
    let info = '';
    if (!isFit && st && rd) {
      const wk = Math.floor(daysBetween(mondayOf(st), mondayOf(rd)) / 7) + 1;
      info = rd <= st ? 'De wedstrijddatum ligt vóór de start.' : `${wk} weken tot de wedstrijd (${DAY_NAMES[weekday(rd)]} ${prettyDate(rd, false)}).`;
    }
    document.getElementById('weeksInfo').textContent = info;
    const tmp = collect(true);
    if (tmp) {
      const v = currentVdot(tmp);
      if (isFinite(v) && v > 15 && v < 90) {
        const P = trainingPaces(v, tmp.paceSpread);
        document.getElementById('vdotPreview').innerHTML = `VDOT ${v.toFixed(1)}, rustig ${paceRange(P.easy)}, drempel ${formatPace(P.threshold.fast + 3)}, 5 km in ${formatTime(predictRaceTime(v, 5000))}, 10 km in ${formatTime(predictRaceTime(v, 10000))}`;
      } else document.getElementById('vdotPreview').textContent = '';
    }
  };

  function collect(quiet = false) {
    const method = form.querySelector('input[name="method"]:checked').value;
    const runDays = [...form.querySelectorAll('input[name="rd"]:checked')].map((x) => Number(x.value));
    const ttime = parseTime(val('ttime'));
    const out = normalizeSettings({
      ...s,
      profile: { name: val('name').trim(), age: num('age') || 30, heightCm: num('height') || 178, weightKg: num('weight'), sex: val('sex'), experience: val('exp'), maxHr: num('maxhr'), restHr: num('resthr'), injuries: val('inj').trim() },
      fitness: { method, raceDistance: Number(val('rdist')), raceTime: parseTime(val('rtime')) || null, easyPace: parseTime(val('epace')) || 360, weeklyKm: num('wkm') ?? 15, longestRunKm: num('lrun') ?? 8 },
      goal: { key: val('goal'), raceName: val('rname').trim(), startDate: val('start') || todayStr(), raceDate: val('rdate'), weeks: num('weeks') || 12, useRaceDate: val('goal') !== 'fit', targetTime: isFinite(ttime) && ttime > 0 ? ttime : null, forceTargetPace: document.getElementById('force').checked },
      schedule: { runDays, longRunDay: Number(val('lday')) },
      absences: absences.filter((a) => a.start && a.end).map((a) => ({ ...a, end: a.end < a.start ? a.start : a.end })),
      extras: { strengthPerWeek: Number(val('str')), mobility: document.getElementById('mob').checked },
      extraRaces: xraces.filter((r) => r.date && r.distance),
      prefs: { ambition: val('amb'), quality: val('qual'), maxWeeklyKm: num('maxkm'), maxLongKm: num('maxlong'), recoveryEvery: val('rec') },
      overrides: s.overrides,
    });
    if (!quiet) {
      if (runDays.length < 2) { toast('Kies minimaal 2 loopdagen'); return null; }
      if (method === 'race' && !out.fitness.raceTime) { toast('Vul een geldige tijd in, bijvoorbeeld 25:30'); return null; }
      if (out.goal.key !== 'fit' && !out.goal.raceDate) { toast('Vul de wedstrijddatum in'); return null; }
    }
    return out;
  }

  form.addEventListener('input', updateVisibility);
  form.addEventListener('change', updateVisibility);
  updateVisibility();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const ns = collect();
    if (!ns) return;
    const plan = generatePlan(ns);
    if (plan.error) { toast(plan.error, 5000); return; }
    state.settings = ns;
    delete state.reanchor;
    state.plan = plan;
    persist();
    toast(fresh ? 'Je schema staat klaar!' : 'Schema bijgewerkt');
    location.hash = '#schema';
  });
}

// ---------- Koppeling ----------
function renderConnect() {
  const iv = state.intervals;
  $app.innerHTML = `
    <h1>Garmin-koppeling</h1>
    <p class="muted">De app praat met <a href="https://intervals.icu" target="_blank" rel="noopener">intervals.icu</a> (gratis). intervals.icu zet je geplande trainingen door naar Garmin Connect en haalt je gelopen runs van Garmin op. Zo hoef je geen dure Garmin-ontwikkelaarstoegang.</p>
    <div class="grid grid-2">
      <div class="card"><h2>Eenmalig instellen</h2>
        <ol class="steps-howto">
          <li>Maak een gratis account op <a href="https://intervals.icu" target="_blank" rel="noopener">intervals.icu</a>.</li>
          <li>Ga in intervals.icu naar <b>Settings → Connections → Garmin Connect</b> en koppel je Garmin-account.</li>
          <li>Zet daar <b>"Upload planned workouts"</b> (geplande workouts uploaden) aan. Zo komen de trainingen op je horloge.</li>
          <li>Scroll in <b>Settings</b> helemaal naar beneden naar <b>Developer Settings</b>. Kopieer je <b>Athlete ID</b> en maak een <b>API key</b> aan.</li>
          <li>Vul ze hiernaast in en klik op <b>Opslaan &amp; testen</b>.</li>
          <li>Klik daarna op <b>Drempeltempo instellen</b>. Zonder drempeltempo komen tempodoelen niet goed op je horloge.</li>
        </ol></div>
      <div class="card"><h2>Gegevens</h2>
        <div class="field"><label for="aid">Athlete ID</label><input id="aid" value="${esc(iv.athleteId)}" placeholder="i123456" autocomplete="off"></div>
        <div class="field"><label for="akey">API key</label><input id="akey" type="password" value="${esc(iv.apiKey)}" autocomplete="off"><div class="hint">Wordt alleen op dit apparaat bewaard en gaat alleen naar intervals.icu.</div></div>
        <details class="plain"><summary>Geavanceerd: proxy</summary>
          <div class="field" style="margin-top:.5rem"><label for="proxy">Proxy-URL (optioneel)</label><input id="proxy" value="${esc(iv.proxyUrl)}" placeholder="https://hardloop-proxy.jouwnaam.workers.dev">
          <div class="hint">Alleen nodig als de browser intervals.icu blokkeert (CORS-fout). Zie <code>worker/proxy.js</code> in de repository voor een gratis Cloudflare Worker.</div></div></details>
        <div class="row" style="margin-top:.6rem"><button class="primary" id="save">Opslaan & testen</button>${iv.apiKey ? '<button class="ghost danger" id="forget">Ontkoppelen</button>' : ''}</div>
        <div id="testResult" style="margin-top:.7rem"></div>
      </div>
    </div>
    ${client().configured ? `
    <div class="card"><h2>Acties</h2>
      <div class="row">
        <button id="aThr">Drempeltempo instellen</button>
        <button id="aPush" ${state.plan ? '' : 'disabled'}>${icon('watch')}Schema naar Garmin</button>
        <button id="aFetch" ${state.plan ? '' : 'disabled'}>${icon('refresh')}Gelopen runs ophalen</button>
      </div>
      <p class="small muted">Laatst verstuurd: ${state.lastPush ? timeAgo(state.lastPush) : 'nog niet'}, laatst opgehaald: ${state.lastSync ? timeAgo(state.lastSync) : 'nog niet'}. Runs worden ook automatisch opgehaald als je de app opent.</p>
    </div>
    <div class="card"><h2>Garmin-instellingen</h2>
      <div class="field"><label>Doel op je horloge bij rustige lopen</label><div class="seg">
        <label><input type="radio" name="et" value="pace" ${state.settings?.garmin?.easyTarget !== 'hr' ? 'checked' : ''}>Tempo</label>
        <label><input type="radio" name="et" value="hr" ${state.settings?.garmin?.easyTarget === 'hr' ? 'checked' : ''}>Hartslag (zone 2)</label></div>
        <div class="hint">Op hartslag lopen voorkomt dat je rustige lopen te snel gaan, vooral bij wind, hitte of vermoeidheid. Zware trainingen blijven op tempo. Hiervoor moeten je hartslagzones in intervals.icu kloppen.</div></div>
      <label style="display:flex;gap:.5rem;align-items:center;color:var(--text);font-weight:500"><input type="checkbox" id="pExtras" ${state.settings?.garmin?.pushExtras ? 'checked' : ''}> Krachttrainingen ook in mijn intervals.icu/Garmin-agenda zetten</label>
    </div>
    <div class="card"><h2>Laptop en telefoon gelijk houden</h2>
      <p>Je schema staat op dit apparaat. Om het op je telefoon (of laptop) te krijgen: klik hier op <b>Opslaan in intervals.icu</b>. Open daarna de app op het andere apparaat, vul dezelfde Athlete ID en API key in en klik op <b>Ophalen uit intervals.icu</b>.</p>
      <div class="row"><button id="sSave" ${state.settings ? '' : 'disabled'}>Opslaan in intervals.icu</button><button id="sLoad">Ophalen uit intervals.icu</button></div>
    </div>` : ''}
    ${state.plan ? `<div class="card"><h2>Agenda</h2><p class="small muted">Zet je schema in de agenda van je telefoon of Outlook. Download het bestand en open het; je agenda importeert dan alle trainingen.</p>
      <button id="ics">Agendabestand (.ics) downloaden</button></div>` : ''}
    <div class="card"><h2>Back-up</h2>
      <p class="small muted">Je gegevens staan alleen in deze browser. Maak af en toe een back-up, of zet hem over naar een ander apparaat.</p>
      <div class="row"><button id="exp">Exporteren</button><label class="btn" style="margin:0;color:var(--text)">Importeren<input type="file" id="imp" accept="application/json" hidden></label><button class="ghost danger" id="reset">Alles wissen</button></div>
    </div>
    <details class="card"><summary style="cursor:pointer"><h2 style="display:inline">Problemen oplossen</h2></summary>
      <dl class="small" style="margin-top:.6rem">
        <dt><b>De training staat niet op mijn horloge</b></dt><dd>Controleer in intervals.icu bij Settings → Garmin of "Upload planned workouts" aan staat. Open daarna de Garmin Connect-app op je telefoon zodat je horloge synchroniseert. Garmin zet meestal alleen trainingen van de komende dagen op het horloge.</dd>
        <dt><b>Op mijn horloge staat "Geen doel" bij de stappen</b></dt><dd>Stel je drempeltempo in (knop hierboven) en stuur de trainingen opnieuw. Zonder drempeltempo laat intervals.icu de tempodoelen weg.</dd>
        <dt><b>Foutmelding "Kon intervals.icu niet bereiken"</b></dt><dd>Je browser blokkeert dan de verbinding (CORS). Zet de gratis proxy uit <code>worker/proxy.js</code> op Cloudflare en vul die in onder Geavanceerd.</dd>
        <dt><b>Mijn run wordt niet gekoppeld</b></dt><dd>Runs worden gekoppeld als ze op dezelfde dag als de training zijn gelopen. Loop je op een andere dag, verplaats de training dan eerst in de app.</dd>
        <dt><b>Ik wil op een andere dag lopen</b></dt><dd>Open de training, kies "Verplaatsen" of "Wissel met", en stuur hem opnieuw naar Garmin.</dd>
      </dl></details>
    <div class="card"><h2>App op je telefoon</h2>
      <p>Open deze pagina op je telefoon en kies <b>Toevoegen aan beginscherm</b> (iPhone: deelknop in Safari; Android: menu in Chrome). De app werkt dan als een gewone app, ook offline.</p>
    </div>`;

  const res = document.getElementById('testResult');
  document.getElementById('save').addEventListener('click', async (e) => {
    state.intervals = { athleteId: document.getElementById('aid').value.trim(), apiKey: document.getElementById('akey').value.trim(), proxyUrl: document.getElementById('proxy').value.trim() };
    persist();
    if (!client().configured) { res.innerHTML = '<div class="alert warn">Vul Athlete ID en API key in.</div>'; return; }
    e.target.disabled = true;
    res.innerHTML = '<span class="muted">Verbinding testen…</span>';
    try {
      const a = await client().getAthlete();
      res.innerHTML = `<div class="alert good">Verbonden als <b>${esc(a?.name || a?.firstname || a?.id || 'atleet')}</b>.</div>`;
      toast('Verbonden met intervals.icu');
      if (!state.settings) {
        // nieuw apparaat: kijk of er al een schema in intervals.icu staat
        try {
          const remote = await loadSettingsNote(client());
          if (remote) {
            state.settings = normalizeSettings(remote); regenerate();
            state.settingsSyncedHash = hashString(JSON.stringify(state.settings));
            persist(); await doFetch(true);
            toast('Je schema is opgehaald uit intervals.icu', 4000);
            location.hash = '#vandaag'; return;
          }
        } catch { /* geen schema gevonden */ }
      }
      setTimeout(() => renderConnect(), 1200);
    } catch (err) {
      res.innerHTML = `<div class="alert bad">${esc(explainError(err))}</div>`;
    }
    e.target.disabled = false;
  });
  document.getElementById('forget')?.addEventListener('click', () => {
    if (!confirm('Koppeling met intervals.icu verwijderen van dit apparaat? Trainingen die al op je Garmin staan blijven staan.')) return;
    state.intervals = { athleteId: '', apiKey: '', proxyUrl: '' };
    persist(); renderConnect();
  });
  document.getElementById('aThr')?.addEventListener('click', async (e) => {
    const v = state.plan ? (findWeekForDate(state.plan, todayStr())?.vdot || state.plan.summary.vdot) : currentVdot(state.settings || defaultSettings());
    const P = trainingPaces(v);
    e.target.disabled = true;
    try { await client().setRunThresholdPace((P.threshold.fast + P.threshold.slow) / 2); toast(`Drempeltempo ${formatPace((P.threshold.fast + P.threshold.slow) / 2)}/km ingesteld`); }
    catch (err) { toast(explainError(err), 8000); }
    e.target.disabled = false;
  });
  document.getElementById('aPush')?.addEventListener('click', () => { location.hash = '#schema'; setTimeout(openPushDialog, 50); });
  document.getElementById('aFetch')?.addEventListener('click', async (e) => { e.target.disabled = true; await doFetch(); renderConnect(); });
  document.getElementById('sSave')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await saveSettingsNote(client(), state.settings, state.settings.goal.startDate); toast('Instellingen opgeslagen in intervals.icu'); }
    catch (err) { toast(explainError(err), 8000); }
    e.target.disabled = false;
  });
  document.getElementById('sLoad')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const s = await loadSettingsNote(client());
      if (!s) { toast('Geen opgeslagen schema gevonden in intervals.icu'); }
      else {
        if (state.settings && !confirm('Het schema op dit apparaat vervangen door het schema uit intervals.icu?')) { e.target.disabled = false; return; }
        state.settings = normalizeSettings(s); regenerate();
        // bestaande events koppelen via external_id
        const all = allWorkouts(state.plan);
        const evs = await client().getEvents(state.plan.summary.startDate, state.plan.summary.endDate);
        state.eventMap = {}; state.pushedHash = {};
        for (const ev of evs || []) {
          if (!ev.external_id?.startsWith('hla-d')) continue;
          const id = ev.external_id.slice(4);
          const wo = all.find((w) => w.id === id);
          if (wo) { state.eventMap[id] = ev.id; state.pushedHash[id] = ev.name === eventName(wo) ? workoutHash(wo) : 'verouderd'; }
        }
        persist(); await doFetch(true);
        toast('Schema opgehaald'); location.hash = '#vandaag';
      }
    } catch (err) { toast(explainError(err), 8000); }
    e.target.disabled = false;
  });
  form_garmin();
  document.getElementById('ics')?.addEventListener('click', () => {
    const today = todayStr();
    const ws = allWorkouts(state.plan).filter((w) => w.date >= today);
    const xs = allExtras().filter((x) => x.date >= today);
    download(toICS(ws, xs, garminOpts()), `loopschema-${today}.ics`, 'text/calendar');
  });
  document.getElementById('exp').addEventListener('click', () => {
    download(exportState(state), `loopschema-backup-${todayStr()}.json`, 'application/json');
  });
  document.getElementById('imp').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const keepKey = state.intervals.apiKey;
      state = { ...emptyState(), ...data };
      if (!state.intervals.apiKey) state.intervals.apiKey = keepKey;
      if (state.settings) state.settings = normalizeSettings(state.settings);
      regenerate(); persist(); toast('Back-up geïmporteerd'); render();
    } catch { toast('Dit bestand kon niet worden gelezen'); }
  });
  document.getElementById('reset').addEventListener('click', () => {
    if (!confirm('Weet je zeker dat je alles wilt wissen? Dit kan niet ongedaan worden gemaakt.')) return;
    state = emptyState(); persist(); location.hash = '#profiel'; render();
  });
}

function download(text, name, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function form_garmin() {
  document.querySelectorAll('input[name="et"]').forEach((r) => r.addEventListener('change', () => {
    if (!state.settings) return;
    state.settings.garmin = { ...state.settings.garmin, easyTarget: r.value };
    persist();
    toast('Opgeslagen. Stuur je trainingen opnieuw naar Garmin om dit toe te passen.', 4500);
  }));
  document.getElementById('pExtras')?.addEventListener('change', (e) => {
    if (!state.settings) return;
    state.settings.garmin = { ...state.settings.garmin, pushExtras: e.target.checked };
    persist();
  });
}

// ---------- Start ----------
if (state.settings) {
  state.settings = normalizeSettings(state.settings);
  // Bij elke start opnieuw genereren, zodat verbeteringen in de generator meteen gelden.
  const prevPast = state.plan?.weeks;
  regenerate();
  if (state.reanchor && prevPast && state.plan) {
    const cut = state.reanchor.fromDate;
    state.plan.weeks = state.plan.weeks.map((w, i) => (w.end < cut && prevPast[i] ? prevPast[i] : w));
  }
  persist();
}
render();
if (client().configured && state.plan && (!state.lastSync || Date.now() - new Date(state.lastSync) > 30 * 60 * 1000)) {
  doFetch(true).then(() => render());
}
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
