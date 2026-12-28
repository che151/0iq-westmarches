// Trades between players: an offer ("I give these, I want those") the other player accepts or declines.
// Nothing is set aside while an offer waits: both sides are checked when it's accepted, and everything
// moves at once or not at all. An offer that wants nothing back is a gift and arrives right away.
// DMs trade too (dm_id instead of from_id): they have no inventory, so only the player's side is checked. If the
// trade is with a shop, its limited stock goes down and up with it.
import { GameError } from './errors.js';
import { addItem, getQty, removeItem } from './inventory.js';
import { formatCoins } from './money.js';
import { requirePlayer } from './players.js';
import { addStock, getShop, takeStock } from './shop.js';
import { transaction } from '../db/index.js';

export const OFFER_DAYS = 7;
const MAX_OPEN = 10; // offers one player can have waiting

const show = (i) => (i.name === 'Coins' ? formatCoins(i.qty) : `${i.qty} ${i.name}`);
export const listOf = (items) => items.map(show).join(', ') || 'nothing';

export function getTrade(db, id) {
  const t = db.prepare(`SELECT t.*, coalesce(a.discord_id, t.dm_id) AS from_discord,
    coalesce(s.name, a.name, 'a DM') AS from_name, s.name AS shop_name, b.discord_id AS to_discord, b.name AS to_name
    FROM trades t LEFT JOIN players a ON a.id = t.from_id JOIN players b ON b.id = t.to_id LEFT JOIN shops s ON s.id = t.shop_id WHERE t.id = ?`).get(Number(id));
  if (!t) throw new GameError('That trade no longer exists.');
  const items = (side) => db.prepare(`SELECT i.id, i.name, x.qty FROM trade_items x JOIN items i ON i.id = x.item_id
    WHERE x.trade_id = ? AND x.side = ? ORDER BY i.name = 'Coins' DESC, i.name`).all(t.id, side).map((r) => ({ ...r }));
  return { ...t, give: items('give'), want: items('want') };
}

// Who this player can trade with: not themselves, banned players or people who left.
export function tradePartner(db, discordId, otherId) {
  const me = requirePlayer(db, discordId);
  const other = requirePlayer(db, otherId, 'That player');
  if (me.id === other.id) throw new GameError("You can't trade with yourself.");
  if (other.banned_at || other.left_at) throw new GameError(`${other.name} can't trade right now.`);
  return { me, other };
}

