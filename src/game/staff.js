// What DMs and admins can do to players, PCs and the hub fund, and the log of it all.
import { GameError } from './errors.js';
import { listLocations } from './world.js';
import { addItem, findItem, getQty, isCoins, removeItem } from './inventory.js';
import { addToHub, hubQty, removeFromHub } from './hub.js';
import { parseCoins, formatCoins } from './money.js';
import { changeLevel } from './classes.js';
import { BUILD, LEAVE_QUESTS, requirePlayer } from './players.js';
import { transaction } from '../db/index.js';

// ---- the log ----------------------------------------------------------------------

// `undo`: how to reverse it, for the Undo button (see undoEntry). Leave it out for things that can't be undone.
export function logAction(db, actorId, action, { target = null, details = null, undo = null } = {}) {
  return db.prepare('INSERT INTO staff_log (actor_id, action, target_id, details, undo) VALUES (?, ?, ?, ?, ?)')
    .run(actorId, action, target, details, undo ? JSON.stringify(undo) : null).lastInsertRowid;
}

// The log, newest first. Filters: target (a player's Discord id), from/to ('YYYY-MM-DD', inclusive, UTC),
// action. `viewer`: a DM's Discord id limits it to what they did, and to players in their quests.
export function recentLog(db, { page = 0, size = 15, target = null, from = null, to = null, action = null, viewer = null } = {}) {
  const where = [];
  const args = [];
  if (target) { where.push('target_id = ?'); args.push(target); }
  if (from) { where.push('at >= ?'); args.push(`${from} 00:00:00`); }
  if (to) { where.push('at <= ?'); args.push(`${to} 23:59:59`); }
  if (action) { where.push('action = ?'); args.push(action); }
  if (viewer) {
    // A DM sees what they did, and everything about players in their quests or in quests in places they run.
    const mine = listLocations(db).filter((l) => l.effective_dm === viewer).map((l) => l.id);
    where.push(`(actor_id = ? OR target_id IN (SELECT p.discord_id FROM quest_signups s
      JOIN quests q ON q.id = s.quest_id JOIN players p ON p.id = s.player_id
      WHERE q.dm_discord_id = ? OR q.id IN (SELECT quest_id FROM quest_dms WHERE discord_id = ?) OR q.location_id IN (${mine.map(() => '?').join(',') || 'NULL'})))`);
    args.push(viewer, viewer, viewer, ...mine);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS n FROM staff_log ${w}`).get(...args).n;
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(0, page), pages - 1);
  const rows = db.prepare(`SELECT * FROM staff_log ${w} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, size, p * size);
  return { rows, total, pages, page: p };
}

// The kinds of entries in the log, for the filter dropdown.
export function logActions(db) {
  return db.prepare('SELECT action, COUNT(*) AS n FROM staff_log GROUP BY action ORDER BY action').all();
}

export function getLogEntry(db, id) {
  const e = db.prepare('SELECT * FROM staff_log WHERE id = ?').get(Number(id));
  if (!e) throw new GameError('That log entry no longer exists.');
  return e;
}

// Can this person undo this entry? Admins: anything undoable. DMs: what they did themselves.
export function canUndo(e, { actorId, admin }) {
  return Boolean(e.undo) && !e.undone_at && (admin || e.actor_id === actorId);
}

// Reverses a logged change, e.g. takes back what a DM gave. Throws a friendly error if it can't
// (the player already used the items). Marks the entry as undone and logs the undo itself.
export function undoEntry(db, id, { actorId, admin = false }) {
  return transaction(db, () => {
    const e = getLogEntry(db, id);
    if (e.undone_at) throw new GameError('That was already undone.');
    if (!e.undo) throw new GameError("That kind of entry can't be undone.");
    if (!canUndo(e, { actorId, admin })) throw new GameError('DMs can only undo what they did themselves. Ask an admin.');
    const u = JSON.parse(e.undo);
    const item = (itemId) => db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
    const list = (items) => items.map(([itemId, qty]) => showQty(item(itemId), qty)).join(', ');
    let done;
    switch (u.type) {
      case 'give': {
        const pl = requirePlayer(db, u.player, 'That player');
        for (const [itemId, qty] of u.items) {
          const have = getQty(db, pl.id, itemId);
          if (have < qty) {
            throw new GameError(`${pl.name} only has ${showQty(item(itemId), have)} left, so ${showQty(item(itemId), qty)} can't be taken back.`);
          }
          removeItem(db, pl.id, itemId, qty);
        }
        done = `took back ${list(u.items)}`;
        break;
      }
      case 'take': {
        const pl = requirePlayer(db, u.player, 'That player');
        for (const [itemId, qty] of u.items) addItem(db, pl.id, itemId, qty);
        done = `gave back ${list(u.items)}`;
        break;
      }
      case 'hubadd':
        for (const [itemId, qty] of u.items) {
          if (hubQty(db, itemId) < qty) throw new GameError(`The hub fund doesn't have ${showQty(item(itemId), qty)} any more.`);
          removeFromHub(db, itemId, qty);
        }
        done = `took ${list(u.items)} back out of the hub fund`;
        break;
      case 'hubtake':
        for (const [itemId, qty] of u.items) addToHub(db, itemId, qty);
        done = `put ${list(u.items)} back in the hub fund`;
        break;
      case 'ban player': unbanPlayer(db, u.player); done = 'unbanned'; break;
      case 'unban player': banPlayer(db, u.player, u.reason ?? null); done = 'banned again'; break;
      case 'ban PC': done = `unbanned ${unbanCharacter(db, u.pc).name}`; break;
      case 'unban PC': done = `banned ${banCharacter(db, u.pc, u.reason ?? null).name} again`; break;
      case 'level': {
        const c = getCharacter(db, u.pc);
        const back = Math.min(20, Math.max(1, c.level - u.by));
        changeLevel(db, c.id, back);
        done = `${c.name} is level ${back} again`;
        break;
      }
      case 'rename player': renamePlayer(db, u.player, u.old); done = `renamed back to ${u.old}`; break;
      default: throw new GameError("That kind of entry can't be undone.");
    }
    db.prepare('UPDATE staff_log SET undone_at = CURRENT_TIMESTAMP WHERE id = ?').run(e.id);
    logAction(db, actorId, 'undo', { target: e.target_id, details: `#${e.id} ${e.action}: ${done}` });
    return { entry: e, done };
  });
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
  const c = db.prepare(`SELECT c.*, ${BUILD}, p.discord_id, p.name AS player_name FROM characters c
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
    db.prepare(LEAVE_QUESTS).run(c.id);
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
    (r ? `\nReason: ${r}` : '');
}
