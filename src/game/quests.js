// The quest board: DMs write a quest (draft), post it, players sign up with one of their PCs,
// and DMs can see who signed up and deny someone.
import { GameError } from './errors.js';
import { addItem } from './inventory.js';
import { logAction, showQty } from './staff.js';
import { locationLabel } from './world.js';
import { levelUp, MAX_LEVEL } from './classes.js';
import { BUILD, listCharacters, requirePlayer } from './players.js';
import { wallClock, localTimeToDate } from './time.js';
import { transaction } from '../db/index.js';

export const QUEST_TYPES = ['Combat', 'Exploration', 'Investigation', 'Social', 'Dungeon', 'Hunt', 'Escort', 'Heist', 'Other'];
export const CONTINENTS = ['Drakmora', 'Vaelthoria', 'Veylmoor', 'The hub', 'Several'];

export function getQuest(db, id) {
  const q = db.prepare('SELECT * FROM quests WHERE id = ?').get(Number(id));
  if (!q) throw new GameError('That quest no longer exists.');
  return q;
}

export function createDraft(db, dmDiscordId) {
  // start in the time zone this DM used last time
  const last = db.prepare(`SELECT timezone FROM quests WHERE dm_discord_id = ? AND timezone IS NOT NULL
    ORDER BY id DESC LIMIT 1`).get(dmDiscordId);
  const id = db.prepare('INSERT INTO quests (dm_discord_id, timezone) VALUES (?, ?)')
    .run(dmDiscordId, last?.timezone ?? null).lastInsertRowid;
  return getQuest(db, id);
}

// "3-5", "3 – 5", "4", "3+" -> [min, max] (max null for "3+"); "" -> [null, null]
export function parseRange(text, what) {
  const t = String(text ?? '').trim();
  if (!t) return [null, null];
  let m = t.match(/^(\d+)\s*(?:-|–|—|to|a)\s*(\d+)$/i);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a > b) throw new GameError(`The ${what} range goes from low to high, like \`3-5\`.`);
    return [a, b];
  }
  if ((m = t.match(/^(\d+)\s*\+$/))) return [Number(m[1]), null];
  if ((m = t.match(/^(\d+)$/))) return [Number(m[1]), Number(m[1])];
  throw new GameError(`Write the ${what} like \`3-5\`, \`4\` or \`3+\`.`);
}

export function formatRange(min, max) {
  if (min == null && max == null) return null;
  if (max == null) return `${min}+`;
  if (min == null || min === max) return String(max);
  return `${min}–${max}`;
}

// "2026-12-20 19:00" or "20/12/2026 19:00" (or without the year) in the game's timezone -> ISO
export function parseSessionTime(text, timezone, now = new Date()) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]+(\d{1,2})[:.h](\d{2}))?$/);
  let parts;
  if (m) parts = { year: +m[1], month: +m[2], day: +m[3], hour: +(m[4] ?? 0), minute: +(m[5] ?? 0) };
  else if ((m = t.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?:\s+(\d{1,2})[:.h](\d{2}))?$/))) {
    parts = { year: m[3] ? +m[3] : now.getUTCFullYear(), month: +m[2], day: +m[1], hour: +(m[4] ?? 0), minute: +(m[5] ?? 0) };
  } else {
    throw new GameError('Write the date like `20/12 19:00` or `2026-12-20 19:00`.');
  }
  if (parts.month < 1 || parts.month > 12 || parts.day < 1 || parts.day > 31 || parts.hour > 23 || parts.minute > 59) {
    throw new GameError(`"${t}" isn't a real date and time.`);
  }
  let date = localTimeToDate(parts, timezone);
  // "20/12" without a year that's already past means next year
  if (!m[3] && !/^\d{4}-/.test(t) && date < now) date = localTimeToDate({ ...parts, year: parts.year + 1 }, timezone);
  return date.toISOString();
}

const EDITABLE = ['title', 'giver', 'description', 'type', 'continent', 'min_players', 'max_players',
  'min_level', 'max_level', 'session_at', 'timezone', 'reward'];

