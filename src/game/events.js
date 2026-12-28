// Game-wide events (admins): extra actions for everyone on some days, or a pause in which nobody can act.
// Price events live with the shop (src/game/shop.js).
import { GameError } from './errors.js';
import { addDays } from './time.js';

const running = (db, day) => db.prepare('SELECT * FROM game_events WHERE from_day <= ? AND (to_day IS NULL OR to_day >= ?) ORDER BY id').all(day, day);

// How many actions a player has on a game day, and why.
export function actionsAllowed(db, day) {
  const now = running(db, day);
  const pause = now.find((e) => e.kind === 'pause') ?? null;
  const extras = now.filter((e) => e.kind === 'extra');
  return { allowed: pause ? 0 : 1 + extras.reduce((n, e) => n + e.amount, 0), pause, extras };
}

// Events running today or still to come.
export const currentEvents = (db, today) => db.prepare('SELECT * FROM game_events WHERE to_day IS NULL OR to_day >= ? ORDER BY from_day, id')
  .all(today).map((e) => ({ ...e }));

function number(text, what, max) {
  const n = Number(String(text).trim());
  if (!Number.isInteger(n) || n < 1 || n > max) throw new GameError(`${what} must be a whole number from 1 to ${max}.`);
  return n;
}

// Starts today. `days` empty = until an admin ends it.
export function addEvent(db, actorId, kind, { amount = 1, days = null, reason = null }, today) {
  if (!['extra', 'pause'].includes(kind)) throw new GameError('Unknown kind of event.');
  if (kind === 'pause' && running(db, today).some((e) => e.kind === 'pause')) throw new GameError('Daily actions are already paused.');
  const n = kind === 'extra' ? number(amount, 'The extra actions', 5) : 1;
  const d = String(days ?? '').trim() ? number(days, 'The days', 60) : null;
  const id = db.prepare('INSERT INTO game_events (kind, amount, from_day, to_day, reason, created_by) VALUES (?, ?, ?, ?, ?, ?)')
    .run(kind, n, today, d ? addDays(today, d - 1) : null, String(reason ?? '').trim().slice(0, 200) || null, actorId).lastInsertRowid;
  return { ...db.prepare('SELECT * FROM game_events WHERE id = ?').get(id) };
}

export function endEvent(db, id) {
  const e = db.prepare('SELECT * FROM game_events WHERE id = ?').get(Number(id));
  if (!e) throw new GameError('That already ended.');
  db.prepare('DELETE FROM game_events WHERE id = ?').run(e.id);
  return e;
}
