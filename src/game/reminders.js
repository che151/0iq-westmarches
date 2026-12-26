// The opt-in evening reminder: "you haven't used today's action".
import { getStatus } from './actions.js';
import { requirePlayer } from './players.js';
import { gameDate, wallClock } from './time.js';

// Is it past the reminder hour of this game day? Counted from the reset, so an hour after midnight works too.
function isEvening(now, { timezone, resetHour }, reminderHour) {
  const { hour } = wallClock(now, timezone);
  return (hour - resetHour + 24) % 24 >= (reminderHour - resetHour + 24) % 24;
}

// Turning it on late in the day starts tomorrow: they're looking at their action right now.
export function setReminder(db, discordId, on, { now = new Date(), timezone, resetHour, reminderHour }) {
  const player = requirePlayer(db, discordId);
  const skipToday = on && isEvening(now, { timezone, resetHour }, reminderHour);
  db.prepare('UPDATE players SET remind = ?, reminded_on = ? WHERE id = ?')
    .run(on ? 1 : 0, skipToday ? gameDate(now, timezone, resetHour) : player.reminded_on, player.id);
}

// Who should get the reminder now. Each player is checked once a day, so nobody gets it twice.
export function dueReminders(db, { now = new Date(), timezone, resetHour, reminderHour }) {
  if (!isEvening(now, { timezone, resetHour }, reminderHour)) return [];
  const today = gameDate(now, timezone, resetHour);
  const players = db.prepare(`SELECT id, discord_id FROM players WHERE remind = 1 AND banned_at IS NULL AND left_at IS NULL
    AND (reminded_on IS NULL OR reminded_on < ?)`).all(today);
  const due = [];
  for (const p of players) {
    const status = getStatus(db, p.discord_id, { now, timezone, resetHour });
    db.prepare('UPDATE players SET reminded_on = ? WHERE id = ?').run(today, p.id);
    if (status.canAct) due.push({ discord_id: p.discord_id, paused: status.paused, resetAt: status.resetAt });
  }
  return due;
}
