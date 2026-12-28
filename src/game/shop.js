// The shops: players buy and sell for gold. Buying and selling prices are separate, set per item;
// DMs move many at once with price changes (by item type and origin, for buying, selling or both).
// Trading with a shop is free: it doesn't use the daily action. Shops never run out of stock.
import { GameError } from './errors.js';
import { addItem, coinsItemId, getQty, removeItem } from './inventory.js';
import { formatCoins, parseCoins } from './money.js';
import { requirePlayer } from './players.js';
import { lockedText, unlockState } from './unlocks.js';
import { getLocation, listLocations, locationLabel } from './world.js';
import { transaction } from '../db/index.js';

// ---- price changes -----------------------------------------------------------------

export function activeChanges(db, now = new Date()) {
  return db.prepare('SELECT * FROM price_changes WHERE ends_at IS NULL OR ends_at > ? ORDER BY id').all(now.toISOString())
    .map((c) => ({ ...c, origin: locationLabel(db, c.origin_id) }));
}

export const SIDE_LABEL = { buy: 'buying', sell: 'selling', both: 'buying and selling' };
const signed = (n) => `${n > 0 ? '+' : ''}${n}%`;

// "herbs from Drakmora: buying +20%"
export function describeChange(c) {
  const what = `${c.category ?? 'everything'}${c.origin ? ` from ${c.origin}` : ''}`;
  return `${what[0].toUpperCase()}${what.slice(1)}: ${SIDE_LABEL[c.side]} ${signed(c.percent)}`;
}

