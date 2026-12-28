// The daily action: who has acted today, who is busy crafting, finishing crafts.
import { GameError } from './errors.js';
import { addItem } from './inventory.js';
import { requirePlayer } from './players.js';
import { actionsAllowed } from './events.js';
import { addDays, dayText, daysBetween, formatWait, gameDate, nextReset } from './time.js';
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
      SELECT id FROM actions
      WHERE kind = 'craft' AND done = 0 AND paused_on IS NULL AND finishes_on <= ? AND (? IS NULL OR player_id = ?)`)
      .all(today, playerId, playerId);
    return due.map((c) => deliver(db, c.id));
  });
}

function deliver(db, actionId) {
  const c = db.prepare(`
    SELECT a.id, a.player_id, p.discord_id, r.name AS recipe_name, r.output_item_id, r.output_qty, i.name AS output_name
    FROM actions a JOIN recipes r ON r.id = a.recipe_id JOIN players p ON p.id = a.player_id
    JOIN items i ON i.id = r.output_item_id WHERE a.id = ?`).get(actionId);
  addItem(db, c.player_id, c.output_item_id, c.output_qty);
  db.prepare('UPDATE actions SET done = 1 WHERE id = ?').run(c.id);
  return { ...c };
}

// What a player is doing today: their action (if any), the craft they're busy with, or the one they
// paused (which leaves them free to act). Finished crafts are delivered first.
export function getStatus(db, discordId, { now = new Date(), timezone, resetHour } = {}) {
  const player = requirePlayer(db, discordId);
  const delivered = deliverCrafts(db, { now, timezone, resetHour, playerId: player.id });
  const today = gameDate(now, timezone, resetHour);
  const resetAt = nextReset(now, timezone, resetHour);
  // today's actions, newest first (more than one is only possible with extra actions)
  const actions = db.prepare(`
    SELECT a.*, i.name AS item_name, r.name AS recipe_name FROM actions a
    LEFT JOIN items i ON i.id = a.item_id LEFT JOIN recipes r ON r.id = a.recipe_id
    WHERE a.player_id = ? AND a.game_date = ? AND a.paused_on IS NULL AND a.cancelled_on IS NULL ORDER BY a.id DESC`).all(player.id, today);
  const action = actions[0] ?? null;
  const open = db.prepare(`
    SELECT a.*, r.name AS recipe_name FROM actions a JOIN recipes r ON r.id = a.recipe_id
    WHERE a.player_id = ? AND a.done = 0`).get(player.id) ?? null;
  const craft = open && !open.paused_on ? { ...open, days_left: daysBetween(today, open.finishes_on) } : null;
  const paused = open?.paused_on ? open : null;
  const craftReadyAt = craft ? dayStartsAt(craft.finishes_on, { now, timezone, resetHour }) : null;
  // A craft keeps the player busy every day until it's done; an extra action can still be used meanwhile.
  const used = actions.length + (craft && !actions.some((a) => a.id === craft.id) ? 1 : 0);
  const { allowed, pause, extras } = actionsAllowed(db, today);
  return { player, today, action, actions, craft, paused, craftReadyAt, delivered, used, allowed, pause, extras,
    canAct: used < allowed, now, resetAt };
}

export const pauseText = (p) => `Daily actions are paused${p.to_day ? ` until ${dayText(addDays(p.to_day, 1))}` : ' for now'}` +
  `${p.reason ? `: ${p.reason}` : ''}. Running crafts go on.`;

// Throws a friendly error if the player can't take an action today.
export function assertCanAct(status) {
  if (status.canAct) return;
  if (status.pause) throw new GameError(`⏸️ ${pauseText(status.pause)}`);
  if (status.craft) {
    throw new GameError(`You're busy crafting **${status.craft.recipe_name}**. ` +
      `It's ready in ${formatWait(status.craftReadyAt - status.now)}. You can pause or cancel it in \`/status\`.`);
  }
  if (status.action) {
    throw new GameError(`You've already used ${status.allowed > 1 ? `your ${status.allowed} actions today` : "today's action"}. You can act again in ${formatWait(status.resetAt - status.now)}.`);
  }
}

// DM tool: undo a player's action today. A gather takes the item back;
// an unfinished craft gives all the ingredients back. A paused craft is only undone if they did nothing else today.
export function resetAction(db, discordId, { now = new Date(), timezone, resetHour } = {}) {
  return transaction(db, () => {
    const status = getStatus(db, discordId, { now, timezone, resetHour });
    const a = status.action ?? status.craft ?? status.paused; // the last thing they did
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
    db.prepare('DELETE FROM discoveries WHERE action_id = ? AND resolved_at IS NULL').run(a.id);
    db.prepare('DELETE FROM actions WHERE id = ?').run(a.id);
    return { player: status.player, action: a };
  });
}

// DM tool for testing: make a player's craft finish now, running or paused.
export function finishCraftNow(db, discordId, { now = new Date(), timezone, resetHour } = {}) {
  return transaction(db, () => {
    const player = requirePlayer(db, discordId, 'That player');
    const today = gameDate(now, timezone, resetHour);
    const open = db.prepare("SELECT id FROM actions WHERE player_id = ? AND kind = 'craft' AND done = 0").get(player.id);
    if (!open) throw new GameError(`${player.name} isn't crafting anything.`);
    db.prepare('UPDATE actions SET finishes_on = ? WHERE id = ?').run(today, open.id);
    return { player, delivered: [deliver(db, open.id)] };
  });
}

// What a player did, newest first, one page at a time.
export function actionHistory(db, playerId, { page = 0, size = 10 } = {}) {
  const total = db.prepare('SELECT count(*) AS n FROM actions WHERE player_id = ?').get(playerId).n;
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  const rows = db.prepare(`
    SELECT a.*, i.name AS item_name, r.name AS recipe_name, r.output_qty, o.name AS output_name,
      g.name AS area_name, v.emoji AS activity_emoji, v.name AS activity_name
    FROM actions a LEFT JOIN areas g ON g.id = a.area_id LEFT JOIN activities v ON v.key = a.source LEFT JOIN items i ON i.id = a.item_id LEFT JOIN recipes r ON r.id = a.recipe_id
    LEFT JOIN items o ON o.id = r.output_item_id
    WHERE a.player_id = ? ORDER BY COALESCE(a.started_on, a.game_date) DESC, a.id DESC LIMIT ? OFFSET ?`)
    .all(playerId, size, p * size).map((a) => ({ ...a }));
  return { rows, total, page: p, pages };
}

export { addDays };
