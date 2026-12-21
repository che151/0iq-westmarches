// What DMs and admins can do to players, PCs and the hub fund, and the log of it all.
import { GameError } from './errors.js';
import { findItem, getQty, isCoins, removeItem } from './inventory.js';
import { addToHub, hubQty, removeFromHub } from './hub.js';
import { parseCoins, formatCoins } from './money.js';
import { requirePlayer } from './players.js';
import { transaction } from '../db/index.js';

// ---- the log ----------------------------------------------------------------------

export function logAction(db, actorId, action, { target = null, details = null } = {}) {
  db.prepare('INSERT INTO staff_log (actor_id, action, target_id, details) VALUES (?, ?, ?, ?)')
    .run(actorId, action, target, details);
}

export function recentLog(db, { page = 0, size = 15, target = null } = {}) {
  const where = target ? 'WHERE target_id = ?' : '';
  const args = target ? [target] : [];
  const total = db.prepare(`SELECT COUNT(*) AS n FROM staff_log ${where}`).get(...args).n;
  const rows = db.prepare(`SELECT * FROM staff_log ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...args, size, page * size);
  return { rows, total, pages: Math.max(1, Math.ceil(total / size)) };
}

// ---- amounts ------------------------------------------------------------------------

// "3 gp 5 sp" for gold, a whole number for items, or "all" when taking.
export function parseQty(item, amount, have = null) {
  const a = String(amount ?? '').trim().toLowerCase();
  if (a === 'all' && have != null) {
    if (!have) throw new GameError(`There's no ${item.name === 'Coins' ? 'gold' : item.name} to take.`);
    return have;
  }
  if (item.name === 'Coins') return parseCoins(a);
  const n = Number(a);
  if (!Number.isInteger(n) || n <= 0) throw new GameError('The amount must be a whole number above 0' + (have != null ? ', or "all".' : '.'));
  return n;
}

export const showQty = (item, qty) => (item.name === 'Coins' ? formatCoins(qty) : `${qty} ${item.name}`);

// ---- a player's things (the "take" list) ------------------------------------------

export function playerItems(db, playerId) {
  return db.prepare(`SELECT i.id, i.name, pi.qty FROM player_inventory pi JOIN items i ON i.id = pi.item_id
    WHERE pi.player_id = ? AND pi.qty > 0 ORDER BY i.name = 'Coins' DESC, i.name`).all(playerId);
}

export function takeFromPlayer(db, discordId, itemName, amount) {
  return transaction(db, () => {
    const player = requirePlayer(db, discordId, 'That player');
    const item = findItem(db, itemName);
    const qty = parseQty(item, amount, getQty(db, player.id, item.id));
    removeItem(db, player.id, item.id, qty);
    return { player, item, qty, total: getQty(db, player.id, item.id) };
  });
}

// ---- players and PCs (admins) -------------------------------------------------------

export function renamePlayer(db, discordId, name) {
  const player = requirePlayer(db, discordId, 'That player');
  const clean = String(name ?? '').trim();
  if (!clean) throw new GameError('The name can’t be empty.');
  db.prepare('UPDATE players SET name = ? WHERE id = ?').run(clean.slice(0, 60), player.id);
  return { old: player.name, player: requirePlayer(db, discordId, 'That player') };
}

export function banPlayer(db, discordId, reason = null) {
  const player = requirePlayer(db, discordId, 'That player');
  if (player.banned_at) throw new GameError(`${player.name} is already banned.`);
  db.prepare('UPDATE players SET banned_at = CURRENT_TIMESTAMP, ban_reason = ? WHERE id = ?')
    .run(String(reason ?? '').trim() || null, player.id);
  return requirePlayer(db, discordId, 'That player');
}

export function unbanPlayer(db, discordId) {
  const player = requirePlayer(db, discordId, 'That player');
  if (!player.banned_at) throw new GameError(`${player.name} isn't banned.`);
  db.prepare('UPDATE players SET banned_at = NULL, ban_reason = NULL WHERE id = ?').run(player.id);
  return requirePlayer(db, discordId, 'That player');
}

export function getCharacter(db, id) {
  const c = db.prepare(`SELECT c.*, p.discord_id, p.name AS player_name FROM characters c
    JOIN players p ON p.id = c.player_id WHERE c.id = ?`).get(Number(id));
  if (!c) throw new GameError('That PC no longer exists.');
  return c;
}