export function updateQuest(db, id, fields) {
  const q = getQuest(db, id);
  if (q.ended) throw new GameError('That quest is over, so it can\'t be changed any more.');
  const set = Object.entries(fields).filter(([k]) => EDITABLE.includes(k));
  if (!set.length) return q;
  for (const [k, v] of set) {
    const clean = typeof v === 'string' ? (v.trim() || null) : v;
    db.prepare(`UPDATE quests SET ${k} = ? WHERE id = ?`).run(clean, q.id);
  }
  // a new date gets its own reminders
  if (getQuest(db, id).session_at !== q.session_at) db.prepare('UPDATE quests SET cap_reminder_sent = 0, day_reminder_sent = 0 WHERE id = ?').run(q.id);
  return getQuest(db, id);
}

// Where the quest happens: a place from the world table (or null for "several places").
// quests.continent keeps the readable label ("Brill, Veylmoor") that the post shows.
export function setQuestLocation(db, id, locationId) {
  const q = getQuest(db, id);
  const label = locationId == null ? 'Several places' : locationLabel(db, locationId);
  if (locationId != null && !label) throw new GameError('That place no longer exists.');
  db.prepare('UPDATE quests SET location_id = ?, continent = ? WHERE id = ?').run(locationId ?? null, label, q.id);
  return getQuest(db, id);
}

// From the "Details" form: text ranges and a date
export function updateQuestDetails(db, id, { players, level, when, reward }, timezone) {
  const [minP, maxP] = parseRange(players, 'players');
  const [minL, maxL] = parseRange(level, 'level');
  if (minL != null && (minL < 1 || (maxL ?? minL) > 20)) throw new GameError('Levels go from 1 to 20.');
  return updateQuest(db, id, {
    min_players: minP, max_players: maxP, min_level: minL, max_level: maxL,
    ...(when !== undefined && { session_at: parseSessionTime(when, timezone) }), reward,
  });
}

// Time zones for the date picker (a Discord dropdown holds at most 25)
export const TIME_ZONES = [
  ['Europe/Madrid', 'Spain, France, Germany, Italy'],
  ['Atlantic/Canary', 'Canary Islands'],
  ['Europe/London', 'UK, Ireland, Portugal'],
  ['Europe/Athens', 'Greece, Finland, Ukraine'],
  ['Europe/Moscow', 'Moscow, Istanbul'],
  ['Asia/Dubai', 'Dubai'],
  ['Asia/Kolkata', 'India'],
  ['Asia/Shanghai', 'China, Singapore, Philippines'],
  ['Asia/Tokyo', 'Japan, Korea'],
  ['Australia/Sydney', 'Sydney, Melbourne'],
  ['Pacific/Auckland', 'New Zealand'],
  ['America/Sao_Paulo', 'Brazil (São Paulo)'],
  ['America/Argentina/Buenos_Aires', 'Argentina, Uruguay'],
  ['America/Santiago', 'Chile'],
  ['America/Caracas', 'Venezuela, Bolivia'],
  ['America/Bogota', 'Colombia, Peru, Ecuador'],
  ['America/Mexico_City', 'Mexico, Central America'],
  ['America/New_York', 'US & Canada Eastern'],
  ['America/Chicago', 'US & Canada Central'],
  ['America/Denver', 'US & Canada Mountain'],
  ['America/Phoenix', 'Arizona'],
  ['America/Los_Angeles', 'US & Canada Pacific'],
  ['Pacific/Honolulu', 'Hawaii'],
  ['UTC', 'UTC'],
];

// The date picker: change one part of the session time (date "YYYY-MM-DD", hour, minute) or the time zone.
// The wall-clock time stays as the DM picked it; it's turned into a real moment in their time zone.
export function setSessionPart(db, id, part, value, defaultTz, now = new Date()) {
  const q = getQuest(db, id);
  const oldTz = q.timezone ?? defaultTz;
  const tz = part === 'timezone' ? value : oldTz;
  if (part === 'timezone' && !TIME_ZONES.some(([z]) => z === value)) throw new GameError('Unknown time zone.');
  if (part === 'timezone' && !q.session_at) return updateQuest(db, id, { timezone: tz });
  const t = q.session_at ? wallClock(q.session_at, oldTz) : { ...wallClock(now.toISOString(), tz), hour: 19, minute: 0 };
  if (part === 'date') {
    const [y, m, d] = String(value).split('-').map(Number);
    Object.assign(t, { year: y, month: m, day: d });
  } else if (part === 'hour') t.hour = Number(value);
  else if (part === 'minute') t.minute = Number(value);
  return updateQuest(db, id, { timezone: tz, session_at: localTimeToDate(t, tz).toISOString() });
}

