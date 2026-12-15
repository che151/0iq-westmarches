import { GameError } from './errors.js';
import { addItem } from './inventory.js';
import { requirePlayer } from './players.js';
import { formatWait, gameDate, nextReset } from './time.js';
import { transaction } from '../db/index.js';

export const SOURCES = ['forage', 'mining'];

export const d100 = () => 1 + Math.floor(Math.random() * 100);

// What a player is doing today: their action (if any) and any unfinished craft.
export function getStatus(db, discordId, { now = new Date(), timezone, resetHour } = {}) {
  const player = requirePlayer(db, discordId);
  const today = gameDate(now, timezone, resetHour);
  const resetAt = nextReset(now, timezone, resetHour);
  const action = db.prepare(`
    SELECT a.*, i.name AS item_name, r.name AS recipe_name FROM actions a
    LEFT JOIN items i ON i.id = a.item_id LEFT JOIN recipes r ON r.id = a.recipe_id
    WHERE a.player_id = ? AND a.game_date = ?`).get(player.id, today) ?? null;
  const craft = db.prepare(`
    SELECT a.*, r.name AS recipe_name FROM actions a JOIN recipes r ON r.id = a.recipe_id
    WHERE a.player_id = ? AND a.done = 0`).get(player.id) ?? null;
  return { player, today, action, craft, canAct: !action && !craft, now, resetAt };
}

// Throws a friendly error if the player can't take an action today.
export function assertCanAct(status) {
  if (status.craft) {
    throw new GameError(`You're busy crafting **${status.craft.recipe_name}** until ${status.craft.finishes_on}.`);
  }
  if (status.action) {
    throw new GameError(`You've already used today's action. You can act again in ${formatWait(status.resetAt - status.now)}.`);
  }
}

// Uses today's action to roll on a d100 table. Returns what was found.
export function gather(db, discordId, source, { now = new Date(), timezone, resetHour, roll = d100 } = {}) {
  if (!SOURCES.includes(source)) throw new GameError(`You can gather by ${SOURCES.join(' or ')}.`);
  return transaction(db, () => {
    const status = getStatus(db, discordId, { now, timezone, resetHour });
    assertCanAct(status);
    const n = roll();
    const entry = db.prepare(`
      SELECT g.roll, i.id, i.name, i.rarity, i.category FROM gather_rolls g
      LEFT JOIN items i ON i.id = g.item_id WHERE g.source = ? AND g.roll = ?`).get(source, n);
    if (!entry) throw new Error(`No ${source} table entry for roll ${n}`);
    const qty = entry.id ? 1 : 0;
    db.prepare(`INSERT INTO actions (player_id, game_date, kind, item_id, qty)
      VALUES (?, ?, 'gather', ?, ?)`).run(status.player.id, status.today, entry.id, qty);
    if (entry.id) addItem(db, status.player.id, entry.id, qty);
    return {
      player: status.player, source, roll: n, qty, resetAt: status.resetAt,
      item: entry.id ? { id: entry.id, name: entry.name, rarity: entry.rarity, category: entry.category } : null,
      secret: !entry.id,
    };
  });
}

// DM tool: undo a player's action today (for mistakes or testing). Gathered items are taken back.
export function resetAction(db, discordId, { now = new Date(), timezone, resetHour } = {}) {
  return transaction(db, () => {
    const status = getStatus(db, discordId, { now, timezone, resetHour });
    if (!status.action) throw new GameError(`${status.player.name} hasn't acted today.`);
    const a = status.action;
    if (a.kind === 'craft') {
      throw new GameError("That's a craft; cancelling crafts comes with the crafting milestone.");
    }
    if (a.item_id && a.qty) {
      const have = db.prepare('SELECT qty FROM player_inventory WHERE player_id = ? AND item_id = ?')
        .get(status.player.id, a.item_id)?.qty ?? 0;
      const back = Math.min(have, a.qty);
      if (back) {
        db.prepare('UPDATE player_inventory SET qty = qty - ? WHERE player_id = ? AND item_id = ?')
          .run(back, status.player.id, a.item_id);
        db.prepare('DELETE FROM player_inventory WHERE player_id = ? AND item_id = ? AND qty = 0')
          .run(status.player.id, a.item_id);
      }
    }
    db.prepare('DELETE FROM actions WHERE id = ?').run(a.id);
    return { player: status.player, action: a };
  });
}
