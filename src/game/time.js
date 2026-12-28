// A "game day" runs from the reset hour (default 07:00) in one timezone to the same
// hour the next day. A game day is named by the calendar date it starts on.

function localParts(now, timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type).value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
}

export function gameDate(now = new Date(), timezone = 'Europe/Madrid', resetHour = 0) {
  const { date, hour } = localParts(now, timezone);
  return hour < resetHour ? addDays(date, -1) : date;
}

export function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// "5 Jan": a game day is a plain date, so every reader sees the same one.
export const dayText = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

// Whole days from one date to another ('YYYY-MM-DD').
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

// The moment the next game day starts, as a Date.
export function nextReset(now = new Date(), timezone = 'Europe/Madrid', resetHour = 0) {
  const today = gameDate(now, timezone, resetHour);
  // binary search, in whole seconds, for the first second of the next game day
  let lo = Math.floor(now.getTime() / 1000);
  let hi = lo + 27 * 3600; // a day can be 25h long around DST changes
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (gameDate(new Date(mid * 1000), timezone, resetHour) === today) lo = mid; else hi = mid;
  }
  return new Date(hi * 1000);
}

// "11 h 26 min", "45 min", "less than a minute"
export function formatWait(ms) {
  const totalMin = Math.floor(ms / 60000);
  if (totalMin < 1) return 'less than a minute';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

// How far `timezone` is ahead of UTC at a given moment, in ms.
export function offsetAt(ms, timezone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
}

// A wall-clock time in `timezone` (e.g. 19:00 in Madrid) -> the real moment, as a Date.
export function localTimeToDate({ year, month, day, hour = 0, minute = 0 }, timezone) {
  const naive = Date.UTC(year, month - 1, day, hour, minute);
  let ms = naive - offsetAt(naive, timezone);
  ms = naive - offsetAt(ms, timezone); // second pass gets DST edges right
  return new Date(ms);
}

// The real moment `iso` as a wall clock in `timezone`: { year, month, day, hour, minute }
export function wallClock(iso, timezone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(new Date(iso)).map((x) => [x.type, Number(x.value)]));
  return { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute };
}