export function clearSession(db, id) {
  db.prepare('UPDATE quests SET session_at = NULL, cap_reminder_sent = 0, day_reminder_sent = 0 WHERE id = ?').run(getQuest(db, id).id);
  return getQuest(db, id);
}

export function markPosted(db, id, { channelId, messageId }) {
  const q = getQuest(db, id);
  if (!q.title) throw new GameError('Give the quest a title first (✏️ Basics).');
  db.prepare("UPDATE quests SET status = 'open', channel_id = ?, message_id = ? WHERE id = ?").run(channelId, messageId, q.id);
  return getQuest(db, id);
}

export function setOpen(db, id, open) {
  const q = getQuest(db, id);
  if (q.status === 'draft') throw new GameError("That quest hasn't been posted yet.");
  if (q.ended) throw new GameError('That quest is over.');
  db.prepare('UPDATE quests SET status = ? WHERE id = ?').run(open ? 'open' : 'closed', q.id);
  return getQuest(db, id);
}

export function deleteDraft(db, id) {
  const q = getQuest(db, id);
  if (q.status !== 'draft') throw new GameError('Only drafts can be discarded.');
  db.prepare('DELETE FROM quests WHERE id = ?').run(q.id);
}

// ---- Who runs it: its owner (who wrote it), co-DMs, and admins. Other DMs can only look. ------

export const coDms = (db, questId) => db.prepare('SELECT discord_id FROM quest_dms WHERE quest_id = ? ORDER BY rowid').all(Number(questId)).map((r) => r.discord_id);

export const canManage = (db, q, { me, admin }) => admin || q.dm_discord_id === me || coDms(db, q.id).includes(me);

export function requireManage(db, questId, who) {
  const q = getQuest(db, questId);
  if (!canManage(db, q, who)) throw new GameError(`Only <@${q.dm_discord_id}>, the quest's co-DMs and admins can do that.`);
  return q;
}

// Only the owner and admins choose the co-DMs.
export function setCoDm(db, questId, discordId, on, who) {
  const q = getQuest(db, questId);
  if (!who.admin && q.dm_discord_id !== who.me) throw new GameError("Only the quest's owner or an admin can change its co-DMs.");
  if (on && discordId === q.dm_discord_id) throw new GameError('They already run this quest.');
  if (on && coDms(db, q.id).length >= 5) throw new GameError('A quest can have at most 5 co-DMs.');
  db.prepare(on ? 'INSERT OR IGNORE INTO quest_dms (quest_id, discord_id) VALUES (?, ?)'
    : 'DELETE FROM quest_dms WHERE quest_id = ? AND discord_id = ?').run(q.id, discordId);
  return q;
}

// The staff quest list. 'active': every posted quest still on, plus this DM's drafts, soonest session first.
// 'mine': everything they run. 'past': played and cancelled ones.
export function questList(db, me, which = 'active') {
  const mine = '(dm_discord_id = $me OR id IN (SELECT quest_id FROM quest_dms WHERE discord_id = $me))';
  const where = {
    active: `ended IS NULL AND (status != 'draft' OR ${mine}) ORDER BY session_at IS NULL, session_at, id DESC`,
    mine: `${mine} ORDER BY ended IS NOT NULL, id DESC`,
    past: `ended IS NOT NULL AND $me = $me ORDER BY ended_at DESC`,
  }[which];
  return db.prepare(`SELECT * FROM quests WHERE ${where} LIMIT 25`).all({ $me: me }).map((q) => ({ ...q }));
}

