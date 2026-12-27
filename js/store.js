// Opslag in de browser (localStorage). Alles blijft op dit apparaat.

const KEY = 'hardloop-app-state-v1';

export function emptyState() {
  return {
    settings: null,
    plan: null,
    intervals: { athleteId: '', apiKey: '', proxyUrl: '' },
    eventMap: {},       // workoutId -> intervals.icu event id
    pushedHash: {},     // workoutId -> hash van wat er naar intervals.icu is gestuurd
    completed: {},      // workoutId -> samenvatting activiteit
    manualDone: {},     // workoutId -> true (handmatig afgevinkt)
    unplanned: [],      // losse runs zonder geplande training
    feedback: {},       // workoutId -> { feel: 'makkelijk'|'goed'|'zwaar', rpe: 1-10, note }
    runDetails: {},     // activityId -> { splits, laps, drift, woId, steps } voor de feedback na een run
    extrasDone: {},     // extraId -> true
    dismissed: {},      // inzicht-id -> true (weggeklikt)
    view: { schema: 'lijst' },
    lastSync: null,
    lastPush: null,
  };
}

export function loadState() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return emptyState();
    return { ...emptyState(), ...JSON.parse(raw) };
  } catch {
    return emptyState();
  }
}

export function saveState(state) {
  localStorage.setItem(KEY, JSON.stringify(state));
}

export function exportState(state, includeKey = false) {
  const copy = JSON.parse(JSON.stringify(state));
  if (!includeKey) copy.intervals.apiKey = '';
  delete copy.plan; // wordt opnieuw gegenereerd
  return JSON.stringify(copy, null, 2);
}

export function hashString(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
