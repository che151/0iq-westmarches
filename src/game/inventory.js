import { GameError } from './errors.js';
import { parseCoins } from './money.js';
import { requirePlayer } from './players.js';
import { transaction } from '../db/index.js';

const COIN_NAMES = new Set(['coins', 'coin', 'gold', 'money', 'gp']);

export function coinsItemId(db) {
  return db.prepare("SELECT id FROM items WHERE name = 'Coins'").get().id;
}

export function isCoins(name) {
  return COIN_NAMES.has(name.trim().toLowerCase());
}

// Exact name (any case) or a clear error that suggests close matches.
export function findItem(db, name) {
  const clean = name.trim();
  if (isCoins(clean)) return db.prepare("SELECT * FROM items WHERE name = 'Coins'").get();
  const exact = db.prepare('SELECT * FROM items WHERE lower(name) = lower(?)').get(clean);
  if (exact) return exact;
  const close = db.prepare("SELECT name FROM items WHERE name LIKE ? ORDER BY name LIMIT 5")
    .all(`%${clean}%`).map((r) => r.name);
  throw new GameError(close.length
    ? `There's no item called "${clean}". Did you mean: ${close.join(', ')}?`
    : `There's no item called "${clean}".`);
}

// For autocomplete in Discord: item names containing the typed text.
export function searchItemNames(db, text, limit = 25) {
  return db.prepare("SELECT name FROM items WHERE name LIKE ? ORDER BY name = 'Coins' DESC, name LIMIT ?")
    .all(`%${text.trim()}%`, limit).map((r) => r.name);
}

export function getQty(db, playerId, itemId) {
  return db.prepare('SELECT qty FROM player_inventory WHERE player_id = ? AND item_id = ?')
    .get(playerId, itemId)?.qty ?? 0;
}

export function addItem(db, playerId, itemId, qty) {
  if (!Number.isInteger(qty) || qty <= 0) throw new GameError('The amount must be a whole number above 0.');
  db.prepare(`INSERT INTO player_inventory (player_id, item_id, qty) VALUES (?, ?, ?)
    ON CONFLICT (player_id, item_id) DO UPDATE SET qty = qty + excluded.qty`).run(playerId, itemId, qty);
}

export function removeItem(db, playerId, itemId, qty) {
  if (!Number.isInteger(qty) || qty <= 0) throw new GameError('The amount must be a whole number above 0.');
  const have = getQty(db, playerId, itemId);
  if (have < qty) {
    const name = db.prepare('SELECT name FROM items WHERE id = ?').get(itemId).name;
    throw new GameError(`Not enough ${name}: needs ${qty}, has ${have}.`);
  }
  if (have === qty) {
    db.prepare('DELETE FROM player_inventory WHERE player_id = ? AND item_id = ?').run(playerId, itemId);
  } else {
    db.prepare('UPDATE player_inventory SET qty = qty - ? WHERE player_id = ? AND item_id = ?')
      .run(qty, playerId, itemId);
  }
}

// A player's inventory. `search` matches a type ("gem", "ores") or else part of an item name.
export function getInventory(db, discordId, search = '') {
  const player = requirePlayer(db, discordId);
  const rows = db.prepare(`
    SELECT i.name, i.category, i.rarity, pi.qty FROM player_inventory pi
    JOIN items i ON i.id = pi.item_id
    WHERE pi.player_id = ? AND pi.qty > 0
    ORDER BY i.category, i.name`).all(player.id);
  const coins = rows.find((r) => r.name === 'Coins')?.qty ?? 0;
  let items = rows.filter((r) => r.name !== 'Coins');
  let matchedType = null;
  const s = search.trim().toLowerCase();
  if (s) {
    const types = new Set(db.prepare('SELECT DISTINCT category FROM items').all().map((r) => r.category));
    matchedType = [s, s.replace(/s$/, ''), s.replace(/es$/, '')].find((t) => types.has(t)) ?? null;
    items = matchedType
      ? items.filter((r) => r.category === matchedType)
      : items.filter((r) => r.name.toLowerCase().includes(s));
  }
  return { player, coins, items, matchedType };
}

// DMs hand out or take away items and gold, e.g. loot from a session.
function parseAmount(itemName, amount) {
  if (isCoins(itemName)) return parseCoins(amount);
  const n = Number(String(amount).trim());
  if (!Number.isInteger(n) || n <= 0) throw new GameError('The amount must be a whole number above 0.');
  return n;
}

export function dmGive(db, targetDiscordId, itemName, amount) {
  return transaction(db, () => {
    const player = requirePlayer(db, targetDiscordId, 'That player');
    const item = findItem(db, itemName);
    const qty = parseAmount(itemName, amount);
    addItem(db, player.id, item.id, qty);
    return { player, item, qty, total: getQty(db, player.id, item.id) };
  });
}

export function dmTake(db, targetDiscordId, itemName, amount) {
  return transaction(db, () => {
    const player = requirePlayer(db, targetDiscordId, 'That player');
    const item = findItem(db, itemName);
    const qty = parseAmount(itemName, amount);
    removeItem(db, player.id, item.id, qty);
    return { player, item, qty, total: getQty(db, player.id, item.id) };
  });
}