// ---- Rewards: planned in advance, given when the quest is played -----------------------------

// `playerId` null: what everyone who came gets. Otherwise one player's extra.
export function getRewards(db, questId, playerId = null) {
  return db.prepare(`SELECT i.id, i.name, r.qty FROM quest_rewards r JOIN items i ON i.id = r.item_id
    WHERE r.quest_id = ? AND r.player_id IS ? ORDER BY i.name = 'Coins' DESC, i.name`).all(Number(questId), playerId).map((r) => ({ ...r }));
}

export function setRewards(db, questId, playerId, list) {
  return transaction(db, () => {
    const q = getQuest(db, questId);
    if (q.ended) throw new GameError('That quest is over: its rewards were already given.');
    if (playerId != null && !signups(db, q.id).some((s) => s.player_id === playerId)) throw new GameError('That player is not signed up.');
    db.prepare('DELETE FROM quest_rewards WHERE quest_id = ? AND player_id IS ?').run(q.id, playerId);
    for (const [itemId, qty] of list) db.prepare('INSERT INTO quest_rewards (quest_id, player_id, item_id, qty) VALUES (?, ?, ?, ?)').run(q.id, playerId, itemId, qty);
    return q;
  });
}

export const rewardText = (list) => list.map((i) => showQty(i, i.qty)).join(', ');

// ---- The end: played or cancelled ------------------------------------------------------------

function requireRunning(db, questId) {
  const q = getQuest(db, questId);
  if (q.status === 'draft') throw new GameError("That quest hasn't been posted yet.");
  if (q.ended) throw new GameError(`That quest was already ${q.ended}.`);
  return q;
}

// Who came. Until someone says otherwise, everyone who signed up and wasn't declined did.
export const attendees = (db, questId) => signups(db, questId).filter((s) => s.status === 'in' && s.attended !== 0);

export function setAttendance(db, questId, playerIds) {
  return transaction(db, () => {
    const q = requireRunning(db, questId);
    const came = new Set(playerIds.map(Number));
    for (const s of signups(db, q.id)) {
      db.prepare('UPDATE quest_signups SET attended = ? WHERE quest_id = ? AND player_id = ?').run(came.has(s.player_id) ? 1 : 0, q.id, s.player_id);
    }
    return q;
  });
}

// What each player who came gets: everyone's rewards plus their own extra, added up.
export function lootPlan(db, questId) {
  const all = getRewards(db, questId);
  return attendees(db, questId).map((s) => {
    const items = new Map();
    for (const i of [...all, ...getRewards(db, questId, s.player_id)]) items.set(i.id, { ...i, qty: (items.get(i.id)?.qty ?? 0) + i.qty });
    return { ...s, items: [...items.values()] };
  });
}

export function setOutcome(db, questId, outcome) {
  const q = getQuest(db, questId);
  db.prepare('UPDATE quests SET outcome = ? WHERE id = ?').run(String(outcome ?? '').trim().slice(0, 1000) || null, q.id);
  return getQuest(db, questId);
}

// Marks the quest as played and gives the loot to the players (not the PCs). Each gift goes in the
// staff log, so it can be undone from there. Returns { quest, loot }.
export function finishQuest(db, questId, actorId, now = new Date()) {
  return transaction(db, () => {
    const q = requireRunning(db, questId);
    const loot = lootPlan(db, q.id);
    setAttendance(db, q.id, loot.map((l) => l.player_id));
    for (const l of loot) {
      for (const i of l.items) addItem(db, l.player_id, i.id, i.qty);
      if (l.items.length) {
        logAction(db, actorId, 'quest loot', { target: l.discord_id, details: `${rewardText(l.items)} (${q.title})`,
          undo: { type: 'give', player: l.discord_id, items: l.items.map((i) => [i.id, i.qty]) } });
      }
    }
    // extras for people who didn't come after all weren't given, so they don't stay in the records
    db.prepare(`DELETE FROM quest_rewards WHERE quest_id = ? AND player_id IS NOT NULL
      AND player_id NOT IN (SELECT player_id FROM quest_signups WHERE quest_id = ? AND attended = 1)`).run(q.id, q.id);
    db.prepare("UPDATE quests SET status = 'closed', ended = 'played', ended_at = ? WHERE id = ?").run(now.toISOString(), q.id);
    logAction(db, actorId, 'quest played', { details: q.title });
    // the PC each player came with, unless it's gone, has no level yet or can't go higher
    const leveled = q.level_up ? attendees(db, q.id).filter((s) => s.character_id && s.level && s.level < MAX_LEVEL)
      .map((s) => levelUp(db, s.character_id, actorId, q.title)) : [];
    return { quest: getQuest(db, q.id), loot, leveled };
  });
}

