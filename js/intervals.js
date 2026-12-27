// Koppeling met intervals.icu. Geplande trainingen gaan als gestructureerde workouts
// naar de intervals.icu-agenda; intervals.icu stuurt ze door naar Garmin Connect.
// Voltooide activiteiten (van Garmin, via intervals.icu) worden teruggehaald.

import { formatPace } from './vdot.js';
import { addDays, todayStr, parseDate, weekday, DAY_SHORT } from './dates.js';
import { workoutTotals } from './workouts.js';
import { extraToText } from './extras.js';

const BASE = 'https://intervals.icu';
export const EXTERNAL_PREFIX = 'hla-';
export const SYNC_NOTE_PREFIX = 'hla-sync';

// ---------- Workouttekst (intervals.icu workout-syntax) ----------

function fmtDist(m) {
  if (m >= 1000 && Math.round(m) % 100 === 0) return `${+(m / 1000).toFixed(2)}km`;
  return `${Math.round(m)}mtr`; // "m" betekent minuten in intervals.icu
}

function fmtDur(sec) {
  const m = Math.floor(sec / 60), s = Math.round(sec % 60);
  if (m && s) return `${m}m${s}s`;
  if (m) return `${m}m`;
  return `${s}s`;
}

function fmtTarget(pace) {
  if (!pace) return '';
  const slow = formatPace(pace.slow), fast = formatPace(pace.fast);
  return slow === fast ? ` ${fast}/km Pace` : ` ${slow}-${fast}/km Pace`;
}

const HR_ZONE = { recovery: 'Z1', easy: 'Z2', long: 'Z2' };

function stepLine(s, opts = {}) {
  const dur = s.dist ? fmtDist(s.dist) : fmtDur(s.time);
  if (opts.easyTarget === 'hr' && HR_ZONE[s.zone]) return `- ${dur} ${HR_ZONE[s.zone]} HR`;
  return `- ${dur}${fmtTarget(s.pace)}`;
}

/** Zet een training om naar de tekstsyntax die intervals.icu begrijpt. */
export function toIntervalsText(wo, opts = {}) {
  const blocks = [];
  let current = null;
  const headerFor = (sec) => (sec === 'warmup' ? 'Warmup' : sec === 'cooldown' ? 'Cooldown' : '');
  for (const s of wo.steps) {
    if (s.kind === 'repeat') {
      blocks.push({ header: `${s.reps}x`, lines: s.steps.map((x) => stepLine(x, opts)) });
      current = null;
      continue;
    }
    if (!current || current.section !== s.section || current.repeat) {
      current = { section: s.section, header: headerFor(s.section), lines: [] };
      blocks.push(current);
    }
    current.lines.push(stepLine(s, opts));
  }
  return blocks.map((b) => (b.header ? `${b.header}\n` : '') + b.lines.join('\n')).join('\n\n');
}

export function eventDescription(wo, opts = {}) {
  const parts = [];
  if (wo.notes) parts.push(wo.notes);
  if (wo.userNote) parts.push(`Notitie: ${wo.userNote}`);
  parts.push('');
  parts.push(toIntervalsText(wo, opts));
  return parts.join('\n');
}

/** Naam zoals hij op het horloge staat: schemaweek, dag en datum vooraan, want horloges kappen lange namen af. */
export function eventName(wo) {
  const d = parseDate(wo.date);
  const week = wo.weekNr ? `W${wo.weekNr} ` : '';
  return `${week}${DAY_SHORT[weekday(wo.date)]} ${d.getUTCDate()}-${d.getUTCMonth() + 1} ${wo.title.replace(/^🏁\s*/, '')}`;
}

export function toEvent(wo, opts = {}) {
  if (wo.exercises) {
    return {
      category: 'WORKOUT', type: 'WeightTraining', name: eventName(wo), start_date_local: `${wo.date}T00:00:00`,
      description: extraToText(wo), moving_time: (wo.minutes || 30) * 60, external_id: EXTERNAL_PREFIX + wo.id,
    };
  }
  const t = workoutTotals(wo.steps);
  return {
    category: 'WORKOUT',
    type: 'Run',
    name: eventName(wo),
    start_date_local: `${wo.date}T00:00:00`,
    description: eventDescription(wo, opts),
    moving_time: t.minutes * 60,
    distance: Math.round(t.km * 1000),
    external_id: EXTERNAL_PREFIX + wo.id,
  };
}

// ---------- API-client ----------

export class IntervalsClient {
  constructor({ athleteId, apiKey, proxyUrl }) {
    this.athleteId = (athleteId || '').trim();
    this.apiKey = (apiKey || '').trim();
    this.proxyUrl = (proxyUrl || '').trim().replace(/\/$/, '');
  }

  get configured() {
    return !!(this.athleteId && this.apiKey);
  }