export function addChange(db, actorId, { side, percent, category = null, originId = null, days = null, reason = null }, now = new Date()) {
  const p = Number(String(percent ?? '').trim().replace('%', '').replace('−', '-'));
  if (!Number.isInteger(p) || p === 0 || p < -90 || p > 500) {
    throw new GameError('Write the change as a whole percentage from -90 to 500, like `20` or `-15`.');
  }
  if (!SIDE_LABEL[side]) throw new GameError('Pick buying, selling or both.');
  if (originId != null) getLocation(db, originId);
  const ends = days ? new Date(now.getTime() + Number(days) * 86400000).toISOString() : null;
  const id = db.prepare(`INSERT INTO price_changes (reason, side, percent, category, origin_id, ends_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(String(reason ?? '').trim().slice(0, 150) || null, side, p, category || null,
    originId ?? null, ends, actorId).lastInsertRowid;
  return activeChanges(db, now).find((c) => c.id === Number(id));
}

export function removeChange(db, id) {
  const c = activeChanges(db).find((x) => x.id === Number(id));
  if (!c) throw new GameError('That price change is already over.');
  db.prepare('DELETE FROM price_changes WHERE id = ?').run(c.id);
  return c;
}

// Returns price(item) -> { buy, sell }, with the changes running now added up. A shop never pays more
// for something than it charges for it, so price changes can't turn into free money.
export function pricer(db, now = new Date()) {
  const changes = activeChanges(db, now);
  const parents = new Map(listLocations(db).map((l) => [l.id, l.parent_id]));
  const isFrom = (origin, place) => {
    for (let l = origin; l != null; l = parents.get(l)) if (l === place) return true;
    return false;
  };
  const applied = (item, side) => {
    const base = item[`${side}_price`];
    if (base == null) return null;
    const percent = changes.filter((c) => (c.side === side || c.side === 'both') && (!c.category || c.category === item.category)
      && (c.origin_id == null || isFrom(item.origin_id, c.origin_id))).reduce((n, c) => n + c.percent, 0);
    return Math.max(1, Math.round((base * Math.max(10, 100 + percent)) / 100));
  };
  return (item) => {
    const buy = applied(item, 'buy');
    const sell = applied(item, 'sell');
    return { buy, sell: sell != null && buy != null ? Math.min(sell, buy) : sell };
  };
}

// "3 gp" -> 300, "" -> null (not traded)
const readPrice = (text) => (String(text ?? '').trim() ? parseCoins(text) : null);

export function setPrices(db, itemId, { buy, sell }) {
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(itemId));
  if (!item) throw new GameError('That item no longer exists.');
  if (item.name === 'Coins') throw new GameError("Gold doesn't have a price.");
  const [b, s] = [readPrice(buy), readPrice(sell)];
  if (b != null && s != null && s > b) {
    throw new GameError(`Players would get ${formatCoins(s)} for something that costs ${formatCoins(b)}: free money. Make the selling price lower.`);
  }
  db.prepare('UPDATE items SET buy_price = ?, sell_price = ? WHERE id = ?').run(b, s, item.id);
  return db.prepare('SELECT * FROM items WHERE id = ?').get(item.id);
}

// ---- the shops ---------------------------------------------------------------------

const withState = (db, s) => {
  const u = unlockState(db, s.unlocked_by);
  return { ...s, state: u.state, project: u.project };
};

// Players don't see hidden shops; `all` includes them.
export function listShops(db, { all = false } = {}) {
  return db.prepare(`SELECT s.*, (SELECT count(*) FROM shop_items i WHERE i.shop_id = s.id) AS items FROM shops s
    ORDER BY s.unlocked_by IS NOT NULL, s.id`).all().map((s) => withState(db, s)).filter((s) => all || s.state !== 'hidden');
}

export function getShop(db, id) {
  const s = listShops(db, { all: true }).find((x) => x.id === Number(id));
  if (!s) throw new GameError('That shop no longer exists.');
  return s;
}

export function openShop(db, id) {
  const s = getShop(db, id);
  if (s.state === 'hidden') throw new GameError("That shop isn't open.");
  if (s.state === 'locked') throw new GameError(`**${s.name}**: ${lockedText(s.project)}.`);
  return s;
}

// What a shop sells right now, with today's price. Items still waiting for their hub project are left out,
// and so are items without a buying price; `all` includes those.
export function shopStock(db, shopId, { all = false, now = new Date() } = {}) {
  const price = pricer(db, now);
  return db.prepare(`SELECT i.* FROM shop_items s JOIN items i ON i.id = s.item_id WHERE s.shop_id = ? ORDER BY i.name`).all(Number(shopId))
    .map((i) => ({ ...i, price: price(i).buy }))
    .filter((i) => all || (i.price != null && unlockState(db, i.unlocked_by).state === 'open'));
}

// What the shops would pay for what this player has.
export function sellable(db, discordId, now = new Date()) {
  const player = requirePlayer(db, discordId);
  const price = pricer(db, now);
  return db.prepare(`SELECT i.*, pi.qty AS have FROM player_inventory pi JOIN items i ON i.id = pi.item_id
    WHERE pi.player_id = ? AND pi.qty > 0 AND i.name != 'Coins' ORDER BY i.name`).all(player.id)
    .map((i) => ({ ...i, price: price(i).sell })).filter((i) => i.price != null);
}

// Buys or sells a whole list, all or nothing. `list`: [[item id, how many]].
// `expected`: the total the player saw, so nobody pays a price that changed in between.
function trade(db, discordId, side, shop, rows, list, expected) {
  return transaction(db, () => {
    const player = requirePlayer(db, discordId);
    if (!list.length) throw new GameError('The list is empty.');
    const lines = list.map(([itemId, qty]) => {
      const item = rows.find((r) => r.id === Number(itemId));
      if (!item) throw new GameError(side === 'buy' ? "One of those items isn't for sale here any more." : "The shops don't buy one of those items.");
      if (!Number.isInteger(qty) || qty <= 0) throw new GameError('The amount must be a whole number above 0.');
      return { item, qty, total: item.price * qty };
    });
    const total = lines.reduce((n, l) => n + l.total, 0);
    if (expected != null && total !== expected) {
      throw new GameError(`The prices just changed: that's ${formatCoins(total)} now. Open the shop again to see them.`);
    }
    const coins = coinsItemId(db);
    if (side === 'buy') {
      const gold = getQty(db, player.id, coins);
      if (gold < total) throw new GameError(`That costs ${formatCoins(total)}, and you have ${formatCoins(gold)}.`);
      removeItem(db, player.id, coins, total);
    }
    for (const l of lines) {
      if (side === 'buy') addItem(db, player.id, l.item.id, l.qty);
      else removeItem(db, player.id, l.item.id, l.qty);
      db.prepare('INSERT INTO shop_sales (player_id, side, shop_id, item_id, qty, total) VALUES (?, ?, ?, ?, ?, ?)')
        .run(player.id, side, shop?.id ?? null, l.item.id, l.qty, l.total);
    }
    if (side === 'sell') addItem(db, player.id, coins, total);
    return { player, lines, total, gold: getQty(db, player.id, coins) };
  });
}