// Whether everyone who came goes up a level at the end.
export function setLevelUp(db, questId, on) {
  const q = requireRunning(db, questId);
  db.prepare('UPDATE quests SET level_up = ? WHERE id = ?').run(on ? 1 : 0, q.id);
  return getQuest(db, q.id);
}

export function cancelQuest(db, questId, actorId, reason = null, now = new Date()) {
  return transaction(db, () => {
    const q = requireRunning(db, questId);
    db.prepare("UPDATE quests SET status = 'closed', ended = 'cancelled', ended_at = ?, cancel_reason = ? WHERE id = ?")
      .run(now.toISOString(), String(reason ?? '').trim().slice(0, 300) || null, q.id);
    logAction(db, actorId, 'quest cancel', { details: q.title + (reason?.trim() ? `: ${reason.trim()}` : '') });
    return { quest: getQuest(db, q.id), players: signups(db, q.id).filter((s) => s.status === 'in') };
  });
}

// Quests still on whose session starts within a day. Marks them as reminded.
export function dueDayReminders(db, now = new Date()) {
  return transaction(db, () => {
    const due = db.prepare(`SELECT * FROM quests WHERE ended IS NULL AND status != 'draft' AND day_reminder_sent = 0
      AND session_at > ? AND session_at <= ?`).all(now.toISOString(), new Date(now.getTime() + 86400000).toISOString());
    for (const q of due) db.prepare('UPDATE quests SET day_reminder_sent = 1 WHERE id = ?').run(q.id);
    return due.map((q) => ({ ...q, players: signups(db, q.id).filter((s) => s.status === 'in') }));
  });
}

// ---- Sign-ups --------------------------------------------------------------------

export function signups(db, questId) {
  return db.prepare(`SELECT s.*, p.discord_id, p.name AS player_name, p.left_at, p.banned_at, c.name AS character_name, c.sheet_url,
      c.level, ${BUILD}
    FROM quest_signups s JOIN players p ON p.id = s.player_id LEFT JOIN characters c ON c.id = s.character_id
    WHERE s.quest_id = ? ORDER BY s.signed_at, s.player_id`).all(Number(questId));
}

export function mySignup(db, questId, discordId) {
  return signups(db, questId).find((s) => s.discord_id === discordId) ?? null;
}

// What the Sign up button needs to know about this person.
export function signupState(db, questId, discordId) {
  const quest = getQuest(db, questId);
  if (quest.ended) throw new GameError(`This quest was ${quest.ended === 'played' ? 'already played' : 'cancelled'}.`);
  const player = requirePlayer(db, discordId);
  return { quest, player, characters: listCharacters(db, player.id), signup: mySignup(db, questId, discordId) };
}

// A PC outside the quest's levels can still sign up; players and the DM see this next to it.
export function levelWarning(q, level) {
  const range = formatRange(q.min_level, q.max_level);
  if (!range) return null;
  if (level == null) return `no level set (this quest is for level ${range})`;
  return level < (q.min_level ?? 1) || level > (q.max_level ?? 20) ? `level ${level}, and this quest is for level ${range}` : null;
}

