import { GameError } from './errors.js';
import { findItem, getQty, isCoins, removeItem } from './inventory.js';
import { parseCoins } from './money.js';
import { requirePlayer } from './players.js';
import { transaction } from '../db/index.js';

export function hubQty(db, itemId) {
  return db.prepare('SELECT qty FROM hub_inventory WHERE item_id = ?').get(itemId)?.qty ?? 0;
}

export function addToHub(db, itemId, qty) {
  db.prepare(`INSERT INTO hub_inventory (item_id, qty) VALUES (?, ?)
    ON CONFLICT (item_id) DO UPDATE SET qty = qty + excluded.qty`).run(itemId, qty);
}

export function removeFromHub(db, itemId, qty) {
  const have = hubQty(db, itemId);
  if (have < qty) throw new GameError('The hub fund does not have enough for that.');
  db.prepare('UPDATE hub_inventory SET qty = qty - ? WHERE item_id = ?').run(qty, itemId);
  db.prepare('DELETE FROM hub_inventory WHERE item_id = ? AND qty = 0').run(itemId);
}

// A player gives items or gold to the common fund. Doesn't use the daily action.
// `amount` is a number of items, or money like "3 gp 5 sp" for gold. "all" gives everything they have.
export function contribute(db, discordId, itemName, amount) {
  return transaction(db, () => {
    const player = requirePlayer(db, discordId);
    const item = findItem(db, itemName);
    const have = getQty(db, player.id, item.id);
    let qty;
    if (String(amount).trim().toLowerCase() === 'all') {
      qty = have;
      if (!qty) throw new GameError(`You don't have any ${item.name === 'Coins' ? 'gold' : item.name}.`);
    } else if (isCoins(itemName) || item.name === 'Coins') {
      qty = parseCoins(amount);
    } else {
      qty = Number(String(amount).trim());
      if (!Number.isInteger(qty) || qty <= 0) throw new GameError('The amount must be a whole number above 0, or "all".');
    }
    removeItem(db, player.id, item.id, qty);
    addToHub(db, item.id, qty);
    db.prepare('INSERT INTO contributions (player_id, item_id, qty) VALUES (?, ?, ?)').run(player.id, item.id, qty);
    return { player, item, qty, hubTotal: hubQty(db, item.id) };
  });
}

// What's in the fund. `search` works like /inventory: a type or part of a name.
export function getHub(db, search = '') {
  const rows = db.prepare(`
    SELECT i.name, i.category, h.qty FROM hub_inventory h JOIN items i ON i.id = h.item_id
    WHERE h.qty > 0 ORDER BY i.category, i.name`).all();
  const coins = rows.find((r) => r.name === 'Coins')?.qty ?? 0;
  let items = rows.filter((r) => r.name !== 'Coins');
  const s = search.trim().toLowerCase();
  let matchedType = null;
  if (s) {
    const types = new Set(db.prepare('SELECT DISTINCT category FROM items').all().map((r) => r.category));
    matchedType = [s, s.replace(/s$/, ''), s.replace(/es$/, '')].find((t) => types.has(t)) ?? null;
    items = matchedType ? items.filter((r) => r.category === matchedType)
      : items.filter((r) => r.name.toLowerCase().includes(s));
  }
  return { coins, items, matchedType };
}

// Who has given the most: gold in cp, and number of items.
export function topContributors(db, limit = 5) {
  return db.prepare(`
    SELECT p.name, p.discord_id,
           SUM(CASE WHEN i.name = 'Coins' THEN c.qty ELSE 0 END) AS coins,
           SUM(CASE WHEN i.name = 'Coins' THEN 0 ELSE c.qty END) AS items
    FROM contributions c JOIN players p ON p.id = c.player_id JOIN items i ON i.id = c.item_id
    GROUP BY p.id ORDER BY items + coins / 100 DESC, p.name LIMIT ?`).all(limit);
}
