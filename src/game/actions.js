// The daily action: who has acted today, who is busy crafting, finishing crafts.
import { GameError } from './errors.js';
import { addItem } from './inventory.js';
import { requirePlayer } from './players.js';
import { addDays, formatWait, gameDate, nextReset } from './time.js';
import { transaction } from '../db/index.js';

// The moment a given game day starts.
export function dayStartsAt(date, { now = new Date(), timezone, resetHour } = {}) {
  let t = now;
  for (let i = 0; i < 400 && gameDate(t, timezone, resetHour) < date; i++) t = nextReset(t, timezone, resetHour);
  return t;
}

// Delivers every craft whose finish day has come (for one player, or everyone).
// Returns what was delivered, so the bot can tell the players.
export function deliverCrafts(db, { now = new Date(), timezone, resetHour, playerId = null } = {}) {
  const today = gameDate(now, timezone, resetHour);
  return transaction(db, () => {
    const due = db.prepare(`
      SELECT a.id, a.player_id, p.discord_id, r.name AS recipe_name, r.output_item_id, r.output_qty,
             i.name AS output_name
      FROM actions a JOIN recipes r ON r.id = a.recipe_id JOIN players p ON p.id = a.player_id
      JOIN items i ON i.id = r.output_item_id
      WHERE a.kind = 'craft' AND a.done = 0 AND a.finishes_on <= ? AND (? IS NULL OR a.player_id = ?)`)
      .all(today, playerId, playerId);
    for (const c of due) {
      addItem(db, c.player_id, c.output_item_id, c.output_qty);
      db.prepare('UPDATE actions SET done = 1 WHERE id = ?').run(c.id);
    }
    return due.map((c) => ({ ...c }));
  });
}

// What a player is doing today: their action (if any) and any unfinished craft.
// Finished crafts are delivered first.
export function getStatus(db, discordId, { now = new Date(), timezone, resetHour } = {}) {
  const player = requirePlayer(db, discordId);
  const delivered = deliverCrafts(db, { now, timezone, resetHour, playerId: player.id });
  const today = gameDate(now, timezone, resetHour);
  const resetAt = nextReset(now, timezone, resetHour);
  const action = db.prepare(`
    SELECT a.*, i.name AS item_name, r.name AS recipe_name FROM actions a
    LEFT JOIN items i ON i.id = a.item_id LEFT JOIN recipes r ON r.id = a.recipe_id
    WHERE a.player_id = ? AND a.game_date = ?`).get(player.id, today) ?? null;
  const craft = db.prepare(`
    SELECT a.*, r.name AS recipe_name FROM actions a JOIN recipes r ON r.id = a.recipe_id
    WHERE a.player_id = ? AND a.done = 0`).get(player.id) ?? null;
  const craftReadyAt = craft ? dayStartsAt(craft.finishes_on, { now, timezone, resetHour }) : null;
  return { player, today, action, craft, craftReadyAt, delivered, canAct: !action && !craft, now, resetAt };
}

// Throws a friendly error if the player can't take an action today.
export function assertCanAct(status) {
  if (status.craft) {
    throw new GameError(`You're busy crafting **${status.craft.recipe_name}**. ` +
      `It's ready in ${formatWait(status.craftReadyAt - status.now)}.`);
  }
  if (status.action) {
    throw new GameError(`You've already used today's action. You can act again in ${formatWait(status.resetAt - status.now)}.`);
  }
}

// DM tool: undo a player's action today. A gather takes the item back;
// an unfinished craft gives the ingredients back.
export function resetAction(db, discordId, { now = new Date(), timezone, resetHour } = {}) {
  return transaction(db, () => {
    const status = getStatus(db, discordId, { now, timezone, resetHour });
    const a = status.craft ?? status.action;
    if (!a) throw new GameError(`${status.player.name} hasn't acted today and isn't crafting.`);
    const pid = status.player.id;
    if (a.kind === 'craft' && !a.done) {
      const inputs = db.prepare('SELECT item_id, qty FROM recipe_inputs WHERE recipe_id = ?').all(a.recipe_id);
      for (const i of inputs) addItem(db, pid, i.item_id, i.qty);
    } else if (a.kind === 'craft') {
      throw new GameError(`${status.player.name}'s craft today is already finished, so it can't be undone.`);
    } else if (a.item_id && a.qty) {
      const have = db.prepare('SELECT qty FROM player_inventory WHERE player_id = ? AND item_id = ?')
        .get(pid, a.item_id)?.qty ?? 0;
      const back = Math.min(have, a.qty);
      if (back) {
        db.prepare('UPDATE player_inventory SET qty = qty - ? WHERE player_id = ? AND item_id = ?').run(back, pid, a.item_id);
        db.prepare('DELETE FROM player_inventory WHERE player_id = ? AND item_id = ? AND qty = 0').run(pid, a.item_id);
      }
    }
    db.prepare('DELETE FROM actions WHERE id = ?').run(a.id);
    return { player: status.player, action: a };
  });
}

// DM tool for testing: make a player's running craft finish now.
export function finishCraftNow(db, discordId, { now = new Date(), timezone, resetHour } = {}) {
  return transaction(db, () => {
    const player = requirePlayer(db, discordId, 'That player');
    const today = gameDate(now, timezone, resetHour);
    const open = db.prepare("SELECT id FROM actions WHERE player_id = ? AND kind = 'craft' AND done = 0").get(player.id);
    if (!open) throw new GameError(`${player.name} isn't crafting anything.`);
    db.prepare('UPDATE actions SET finishes_on = ? WHERE id = ?').run(today, open.id);
    return { player, delivered: deliverCrafts(db, { now, timezone, resetHour, playerId: player.id }) };
  });
}

export { addDays };