export function signUp(db, questId, discordId, characterId) {
  return transaction(db, () => {
    const { quest, player, characters, signup } = signupState(db, questId, discordId);
    if (quest.status !== 'open') throw new GameError('Sign-ups for this quest are closed.');
    if (signup?.status === 'denied') {
      throw new GameError('A DM declined your sign-up for this quest. Talk to them directly if you still want to join.');
    }
    const character = characters.find((c) => c.id === Number(characterId));
    if (!character) throw new GameError("That isn't one of your PCs.");
    if (character.banned_at) throw new GameError(`**${character.name}** is banned, so they can't sign up. Talk to an admin.`);
    db.prepare(`INSERT INTO quest_signups (quest_id, player_id, character_id) VALUES (?, ?, ?)
      ON CONFLICT (quest_id, player_id) DO UPDATE SET character_id = excluded.character_id`)
      .run(quest.id, player.id, character.id);
    return { quest, character, changed: Boolean(signup) };
  });
}

export function withdraw(db, questId, discordId) {
  const { quest, player, signup } = signupState(db, questId, discordId);
  if (!signup || signup.status !== 'in') throw new GameError("You're not signed up for this quest.");
  db.prepare('DELETE FROM quest_signups WHERE quest_id = ? AND player_id = ?').run(quest.id, player.id);
  return quest;
}

export function deny(db, questId, playerId) {
  const quest = requireRunning(db, questId);
  const s = signups(db, questId).find((x) => x.player_id === Number(playerId));
  if (!s) throw new GameError('That player is not signed up.');
  db.prepare("UPDATE quest_signups SET status = 'denied' WHERE quest_id = ? AND player_id = ?").run(quest.id, s.player_id);
  return { quest, signup: s };
}

// Undo a denial: they're back on the list.
export function allow(db, questId, playerId) {
  const quest = requireRunning(db, questId);
  db.prepare("UPDATE quest_signups SET status = 'in' WHERE quest_id = ? AND player_id = ?").run(quest.id, Number(playerId));
  return quest;
}

// ---- Over-full quests ------------------------------------------------------------
// Players may sign up past the max; the DM declines whoever doesn't fit. The bot tells the DM
// once when a quest goes over its max, and again only if it drops back to the max and goes over again.
// A week before the session, if it's still over, the DM gets a reminder.

export const CAP_REMINDER_DAYS = 7;

const countIn = (db, questId) =>
  db.prepare("SELECT count(*) AS n FROM quest_signups WHERE quest_id = ? AND status = 'in'").get(questId).n;

// Call after any change to the sign-ups or to the max. Returns { quest, count } when the DM should be told now.
export function checkCap(db, questId, now = new Date()) {
  return transaction(db, () => {
    const q = getQuest(db, questId);
    const count = countIn(db, q.id);
    const over = q.status !== 'draft' && !q.ended && q.max_players != null && count > q.max_players;
    if (!over) {
      if (q.over_cap_notified) db.prepare('UPDATE quests SET over_cap_notified = 0 WHERE id = ?').run(q.id);
      return null;
    }
    if (q.over_cap_notified) return null;
    // Already inside the last week: this message is the reminder too.
    const soon = q.session_at && Date.parse(q.session_at) - now.getTime() <= CAP_REMINDER_DAYS * 86400000;
    db.prepare(`UPDATE quests SET over_cap_notified = 1${soon ? ', cap_reminder_sent = 1' : ''} WHERE id = ?`).run(q.id);
    return { quest: getQuest(db, q.id), count };
  });
}

// Open quests whose session is within a week and that are still over the max. Marks them as reminded.
export function dueCapReminders(db, now = new Date()) {
  return transaction(db, () => {
    const until = new Date(now.getTime() + CAP_REMINDER_DAYS * 86400000).toISOString();
    const due = db.prepare(`SELECT q.*, (SELECT count(*) FROM quest_signups s WHERE s.quest_id = q.id AND s.status = 'in') AS count
      FROM quests q WHERE q.status = 'open' AND q.cap_reminder_sent = 0 AND q.max_players IS NOT NULL
        AND q.session_at IS NOT NULL AND q.session_at > ? AND q.session_at <= ?`).all(now.toISOString(), until)
      .filter((q) => q.count > q.max_players);
    for (const q of due) db.prepare('UPDATE quests SET cap_reminder_sent = 1 WHERE id = ?').run(q.id);
    return due.map((q) => ({ quest: { ...q }, count: q.count }));
  });
}