export const buy = (db, discordId, shopId, list, expected = null) => {
  const shop = openShop(db, shopId);
  return trade(db, discordId, 'buy', shop, shopStock(db, shop.id), list, expected);
};
export const sell = (db, discordId, list, expected = null) =>
  trade(db, discordId, 'sell', null, sellable(db, discordId), list, expected);

export function recentSales(db, limit = 15) {
  return db.prepare(`SELECT s.*, p.discord_id, i.name AS item_name, h.name AS shop_name FROM shop_sales s
    JOIN players p ON p.id = s.player_id JOIN items i ON i.id = s.item_id LEFT JOIN shops h ON h.id = s.shop_id
    ORDER BY s.id DESC LIMIT ?`).all(limit).map((r) => ({ ...r }));
}

// ---- editing shops (DMs and admins) ---------------------------------------------------

function cleanShop(db, { name, description }, exceptId = null) {
  const n = String(name ?? '').trim().slice(0, 60);
  if (!n) throw new GameError('The shop needs a name.');
  if (db.prepare('SELECT 1 FROM shops WHERE lower(name) = lower(?) AND id IS NOT ?').get(n, exceptId)) throw new GameError(`There's already a shop called "${n}".`);
  return [n, String(description ?? '').trim().slice(0, 300) || null];
}

export function addShop(db, fields) {
  if (listShops(db, { all: true }).length >= 20) throw new GameError('There can be at most 20 shops.');
  return getShop(db, db.prepare('INSERT INTO shops (name, description) VALUES (?, ?)').run(...cleanShop(db, fields)).lastInsertRowid);
}

export function updateShop(db, id, fields) {
  const s = getShop(db, id);
  db.prepare('UPDATE shops SET name = ?, description = ? WHERE id = ?').run(...cleanShop(db, fields, s.id), s.id);
  return getShop(db, id);
}

export function deleteShop(db, id) {
  const s = getShop(db, id);
  db.prepare('DELETE FROM shops WHERE id = ?').run(s.id);
  return s;
}

// Puts items in a shop, or takes them out: one by name, and/or everything of a type (and rarity).
// Returns how many changed.
export function changeStock(db, shopId, add, { itemId = null, category = null, rarity = null }) {
  return transaction(db, () => {
    const s = getShop(db, shopId);
    if (itemId == null && !category && !rarity) throw new GameError('Write an item, or pick a type or a rarity.');
    const ids = itemId != null ? [Number(itemId)]
      : db.prepare(`SELECT id FROM items WHERE name != 'Coins' AND (? IS NULL OR category = ?) AND (? IS NULL OR rarity = ?)`)
        .all(category, category, rarity, rarity).map((r) => r.id);
    const run = db.prepare(add ? 'INSERT OR IGNORE INTO shop_items (shop_id, item_id) VALUES (?, ?)'
      : 'DELETE FROM shop_items WHERE shop_id = ? AND item_id = ?');
    return ids.reduce((n, id) => n + run.run(s.id, id).changes, 0);
  });
}

export function shopsOf(db, itemId) {
  return db.prepare('SELECT s.id, s.name FROM shop_items i JOIN shops s ON s.id = i.shop_id WHERE i.item_id = ? ORDER BY s.id').all(Number(itemId));
}
