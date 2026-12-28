// The shops: players buy and sell for gold. Buying and selling prices are separate, set per item;
// DMs move many at once with price changes (by item type and origin, for buying, selling or both).
// Trading with a shop is free: it doesn't use the daily action. Each item in a shop can have a
// limited stock, which DMs fill up by hand, or be unlimited (NULL).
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
  return db.prepare(`SELECT s.*, (SELECT count(*) FROM shop_items i WHERE i.shop_id = s.id) AS items,
    (SELECT count(*) FROM shop_items i WHERE i.shop_id = s.id AND i.stock = 0) AS sold_out FROM shops s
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
  return db.prepare(`SELECT i.*, s.stock FROM shop_items s JOIN items i ON i.id = s.item_id WHERE s.shop_id = ? ORDER BY i.name`).all(Number(shopId))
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

// Takes items out of a shop's stock. Unlimited ones, and things the shop doesn't list, stay as they are.
function takeStock(db, shopId, item, qty) {
  const s = db.prepare('SELECT stock FROM shop_items WHERE shop_id = ? AND item_id = ?').get(shopId, item.id);
  if (s?.stock == null) return;
  if (s.stock < qty) throw new GameError(s.stock ? `The shop only has ${s.stock} ${item.name} left.` : `${item.name} is sold out.`);
  db.prepare('UPDATE shop_items SET stock = stock - ? WHERE shop_id = ? AND item_id = ?').run(qty, shopId, item.id);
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
      if (side === 'buy') {
        takeStock(db, shop.id, l.item, l.qty);
        addItem(db, player.id, l.item.id, l.qty);
      } else removeItem(db, player.id, l.item.id, l.qty);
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

// "" -> null (unlimited), "12" -> 12, "+5" -> 5 more than there are
export function readStock(text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (['', '-1', 'unlimited', '∞'].includes(t)) return { to: null };
  const m = t.match(/^(\+?)\s*(\d{1,6})$/);
  if (!m) throw new GameError(`"${text}": write how many there are (\`12\`), how many to add (\`+5\`), or nothing for unlimited.`);
  return m[1] ? { more: Number(m[2]) } : { to: Number(m[2]) };
}

// Puts items in a shop (`add`), takes them out (`del`) or changes how many are left (`set`): one item,
// and/or everything of a type (and rarity). `stock`: the text above. Returns how many changed.
export function changeStock(db, shopId, how, { itemId = null, category = null, rarity = null, stock = '' }) {
  return transaction(db, () => {
    const s = getShop(db, shopId);
    if (itemId == null && !category && !rarity) throw new GameError('Write an item, or pick a type or a rarity.');
    const ids = itemId != null ? [Number(itemId)]
      : db.prepare(`SELECT id FROM items WHERE name != 'Coins' AND (? IS NULL OR category = ?) AND (? IS NULL OR rarity = ?)`)
        .all(category, category, rarity, rarity).map((r) => r.id);
    const amount = readStock(stock);
    const run = {
      add: () => { const q = db.prepare('INSERT OR IGNORE INTO shop_items (shop_id, item_id, stock) VALUES (?, ?, ?)'); return (id) => q.run(s.id, id, amount.more ?? amount.to); },
      del: () => { const q = db.prepare('DELETE FROM shop_items WHERE shop_id = ? AND item_id = ?'); return (id) => q.run(s.id, id); },
      set: () => {
        // adding to an unlimited item leaves it unlimited
        const q = db.prepare(`UPDATE shop_items SET stock = ${amount.more != null ? 'stock +' : ''} ? WHERE shop_id = ? AND item_id = ?`);
        return (id) => q.run(amount.more ?? amount.to, s.id, id);
      },
    }[how]();
    return ids.reduce((n, id) => n + run(id).changes, 0);
  });
}

export function shopsOf(db, itemId) {
  return db.prepare('SELECT s.id, s.name FROM shop_items i JOIN shops s ON s.id = i.shop_id WHERE i.item_id = ? ORDER BY s.id').all(Number(itemId));
}

