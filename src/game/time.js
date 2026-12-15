// A "game day" is a calendar date in one timezone; the day resets at midnight there.

export function gameDate(now = new Date(), timezone = 'Europe/Madrid') {
  // en-CA formats dates as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

export function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// The moment the next game day starts (midnight in the timezone), as a Date.
export function nextReset(now = new Date(), timezone = 'Europe/Madrid') {
  const today = gameDate(now, timezone);
  // binary search, in whole seconds, for the first second of the next day
  let lo = Math.floor(now.getTime() / 1000);
  let hi = lo + 27 * 3600; // a day can be 25h long around DST changes
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (gameDate(new Date(mid * 1000), timezone) === today) lo = mid; else hi = mid;
  }
  return new Date(hi * 1000);
}
