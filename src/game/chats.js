// Conversations in character between players and a DM, each in its own private channel (src/chatRooms.js).
// They start in two ways, and then work the same:
//   haggle, help   a player asks at a shop; the request waits until a DM takes it (or goes straight to the
//                  DM who takes everything from that shop or that player)
//   letter         a DM writes to one or more players in character (a letter, telepathy…)
import { GameError } from './errors.js';
import { getPlayer, requirePlayer } from './players.js';
import { getShop, openShop } from './shop.js';
import { transaction } from '../db/index.js';

export const IDLE_HOURS = 48; // no messages for this long: the DM is asked to close it
export const GRACE_HOURS = 24; // and this much later it's deleted
const HOUR = 3600000;
const MAX_WAITING = 5; // shop requests one player can have open
const MAX_LETTER = 1500;

export const KIND = { haggle: '🗣️ Haggle', help: '🙋 Help', letter: '✉️ Letter' };
export const MESSAGE_TYPES = [
  ['letter', '✉️', 'A letter'], ['moldy', '📜', 'A moldy letter'], ['note', '📝', 'A note under the door'],
  ['telepathy', '🧠', 'A voice in your head'], ['spell', '✨', 'A Sending spell'], ['dream', '🌙', 'A dream'],
  ['messenger', '🏃', 'A messenger'], ['bird', '🕊️', 'A bird with a message'], ['visitor', '🚪', 'Someone at the door'],
].map(([key, icon, label]) => ({ key, icon, label }));

export function getChat(db, id) {
  const c = db.prepare(`SELECT c.*, p.discord_id AS player_discord, p.name AS player_name, s.name AS shop_name FROM chats c
    JOIN players p ON p.id = c.player_id LEFT JOIN shops s ON s.id = c.shop_id WHERE c.id = ?`).get(Number(id));
  if (!c) throw new GameError('That conversation no longer exists.');
  return { ...c };
}

const list = (db, where, ...args) => db.prepare(`SELECT c.id FROM chats c WHERE ${where} ORDER BY c.id LIMIT 25`).all(...args).map((r) => getChat(db, r.id));

// Requests nobody took yet, then the ones going on.
export const openChats = (db) => list(db, "c.status != 'closed'").sort((a, b) => (a.dm_id ? 1 : 0) - (b.dm_id ? 1 : 0));

export const chatPlayers = (db, id) => db.prepare(`SELECT m.status, p.id, p.discord_id, p.name, p.banned_at, p.left_at
  FROM chat_members m JOIN players p ON p.id = m.player_id WHERE m.chat_id = ? ORDER BY p.name`).all(Number(id)).map((r) => ({ ...r }));

// Discord ids of the players who should see the channel now. Once they're done, nobody, until a DM brings them back.
export function insideIds(db, c) {
  if (c.status !== 'open') return [];
  return chatPlayers(db, c.id).filter((p) => p.status === 'in' && !p.banned_at && !p.left_at).map((p) => p.discord_id);
}

// A player's conversations, and the ones they're invited to.
export function chatsOf(db, discordId) {
  const me = requirePlayer(db, discordId);
  const mine = (status) => list(db, "c.status = 'open' AND EXISTS (SELECT 1 FROM chat_members m WHERE m.chat_id = c.id AND m.player_id = ? AND m.status = ?)", me.id, status);
  return { inside: mine('in'), invited: mine('invited') };
}

const setMember = (db, id, playerId, status) => db.prepare(`INSERT INTO chat_members (chat_id, player_id, status) VALUES (?, ?, ?)
  ON CONFLICT (chat_id, player_id) DO UPDATE SET status = excluded.status`).run(Number(id), playerId, status);
const memberStatus = (db, id, playerId) => db.prepare('SELECT status FROM chat_members WHERE chat_id = ? AND player_id = ?').get(Number(id), playerId)?.status;

export function requireLive(db, id) {
  const c = getChat(db, id);
  if (c.status === 'closed') throw new GameError('That conversation is over.');
  return c;
}
function requireOpen(db, id) {
  const c = requireLive(db, id);
  if (c.status === 'resolved') throw new GameError('The players are done with that conversation. A DM can bring them back.');
  return c;
}

function target(db, discordId) {
  const p = requirePlayer(db, discordId, 'That player');
  if (p.banned_at || p.left_at) throw new GameError(`${p.name} can't join right now.`);
  return p;
}

const clean = (text, max) => {
  const t = String(text ?? '').trim().slice(0, max);
  if (!t) throw new GameError('Write something first.');
  return t;
};