// ---- deals: a one-time price a DM agreed with a player ----------------------------------

export const DEAL_DAYS = 7;

export function getDeal(db, id) {
  const d = db.prepare(`SELECT d.*, p.discord_id, s.name AS shop_name FROM deals d JOIN players p ON p.id = d.player_id
    LEFT JOIN shops s ON s.id = d.shop_id WHERE d.id = ?`).get(Number(id));
  if (!d) throw new GameError('That deal no longer exists.');
  return { ...d, items: db.prepare(`SELECT i.id, i.name, x.qty FROM deal_items x JOIN items i ON i.id = x.item_id
    WHERE x.deal_id = ? ORDER BY i.name`).all(d.id).map((r) => ({ ...r })) };
}

// `items`: [[item id, how many]], `price`: for all of it, as text.
export function addDeal(db, dmId, { chatId = null, shopId = null, playerId, side, items, price }, now = new Date()) {
  return transaction(db, () => {
    if (!items.length) throw new GameError('Pick what the deal is about first.');
    const id = db.prepare('INSERT INTO deals (chat_id, shop_id, player_id, side, total, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(chatId, shopId, playerId, side, parseCoins(price), dmId, new Date(now.getTime() + DEAL_DAYS * 86400000).toISOString()).lastInsertRowid;
    for (const [itemId, qty] of items) db.prepare('INSERT INTO deal_items (deal_id, item_id, qty) VALUES (?, ?, ?)').run(id, itemId, qty);
    return getDeal(db, id);
  });
}

// The deals waiting for this player's answer.
export const dealsOf = (db, discordId, now = new Date()) => db.prepare(`SELECT id FROM deals WHERE player_id = ? AND status = 'open'
  AND expires_at > ? ORDER BY id LIMIT 10`).all(requirePlayer(db, discordId).id, now.toISOString()).map((r) => getDeal(db, r.id));

function openDeal(db, id, now) {
  const d = getDeal(db, id);
  if (d.status !== 'open') throw new GameError(`That deal was already ${d.status}.`);
  if (d.expires_at <= now.toISOString()) throw new GameError('That deal has expired.');
  return d;
}

export function acceptDeal(db, id, discordId, now = new Date()) {
  return transaction(db, () => {
    const d = openDeal(db, id, now);
    if (d.discord_id !== discordId) throw new GameError("That deal isn't for you.");
    const coins = coinsItemId(db);
    if (d.side === 'buy') {
      const gold = getQty(db, d.player_id, coins);
      if (gold < d.total) throw new GameError(`That costs ${formatCoins(d.total)}, and you have ${formatCoins(gold)}.`);
      removeItem(db, d.player_id, coins, d.total);
    }
    const count = d.items.reduce((n, i) => n + i.qty, 0);
    let left = d.total;
    d.items.forEach((i, n) => {
      if (d.side === 'buy') {
        if (d.shop_id) takeStock(db, d.shop_id, i, i.qty);
        addItem(db, d.player_id, i.id, i.qty);
      } else removeItem(db, d.player_id, i.id, i.qty);
      const part = n === d.items.length - 1 ? left : Math.floor((d.total * i.qty) / count); // the list of sales shows a price per item
      left -= part;
      db.prepare('INSERT INTO shop_sales (player_id, side, shop_id, item_id, qty, total) VALUES (?, ?, ?, ?, ?, ?)')
        .run(d.player_id, d.side, d.shop_id, i.id, i.qty, part);
    });
    if (d.side === 'sell') addItem(db, d.player_id, coins, d.total);
    db.prepare("UPDATE deals SET status = 'accepted' WHERE id = ?").run(d.id);
    return getDeal(db, d.id);
  });
}

// The player says no, or a DM takes it back (`staff`).
export function declineDeal(db, id, discordId, { staff = false } = {}, now = new Date()) {
  const d = openDeal(db, id, now);
  if (d.discord_id !== discordId && !staff) throw new GameError("That deal isn't for you.");
  db.prepare("UPDATE deals SET status = 'declined' WHERE id = ?").run(d.id);
  return getDeal(db, d.id);
}
