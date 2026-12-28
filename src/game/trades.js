// Trades between players: an offer ("I give these, I want those") the other player accepts or declines.
// Nothing is set aside while an offer waits: both sides are checked when it's accepted, and everything
// moves at once or not at all. An offer that wants nothing back is a gift and arrives right away.
import { GameError } from './errors.js';
import { addItem, getQty, removeItem } from './inventory.js';
import { formatCoins } from './money.js';
import { requirePlayer } from './players.js';
import { transaction } from '../db/index.js';

export const OFFER_DAYS = 7;
const MAX_OPEN = 10; // offers one player can have waiting

const show = (i) => (i.name === 'Coins' ? formatCoins(i.qty) : `${i.qty} ${i.name}`);
export const listOf = (items) => items.map(show).join(', ') || 'nothing';

export function getTrade(db, id) {
  const t = db.prepare(`SELECT t.*, a.discord_id AS from_discord, a.name AS from_name, b.discord_id AS to_discord, b.name AS to_name
    FROM trades t JOIN players a ON a.id = t.from_id JOIN players b ON b.id = t.to_id WHERE t.id = ?`).get(Number(id));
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
    const id = db.prepare('INSERT INTO trades (from_id, to_id, note, created_at) VALUES (?, ?, ?, ?)')
      .run(me.id, other.id, String(note ?? '').trim().slice(0, 200) || null, now.toISOString()).lastInsertRowid;
    for (const [side, list] of [['give', give], ['want', want]]) {
      for (const [itemId, qty] of list) db.prepare('INSERT INTO trade_items (trade_id, side, item_id, qty) VALUES (?, ?, ?, ?)').run(id, side, itemId, qty);
    }
    const t = getTrade(db, id);
    checkHas(db, me, t.give, true);
    if (!want.length) {
      move(db, me.id, other.id, t.give);
      return end(db, t, 'accepted', now);
    }
    return t;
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
    const { me, other } = tradePartner(db, discordId, t.from_discord);
    checkHas(db, me, t.want, true);
    checkHas(db, other, t.give, false);
    move(db, other.id, me.id, t.give);
    move(db, me.id, other.id, t.want);
    return end(db, t, 'accepted', now);
  });
}

// The other player says no, or whoever made the offer takes it back.
export function closeTrade(db, id, discordId, now = new Date()) {
  return transaction(db, () => {
    const t = openTrade(db, id, now);
    if (t.to_discord === discordId) return end(db, t, 'declined', now);
    if (t.from_discord === discordId) return end(db, t, 'cancelled', now);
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