function insert(db, c, now) {
  const at = now.toISOString();
  return Number(db.prepare(`INSERT INTO chats (kind, shop_id, player_id, title, opening, dm_id, created_by, created_at, active_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.kind, c.shopId ?? null, c.playerId, c.title, c.opening, c.dmId ?? null, c.createdBy, at, at).lastInsertRowid);
}

// ---- starting one --------------------------------------------------------------------

// A player asks to haggle, or for help, at a shop.
export function askShop(db, discordId, shopId, kind, text, now = new Date()) {
  return transaction(db, () => {
    const me = requirePlayer(db, discordId);
    const shop = openShop(db, shopId);
    const waiting = list(db, "c.status != 'closed' AND c.kind != 'letter' AND c.player_id = ?", me.id);
    if (waiting.some((c) => c.shop_id === shop.id)) throw new GameError(`You already have a conversation with **${shop.name}**. See it in 💬 Conversations.`);
    if (waiting.length >= MAX_WAITING) throw new GameError(`You already have ${waiting.length} conversations with shops. Finish one first.`);
    // the DM who takes this player's requests goes before the one who takes the shop's
    const dm = db.prepare('SELECT dm_id FROM chat_defaults WHERE player_id = ? OR shop_id = ? ORDER BY player_id IS NULL LIMIT 1').get(me.id, shop.id);
    const id = insert(db, { kind, shopId: shop.id, playerId: me.id, dmId: dm?.dm_id, createdBy: discordId,
      title: `${kind === 'haggle' ? 'Haggling' : 'Asking for help'} at ${shop.name}`.slice(0, 100), opening: clean(text, 1000) }, now);
    setMember(db, id, me.id, 'in');
    return getChat(db, id);
  });
}

// A DM writes to players in character. `dmId` runs the conversation.
export function writeLetter(db, { createdBy, dmId, players, title, text }, now = new Date()) {
  return transaction(db, () => {
    if (!players.length) throw new GameError('Pick who gets it first.');
    const to = players.map((id) => target(db, id));
    const id = insert(db, { kind: 'letter', playerId: to[0].id, dmId, createdBy, title: clean(title, 80), opening: clean(text, MAX_LETTER) }, now);
    for (const p of to) setMember(db, id, p.id, 'in');
    return getChat(db, id);
  });
}

// ---- who runs it ---------------------------------------------------------------------

// `from`: who had it when the DM pressed the button, so two DMs can't take the same one without noticing.
export function takeChat(db, id, dmId, { from = null } = {}) {
  const c = requireLive(db, id);
  if (c.dm_id === dmId) throw new GameError('You already have that one.');
  if ((c.dm_id ?? null) !== (from || null)) throw new GameError(`<@${c.dm_id}> just took it.`);
  db.prepare('UPDATE chats SET dm_id = ? WHERE id = ?').run(dmId, c.id);
  return getChat(db, c.id);
}

export const listDefaults = (db) => db.prepare(`SELECT d.*, s.name AS shop_name, p.name AS player_name, p.discord_id AS player_discord
  FROM chat_defaults d LEFT JOIN shops s ON s.id = d.shop_id LEFT JOIN players p ON p.id = d.player_id ORDER BY d.id`).all().map((r) => ({ ...r }));

// This DM takes every request from a shop or a player: the ones nobody has now, and the coming ones.
export function takeAll(db, dmId, { shopId = null, playerId = null }) {
  return transaction(db, () => {
    const what = shopId ? 'shop_id' : 'player_id';
    const key = shopId ? getShop(db, shopId).id : Number(playerId);
    const now = db.prepare(`SELECT dm_id FROM chat_defaults WHERE ${what} = ?`).get(key);
    if (now && now.dm_id !== dmId) throw new GameError(`<@${now.dm_id}> already takes those. They (or an admin) can stop it in 💬 Conversations.`);
    if (!now) db.prepare(`INSERT INTO chat_defaults (dm_id, ${what}) VALUES (?, ?)`).run(dmId, key);
    const waiting = list(db, `c.status = 'open' AND c.dm_id IS NULL AND c.kind != 'letter' AND c.${what} = ?`, key);
    for (const c of waiting) db.prepare('UPDATE chats SET dm_id = ? WHERE id = ?').run(dmId, c.id);
    return waiting.map((c) => getChat(db, c.id));
  });
}

export function stopDefault(db, id, dmId, { admin = false } = {}) {
  const d = listDefaults(db).find((x) => x.id === Number(id));
  if (!d) throw new GameError('That was already stopped.');
  if (d.dm_id !== dmId && !admin) throw new GameError(`Only <@${d.dm_id}> or an admin can stop that.`);
  db.prepare('DELETE FROM chat_defaults WHERE id = ?').run(d.id);
  return d;
}

// ---- more players --------------------------------------------------------------------

// A player inside asks for someone (a DM has to approve), or a DM invites them. Either way the invited player
// then says yes or no, except when a DM brings back someone who was already in it.
// Returns the new status: 'asked', 'invited' or 'in'.
export function invite(db, id, byDiscord, targetDiscord, { staff = false } = {}) {
  return transaction(db, () => {
    const c = requireOpen(db, id);
    if (!staff && !insideIds(db, c).includes(byDiscord)) throw new GameError("You're not in that conversation.");
    const p = target(db, targetDiscord);
    const was = memberStatus(db, c.id, p.id);
    if (was === 'in') throw new GameError(`${p.name} is already here.`);
    if (was === 'invited') throw new GameError(`${p.name} is already invited and hasn't answered yet.`);
    if (was === 'asked' && !staff) throw new GameError(`${p.name} is waiting for a DM to approve.`);
    const status = !staff ? 'asked' : was === 'out' ? 'in' : 'invited';
    setMember(db, c.id, p.id, status);
    return status;
  });
}