function checkHas(db, player, items, you) {
  const missing = items.filter((i) => getQty(db, player.id, i.id) < i.qty);
  if (missing.length) throw new GameError(`${you ? "You don't" : `${player.name} doesn't`} have ${listOf(missing)}.`);
}

function move(db, fromId, toId, items) {
  for (const i of items) {
    removeItem(db, fromId, i.id, i.qty);
    addItem(db, toId, i.id, i.qty);
  }
}

// `give` and `want`: [[item id, how many]]. Returns the trade; a gift is already accepted.
export function offerTrade(db, discordId, otherId, { give = [], want = [], note = null }, now = new Date()) {
  return transaction(db, () => {
    const { me, other } = tradePartner(db, discordId, otherId);
    if (!give.length && !want.length) throw new GameError('Put something in the trade first.');
    if (!give.length) throw new GameError('Offer something in return.');
    const open = db.prepare("SELECT count(*) AS n FROM trades WHERE from_id = ? AND status = 'open'").get(me.id).n;
    if (open >= MAX_OPEN) throw new GameError(`You already have ${open} offers waiting. Cancel one first.`);
    const t = insert(db, { fromId: me.id, toId: other.id, note, give, want }, now);
    checkHas(db, me, t.give, true);
    if (!want.length) {
      move(db, me.id, other.id, t.give);
      return end(db, t, 'accepted', now);
    }
    return t;
  });
}

function insert(db, { fromId = null, dmId = null, toId, shopId = null, chatId = null, note, give, want }, now) {
  const id = db.prepare('INSERT INTO trades (from_id, dm_id, to_id, shop_id, chat_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(fromId, dmId, toId, shopId, chatId, String(note ?? '').trim().slice(0, 200) || null, now.toISOString()).lastInsertRowid;
  for (const [side, list] of [['give', give], ['want', want]]) {
    for (const [itemId, qty] of list) db.prepare('INSERT INTO trade_items (trade_id, side, item_id, qty) VALUES (?, ?, ?, ?)').run(id, side, itemId, qty);
  }
  return getTrade(db, id);
}

const goods = (items) => items.filter((i) => i.name !== 'Coins');

// The player a DM can trade with.
export function dmPartner(db, dmDiscord, otherId) {
  const other = requirePlayer(db, otherId, 'That player');
  if (otherId === dmDiscord) throw new GameError("You can't trade with yourself. Ask another DM.");
  if (other.banned_at || other.left_at) throw new GameError(`${other.name} can't trade right now.`);
  return other;
}

// A DM offers a player anything from the catalog, and can ask for anything. `shopId`: the trade is with that shop.
export function offerDmTrade(db, dmDiscord, otherId, { give = [], want = [], shopId = null, chatId = null, note = null }, now = new Date()) {
  return transaction(db, () => {
    const other = dmPartner(db, dmDiscord, otherId);
    if (!give.length && !want.length) throw new GameError('Put something in the trade first.');
    const shop = shopId ? getShop(db, shopId) : null;
    const t = insert(db, { dmId: dmDiscord, toId: other.id, shopId: shop?.id, chatId, note, give, want }, now);
    if (shop) checkStock(db, shop, t.give);
    return want.length ? t : settleDm(db, t, now);
  });
}

// How many of each the shop has, for the ones it counts: Map(item id -> stock).
export const stockOf = (db, shopId, itemIds) => new Map(itemIds.map((id) => [id, db.prepare('SELECT stock FROM shop_items WHERE shop_id = ? AND item_id = ?')
  .get(Number(shopId), id)?.stock]).filter(([, n]) => n != null));

function checkStock(db, shop, items) {
  const stock = stockOf(db, shop.id, goods(items).map((i) => i.id));
  const short = goods(items).filter((i) => stock.has(i.id) && stock.get(i.id) < i.qty);
  if (short.length) throw new GameError(`**${shop.name}** only has ${short.map((i) => `${stock.get(i.id)} ${i.name}`).join(', ')}. Change the stock in 🏪 Shops, or make the trade without a shop.`);
}

// Moves everything of a DM's trade. The player's side has to be there; the DM's comes from nowhere.
function settleDm(db, t, now) {
  for (const i of t.want) removeItem(db, t.to_id, i.id, i.qty);
  if (t.shop_id) {
    for (const i of goods(t.give)) takeStock(db, t.shop_id, i, i.qty);
    for (const i of goods(t.want)) addStock(db, t.shop_id, i, i.qty);
    logSale(db, t);
  }
  for (const i of t.give) addItem(db, t.to_id, i.id, i.qty);
  return end(db, t, 'accepted', now);
}

// Goods for gold at a shop also go on its list of sales, with the price split over the items. A swap doesn't fit there.
function logSale(db, t) {
  const [side, list, paid] = goods(t.want).length ? ['sell', t.want, t.give] : ['buy', t.give, t.want];
  if (!list.length || goods(paid).length || list.length !== goods(list).length) return;
  let left = paid[0]?.qty ?? 0;
  const [total, count] = [left, list.reduce((n, i) => n + i.qty, 0)];
  list.forEach((i, n) => {
    const part = n === list.length - 1 ? left : Math.floor((total * i.qty) / count);
    left -= part;
    db.prepare('INSERT INTO shop_sales (player_id, side, shop_id, item_id, qty, total) VALUES (?, ?, ?, ?, ?, ?)').run(t.to_id, side, t.shop_id, i.id, i.qty, part);
  });
}

function end(db, t, status, now) {
  db.prepare('UPDATE trades SET status = ?, ended_at = ? WHERE id = ?').run(status, now.toISOString(), t.id);
  return getTrade(db, t.id);
}

const STATE = { accepted: 'was already accepted', declined: 'was declined', cancelled: 'was cancelled', expired: 'has expired' };

function openTrade(db, id, now) {
  const t = getTrade(db, id);
  if (t.status !== 'open') throw new GameError(`That trade ${STATE[t.status]}.`);
  if (Date.parse(t.created_at) + OFFER_DAYS * 86400000 <= now.getTime()) throw new GameError('That trade has expired.');
  return t;
}

export function acceptTrade(db, id, discordId, now = new Date()) {
  return transaction(db, () => {
    const t = openTrade(db, id, now);
    if (t.to_discord !== discordId) throw new GameError("That offer isn't for you.");
    if (t.dm_id) {
      checkHas(db, requirePlayer(db, discordId), t.want, true);
      return settleDm(db, t, now);
    }
    const { me, other } = tradePartner(db, discordId, t.from_discord);
    checkHas(db, me, t.want, true);
    checkHas(db, other, t.give, false);
    move(db, other.id, me.id, t.give);
    move(db, me.id, other.id, t.want);
    return end(db, t, 'accepted', now);
  });
}

// The other player says no, or whoever made the offer takes it back.
export function closeTrade(db, id, discordId, now = new Date(), { staff = false } = {}) {
  return transaction(db, () => {
    const t = openTrade(db, id, now);
    if (t.to_discord === discordId) return end(db, t, 'declined', now);
    if (t.from_discord === discordId || (staff && t.dm_id)) return end(db, t, 'cancelled', now); // any DM can take back a DM's offer
    throw new GameError("That trade isn't yours.");
  });
}

export function expireTrades(db, now = new Date()) {
  const before = new Date(now.getTime() - OFFER_DAYS * 86400000).toISOString();
  return db.prepare("UPDATE trades SET status = 'expired', ended_at = ? WHERE status = 'open' AND created_at <= ?").run(now.toISOString(), before).changes;
}

// Open offers to and from a player, and their last finished ones.
export function tradesOf(db, discordId, now = new Date()) {
  expireTrades(db, now);
  const me = requirePlayer(db, discordId);
  const ids = (sql, ...args) => db.prepare(`SELECT id FROM trades WHERE ${sql}`).all(...args).map((r) => getTrade(db, r.id));
  return {
    incoming: ids("status = 'open' AND to_id = ? ORDER BY id LIMIT 12", me.id),
    outgoing: ids("status = 'open' AND from_id = ? ORDER BY id LIMIT 12", me.id),
    past: ids("status != 'open' AND (from_id = ? OR to_id = ?) ORDER BY ended_at DESC, id DESC LIMIT 8", me.id, me.id),
  };
}

// The offers DMs made that nobody answered yet.
export function openDmTrades(db, now = new Date()) {
  expireTrades(db, now);
  return db.prepare("SELECT id FROM trades WHERE status = 'open' AND dm_id IS NOT NULL ORDER BY id DESC LIMIT 25").all().map((r) => getTrade(db, r.id));
}