  async request(method, path, body) {
    const base = this.proxyUrl || BASE;
    const res = await fetch(base + path, {
      method,
      headers: {
        Authorization: 'Basic ' + btoa('API_KEY:' + this.apiKey),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        Accept: 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try { const t = await res.text(); if (t) msg += `: ${t.slice(0, 300)}`; } catch { /* leeg */ }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    const txt = await res.text();
    return txt ? JSON.parse(txt) : null;
  }

  athletePath(p = '') {
    return `/api/v1/athlete/${encodeURIComponent(this.athleteId)}${p}`;
  }

  getAthlete() { return this.request('GET', this.athletePath()); }

  getSportSettings() { return this.request('GET', this.athletePath('/sport-settings')); }

  async setRunThresholdPace(secPerKm) {
    const all = await this.getSportSettings();
    const run = (all || []).find((s) => (s.types || []).includes('Run'));
    if (!run) throw new Error('Geen sportinstellingen voor hardlopen gevonden in intervals.icu.');
    const mps = 1000 / secPerKm;
    return this.request('PUT', this.athletePath(`/sport-settings/${run.id}`), { threshold_pace: mps, pace_units: 'MINS_KM' });
  }

  upsertEvents(events) {
    return this.request('POST', this.athletePath('/events/bulk?upsert=true'), events);
  }

  deleteEvent(id) {
    return this.request('DELETE', this.athletePath(`/events/${id}`));
  }

  /** Verwijder events op external_id (of id). Niet-bestaande events worden genegeerd. */
  bulkDelete(refs) {
    return this.request('PUT', this.athletePath('/events/bulk-delete'), refs);
  }

  getEvents(oldest, newest) {
    return this.request('GET', this.athletePath(`/events?oldest=${oldest}&newest=${newest}`));
  }

  getActivities(oldest, newest) {
    return this.request('GET', this.athletePath(`/activities?oldest=${oldest}&newest=${newest}`));
  }

  /** Rondes van één activiteit: { icu_intervals: [{ distance, moving_time, average_heartrate, ... }] } */
  getActivityIntervals(id) {
    return this.request('GET', `/api/v1/activity/${encodeURIComponent(id)}/intervals`);
  }

  /** Meetpunten van één activiteit: [{ type: 'time'|'distance'|'heartrate', data: [...] }] */
  getActivityStreams(id) {
    return this.request('GET', `/api/v1/activity/${encodeURIComponent(id)}/streams.json?types=time,distance,heartrate`);
  }
}

/** Duidelijke foutmelding in het Nederlands. */
export function explainError(e) {
  if (e instanceof TypeError || /Failed to fetch|NetworkError|Load failed/i.test(e.message)) {
    return 'Kon intervals.icu niet bereiken. Dit komt meestal door CORS (de browser blokkeert het verzoek). Vul een proxy-URL in (zie de uitleg hieronder) of controleer je internetverbinding.';
  }
  if (e.status === 401 || e.status === 403) return 'Athlete ID of API key klopt niet (toegang geweigerd).';
  if (e.status === 404) return 'Niet gevonden. Controleer je Athlete ID (begint meestal met een "i", bijvoorbeeld i123456).';
  if (e.status === 429) return 'Te veel verzoeken achter elkaar. Probeer het over een minuut opnieuw.';
  return `Fout van intervals.icu: ${e.message}`;
}

// ---------- Synchronisatie ----------

/**
 * Stuur trainingen naar intervals.icu. Verwijderde of verplaatste trainingen worden opgeruimd.
 * Geeft een map workoutId -> eventId terug.
 */
export async function pushWorkouts(client, workouts, previousMap = {}, removedIds = [], opts = {}) {
  const events = workouts.map((w) => toEvent(w, opts));
  const map = { ...previousMap };
  for (let i = 0; i < events.length; i += 50) {
    const res = await client.upsertEvents(events.slice(i, i + 50));
    for (const ev of res || []) {
      if (ev.external_id?.startsWith(EXTERNAL_PREFIX)) map[ev.external_id.slice(EXTERNAL_PREFIX.length)] = ev.id;
    }
  }
  if (removedIds.length) {
    await client.bulkDelete(removedIds.map((id) => ({ external_id: EXTERNAL_PREFIX + id })));
    for (const id of removedIds) delete map[id];
  }
  return map;
}

/**
 * Ruim trainingen van deze app op in intervals.icu die niet meer in het schema staan
 * (bijv. na het wijzigen van je doel of op een ander apparaat). Alleen vanaf 'from'.
 */
export async function cleanupOrphans(client, keepIds, from, to) {
  const evs = await client.getEvents(from, to);
  const keep = new Set(keepIds.map((id) => EXTERNAL_PREFIX + id));
  const orphans = (evs || []).filter((e) => e.external_id?.startsWith(EXTERNAL_PREFIX) && e.external_id !== SYNC_NOTE_PREFIX && !keep.has(e.external_id));
  if (orphans.length) await client.bulkDelete(orphans.map((e) => ({ id: e.id })));
  return orphans.length;
}

/**
 * Haal voltooide hardloopactiviteiten op en koppel ze aan geplande trainingen.
 * Volgorde: eerst via de koppeling van intervals.icu (paired_event_id), anders op datum.
 */
export async function fetchCompleted(client, workouts, eventMap, fromDate, toDate = todayStr()) {
  const acts = await client.getActivities(fromDate, toDate);
  const runs = (acts || []).filter((a) => /Run/i.test(a.type || ''));
  const byEvent = {};
  for (const [wid, eid] of Object.entries(eventMap || {})) byEvent[eid] = wid;
  const result = {};
  const used = new Set();
  for (const a of runs) {
    const wid = a.paired_event_id && byEvent[a.paired_event_id];
    if (wid) { result[wid] = summarizeActivity(a); used.add(a.id); }
  }
  for (const wo of workouts) {
    if (result[wo.id]) continue;
    const sameDay = runs.filter((a) => !used.has(a.id) && (a.start_date_local || '').slice(0, 10) === wo.date);
    if (sameDay.length) {
      const best = sameDay.sort((x, y) => Math.abs((x.distance || 0) / 1000 - wo.km) - Math.abs((y.distance || 0) / 1000 - wo.km))[0];
      result[wo.id] = summarizeActivity(best);
      used.add(best.id);
    }
  }
  const unplanned = runs.filter((a) => !used.has(a.id)).map(summarizeActivity);
  return { matched: result, unplanned };
}

export function summarizeActivity(a) {
  const km = (a.distance || 0) / 1000;
  const sec = a.moving_time || a.elapsed_time || 0;
  return {
    activityId: a.id,
    date: (a.start_date_local || '').slice(0, 10),
    name: a.name || 'Hardlopen',
    km: Math.round(km * 100) / 100,
    seconds: sec,
    pace: km > 0 ? sec / km : null,
    avgHr: a.average_heartrate || a.icu_average_hr || null,
    maxHr: a.max_heartrate || null,
    load: a.icu_training_load || null,
    rpe: a.icu_rpe || null,
    feel: a.feel || null,
    elevation: a.total_elevation_gain || null,
    cadence: a.average_cadence ? Math.round(a.average_cadence * (a.average_cadence < 120 ? 2 : 1)) : null,
    url: `https://intervals.icu/activities/${a.id}`,
  };
}

// ---------- Instellingen bewaren in intervals.icu (voor een tweede apparaat) ----------

function encodeSettings(settings) {
  const json = JSON.stringify(settings);
  return btoa(unescape(encodeURIComponent(json)));
}

function decodeSettings(b64) {
  return JSON.parse(decodeURIComponent(escape(atob(b64))));
}

/** Slaat schema-instellingen op als notitie in de intervals.icu-agenda (zonder API key). */
export async function saveSettingsNote(client, settings, date) {
  const ev = {
    category: 'NOTE',
    name: 'Hardloop-app: schema-instellingen',
    start_date_local: `${date}T00:00:00`,
    description: 'Deze notitie bewaart de instellingen van je hardloopschema, zodat je telefoon en laptop hetzelfde schema tonen. Niet aanpassen.\n\n' + `HLA:${encodeSettings(settings)}`,
    external_id: SYNC_NOTE_PREFIX,
  };
  return client.upsertEvents([ev]);
}

export async function loadSettingsNote(client) {
  const today = todayStr();
  const evs = await client.getEvents(addDays(today, -400), addDays(today, 400));
  const notes = (evs || []).filter((e) => e.external_id === SYNC_NOTE_PREFIX || /HLA:/.test(e.description || ''));
  if (!notes.length) return null;
  const m = /HLA:([A-Za-z0-9+/=]+)/.exec(notes[0].description || '');
  return m ? decodeSettings(m[1]) : null;
}

// ---------- Agenda-export (.ics) ----------
export function toICS(workouts, extras = [], opts = {}) {
  const escTxt = (t) => String(t || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
  const fold = (line) => line.match(/.{1,73}/g).join('\r\n ');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const ev = (id, date, title, desc) => [
    'BEGIN:VEVENT', `UID:${id}@loopschema`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${date.replace(/-/g, '')}`,
    `DTEND;VALUE=DATE:${addDays(date, 1).replace(/-/g, '')}`, fold(`SUMMARY:${escTxt(title)}`), fold(`DESCRIPTION:${escTxt(desc)}`), 'END:VEVENT',
  ].join('\r\n');
  const items = [
    ...workouts.map((w) => ev(w.id, w.date, `🏃 ${w.title.replace(/^🏁\s*/, '🏁 ')} (${w.km} km)`, eventDescription(w, opts))),
    ...extras.map((x) => ev(x.id, x.date, `💪 ${x.title}`, extraToText(x))),
  ];
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Mijn Loopschema//NL', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Loopschema', ...items, 'END:VCALENDAR'].join('\r\n');
}
