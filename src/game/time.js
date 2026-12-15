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