export function banCharacter(db, id, reason = null) {
  const c = getCharacter(db, id);
  if (c.banned_at) throw new GameError(`${c.name} is already banned.`);
  db.prepare('UPDATE characters SET banned_at = CURRENT_TIMESTAMP, ban_reason = ? WHERE id = ?')
    .run(String(reason ?? '').trim() || null, c.id);
  return getCharacter(db, id);
}

export function unbanCharacter(db, id) {
  const c = getCharacter(db, id);
  if (!c.banned_at) throw new GameError(`${c.name} isn't banned.`);
  db.prepare('UPDATE characters SET banned_at = NULL, ban_reason = NULL WHERE id = ?').run(c.id);
  return getCharacter(db, id);
}

// Deletes the PC. Their quest sign-ups go too.
export function deleteCharacter(db, id) {
  return transaction(db, () => {
    const c = getCharacter(db, id);
    db.prepare('DELETE FROM quest_signups WHERE character_id = ?').run(c.id);
    db.prepare('DELETE FROM characters WHERE id = ?').run(c.id);
    return c;
  });
}

// ---- the hub fund (admins) ------------------------------------------------------------

export function hubItems(db) {
  return db.prepare(`SELECT i.id, i.name, h.qty FROM hub_inventory h JOIN items i ON i.id = h.item_id
    WHERE h.qty > 0 ORDER BY i.name = 'Coins' DESC, i.name`).all();
}

export function hubGive(db, itemName, amount) {
  return transaction(db, () => {
    const item = findItem(db, itemName);
    const qty = parseQty(item, amount);
    addToHub(db, item.id, qty);
    return { item, qty, total: hubQty(db, item.id) };
  });
}

export function hubTake(db, itemName, amount) {
  return transaction(db, () => {
    const item = findItem(db, itemName);
    const qty = parseQty(item, amount, hubQty(db, item.id));
    removeFromHub(db, item.id, qty);
    return { item, qty, total: hubQty(db, item.id) };
  });
}

export { isCoins };

// ---- reverting a contribution to the hub (a player's mistake) ---------------------------------

// The latest contributions (optionally one player's), each saying whether the hub still has enough to give it back.
export function recentContributions(db, { discordId = null, limit = 10 } = {}) {
  return db.prepare(`
    SELECT c.id, c.qty, c.at, c.item_id, i.name AS item_name, p.name AS player_name, p.discord_id,
           COALESCE(h.qty, 0) AS hub_has
    FROM contributions c JOIN items i ON i.id = c.item_id JOIN players p ON p.id = c.player_id
    LEFT JOIN hub_inventory h ON h.item_id = c.item_id
    WHERE (? IS NULL OR p.discord_id = ?)
    ORDER BY c.id DESC LIMIT ?`).all(discordId, discordId, limit)
    .map((c) => ({ ...c, revertible: c.hub_has >= c.qty }));
}

export function getContribution(db, id) {
  const c = db.prepare(`
    SELECT c.id, c.qty, c.at, c.item_id, c.player_id, i.name AS item_name, p.name AS player_name, p.discord_id
    FROM contributions c JOIN items i ON i.id = c.item_id JOIN players p ON p.id = c.player_id
    WHERE c.id = ?`).get(Number(id));
  if (!c) throw new GameError('That contribution was already reverted.');
  return c;
}

// Gives the items back to the player, only if the hub still has them all
// (so nothing already spent on a building can be taken back).
export function revertContribution(db, id) {
  return transaction(db, () => {
    const c = getContribution(db, id);
    const has = hubQty(db, c.item_id);
    if (has < c.qty) {
      const item = { name: c.item_name };
      throw new GameError(`The hub only has ${showQty(item, has)} now, so ${showQty(item, c.qty)} can't be given back. ` +
        'Part of it was probably spent on a project.');
    }
    removeFromHub(db, c.item_id, c.qty);
    db.prepare(`INSERT INTO player_inventory (player_id, item_id, qty) VALUES (?, ?, ?)
      ON CONFLICT (player_id, item_id) DO UPDATE SET qty = qty + excluded.qty`).run(c.player_id, c.item_id, c.qty);
    db.prepare('DELETE FROM contributions WHERE id = ?').run(c.id);
    return c;
  });
}

// The private message a player gets when a DM gives or takes their things.
export function changeNotice(kind, dmId, what, reason = null) {
  const r = reason?.trim();
  return (kind === 'give' ? `🎁 <@${dmId}> gave you ${what}.` : `➖ <@${dmId}> took ${what} from you.`) +
    (r ? `\nReason: ${r}` : '') + '\n-# Check 🎒 Inventory.';
}
