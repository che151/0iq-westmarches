import { GameError } from './errors.js';
import { addItem } from './inventory.js';
import { assertCanAct, getStatus } from './actions.js';
import { transaction } from '../db/index.js';

export const SOURCES = ['forage', 'mining'];

export const d100 = () => 1 + Math.floor(Math.random() * 100);

// Uses today's action to roll on a d100 table. Returns what was found.
export function gather(db, discordId, source, { now = new Date(), timezone, resetHour, roll = d100 } = {}) {
  if (!SOURCES.includes(source)) throw new GameError(`You can gather by ${SOURCES.join(' or ')}.`);
  return transaction(db, () => {
    const status = getStatus(db, discordId, { now, timezone, resetHour });
    assertCanAct(status);
    const n = roll();
    const entry = db.prepare(`
      SELECT g.roll, i.id, i.name, i.rarity, i.category, i.description FROM gather_rolls g
      LEFT JOIN items i ON i.id = g.item_id WHERE g.source = ? AND g.roll = ?`).get(source, n);
    if (!entry) throw new Error(`No ${source} table entry for roll ${n}`);
    const qty = entry.id ? 1 : 0;
    db.prepare(`INSERT INTO actions (player_id, game_date, kind, source, item_id, qty)
      VALUES (?, ?, 'gather', ?, ?, ?)`).run(status.player.id, status.today, source, entry.id, qty);
    if (entry.id) addItem(db, status.player.id, entry.id, qty);
    return {
      player: status.player, source, roll: n, qty, resetAt: status.resetAt,
      item: entry.id ? { id: entry.id, name: entry.name, rarity: entry.rarity, category: entry.category,
        description: entry.description } : null,
      secret: !entry.id,
    };
  });
}
