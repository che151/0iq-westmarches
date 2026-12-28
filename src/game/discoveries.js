// Secret discoveries: a 100 while gathering. Each waits on a list until a DM says what it was:
// items or gold, or just a text (a map, a rumour, a strange door).
import { GameError } from './errors.js';
import { addItem } from './inventory.js';
import { effectiveDm } from './world.js';
import { transaction } from '../db/index.js';

const SELECT = `SELECT d.*, p.discord_id, p.name AS player_name, a.name AS area_name, a.location_id, v.name AS activity_name
  FROM discoveries d JOIN players p ON p.id = d.player_id LEFT JOIN areas a ON a.id = d.area_id LEFT JOIN activities v ON v.key = a.activity`;

export function getDiscovery(db, id) {
  const d = db.prepare(`${SELECT} WHERE d.id = ?`).get(Number(id));
  if (!d) throw new GameError('That discovery no longer exists (their action may have been undone).');
  return { ...d, dm: effectiveDm(db, d.location_id) };
}

export const openDiscoveries = (db) => db.prepare(`${SELECT} WHERE d.resolved_at IS NULL ORDER BY d.id LIMIT 25`).all()
  .map((d) => ({ ...d, dm: effectiveDm(db, d.location_id) }));
export const resolvedDiscoveries = (db, limit = 10) => db.prepare(`${SELECT} WHERE d.resolved_at IS NOT NULL
  ORDER BY d.resolved_at DESC, d.id DESC LIMIT ?`).all(limit).map((d) => ({ ...d }));

export function requireOpen(db, id) {
  const d = getDiscovery(db, id);
  if (d.resolved_at) throw new GameError(`<@${d.resolved_by}> already resolved that one.`);
  return d;
}

// `items`: [[item id, how many]] go to the player. `result`: the readable text kept with it.
export function resolveDiscovery(db, id, dmId, { items = [], result }, now = new Date()) {
  return transaction(db, () => {
    const d = requireOpen(db, id);
    const text = String(result ?? '').trim().slice(0, 1000);
    if (!items.length && !text) throw new GameError('Say what they found, or give them something.');
    for (const [itemId, qty] of items) addItem(db, d.player_id, itemId, qty);
    db.prepare('UPDATE discoveries SET resolved_at = ?, resolved_by = ?, result = ? WHERE id = ?').run(now.toISOString(), dmId, text, d.id);
    return getDiscovery(db, d.id);
  });
}