// A DM says yes or no to a player someone asked for.
export function approveInvite(db, id, targetDiscord, yes) {
  const c = requireOpen(db, id);
  const p = target(db, targetDiscord);
  if (memberStatus(db, c.id, p.id) !== 'asked') throw new GameError('Someone already answered that.');
  if (yes) setMember(db, c.id, p.id, 'invited');
  else db.prepare('DELETE FROM chat_members WHERE chat_id = ? AND player_id = ?').run(c.id, p.id);
  return p;
}

// The invited player says yes or no.
export function answerInvite(db, id, discordId, yes) {
  const c = requireOpen(db, id);
  const me = requirePlayer(db, discordId);
  if (memberStatus(db, c.id, me.id) !== 'invited') throw new GameError("That invitation isn't open any more.");
  if (yes) setMember(db, c.id, me.id, 'in');
  else db.prepare('DELETE FROM chat_members WHERE chat_id = ? AND player_id = ?').run(c.id, me.id);
  return c;
}

export function removePlayer(db, id, targetDiscord) {
  const c = requireLive(db, id);
  const p = getPlayer(db, targetDiscord);
  const was = p && memberStatus(db, c.id, p.id);
  if (!was || was === 'out') throw new GameError("They're not in that conversation.");
  if (was === 'in') setMember(db, c.id, p.id, 'out');
  else db.prepare('DELETE FROM chat_members WHERE chat_id = ? AND player_id = ?').run(c.id, p.id);
  return p;
}

// ---- the end -------------------------------------------------------------------------

// A player is done. If they asked for it, or they're the last one, it's over for every player and waits for the DM
// to confirm; otherwise only they leave. One without a channel is just closed.
export function playerDone(db, id, discordId, now = new Date()) {
  return transaction(db, () => {
    const c = requireOpen(db, id);
    const inside = insideIds(db, c);
    if (!inside.includes(discordId)) throw new GameError("You're not in that conversation.");
    if (!c.dm_id || !c.room_id) return closeChat(db, id, 'the player no longer needs it', now);
    if ((c.kind !== 'letter' && c.player_discord === discordId) || inside.length === 1) {
      db.prepare("UPDATE chats SET status = 'resolved' WHERE id = ?").run(c.id);
    } else setMember(db, c.id, requirePlayer(db, discordId).id, 'out');
    return getChat(db, c.id);
  });
}

// Lets the players who were in it back in.
export function reopen(db, id, now = new Date()) {
  const c = requireLive(db, id);
  if (c.status !== 'resolved') throw new GameError('The players are still in it.');
  db.prepare("UPDATE chats SET status = 'open', active_at = ?, warned_at = NULL WHERE id = ?").run(now.toISOString(), c.id);
  return getChat(db, c.id);
}

export function closeChat(db, id, why, now = new Date()) {
  const c = requireLive(db, id);
  db.prepare("UPDATE chats SET status = 'closed', closed_at = ?, closed_why = ? WHERE id = ?").run(now.toISOString(), why ?? null, c.id);
  return getChat(db, c.id);
}

// ---- nobody writes -------------------------------------------------------------------

// Someone wrote (or the DM wants to keep it): the clock starts again.
export function markActive(db, id, at = new Date()) {
  db.prepare('UPDATE chats SET active_at = ?, warned_at = NULL WHERE id = ? AND active_at < ?').run(at.toISOString(), Number(id), at.toISOString());
}

export const markWarned = (db, id, now) => db.prepare('UPDATE chats SET warned_at = ? WHERE id = ?').run(now.toISOString(), Number(id));

// Conversations with a channel that look idle, as far as we know: { warn, remove }.
export function idleChats(db, now = new Date()) {
  const before = (h) => new Date(now.getTime() - h * HOUR).toISOString();
  return {
    warn: list(db, "c.status != 'closed' AND c.room_id IS NOT NULL AND c.warned_at IS NULL AND c.active_at <= ?", before(IDLE_HOURS)),
    remove: list(db, "c.status != 'closed' AND c.room_id IS NOT NULL AND c.warned_at <= ?", before(GRACE_HOURS)),
  };
}
