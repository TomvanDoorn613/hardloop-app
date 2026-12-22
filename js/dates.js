// Datumhulpjes. Datums zijn strings 'YYYY-MM-DD' en worden in UTC gerekend,
// zodat zomer- en wintertijd geen dagen laten verspringen.

export function parseDate(str) {
  const [y, m, d] = str.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function fmtDate(date) {
  return date.toISOString().slice(0, 10);
}

export function addDays(str, n) {
  const d = parseDate(str);
  d.setUTCDate(d.getUTCDate() + n);
  return fmtDate(d);
}

/** 0 = maandag ... 6 = zondag */
export function weekday(str) {
  return (parseDate(str).getUTCDay() + 6) % 7;
}

export function mondayOf(str) {
  return addDays(str, -weekday(str));
}

export function daysBetween(a, b) {
  return Math.round((parseDate(b) - parseDate(a)) / 86400000);
}

export function todayStr() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

export const DAY_NAMES = ['maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag', 'zondag'];
export const DAY_SHORT = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];

export function prettyDate(str, withDay = true) {
  const d = parseDate(str);
  const txt = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return withDay ? `${DAY_SHORT[weekday(str)]} ${txt}` : txt;
}

export function isoWeekNumber(str) {
  const d = parseDate(str);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d - firstThursday) / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
}
