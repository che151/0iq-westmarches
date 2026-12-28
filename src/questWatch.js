// Checks that run with the once-a-minute tick: over-full quest reminders a week before the session, the
// 24-hour reminder for its players, who can see the quest channels,
// and, once a day, which players have left the Discord server.
import { RESTJSONErrorCodes } from 'discord.js';
import { dueCapReminders, dueDayReminders } from './game/quests.js';
import { roomTick, sayInRoom } from './questRooms.js';
import { markLeft } from './game/players.js';

const ts = (iso, style) => `<t:${Math.floor(Date.parse(iso) / 1000)}:${style}>`;
const postUrl = (q, guildId) => (q.message_id ? `https://discord.com/channels/${guildId ?? '@me'}/${q.channel_id}/${q.message_id}` : null);

// Tells the quest's DM it has more sign-ups than seats. `reminder` = the week-before message.
export async function notifyOverCap(client, config, { quest: q, count }, { reminder = false } = {}) {
  const user = await client.users.fetch(q.dm_discord_id).catch(() => null);
  const url = postUrl(q, config.guildId);
  const when = q.session_at ? ` The session is ${ts(q.session_at, 'R')} (${ts(q.session_at, 'f')}).` : '';
  const text = (reminder
    ? `⏰ Reminder: **${q.title}** still has **${count} sign-ups for ${q.max_players} seats**.${when}`
    : `⚠️ **${q.title}** now has **${count} sign-ups for ${q.max_players} seats**.${when}`) +
    `\nOpen 🛡️ Sign-ups on the quest post to decline whoever doesn't fit${url ? `: ${url}` : '.'}`;
  const sent = await user?.send(text).then(() => true).catch(() => false);
  if (!sent) console.warn(`Couldn't DM the DM of quest ${q.id} about it being over-full (their DMs may be closed).`);
  return Boolean(sent);
}

// The day before the session: a reminder in the quest's channel, or by DM if it doesn't have one.
async function dayReminder(client, ctx, q) {
  const people = [...new Set([q.dm_discord_id, ...q.players.map((p) => p.discord_id)])];
  const text = `⏰ **${q.title}** starts ${ts(q.session_at, 'R')} (${ts(q.session_at, 'f')}).`;
  if (await sayInRoom(client, ctx, q.id, `${text}\n${people.map((id) => `<@${id}>`).join(' ')}`, people)) return;
  const url = postUrl(q, ctx.config.guildId);
  for (const id of people) {
    const user = await client.users.fetch(id).catch(() => null);
    await user?.send(url ? `${text}\n${url}` : text).catch(() => {}); // they may have DMs closed
  }
}

export async function questTick(client, ctx) {
  const { db, config } = ctx;
  for (const q of dueDayReminders(db)) await dayReminder(client, ctx, q);
  await roomTick(client, ctx);
  for (const r of dueCapReminders(db)) await notifyOverCap(client, config, r, { reminder: true });
}

// Once a day: players who are no longer in the server stop counting as voters, and their PCs show as disabled.
// Using the bot again (which means they're back) makes them active again (src/game/players.js, touchPlayer).
let lastSweep = 0;
const SWEEP_EVERY = 24 * 3600 * 1000;

export async function membershipSweep(client, { db, config }, { now = Date.now(), force = false } = {}) {
  if (!force && now - lastSweep < SWEEP_EVERY) return [];
  if (!config.guildId) return [];
  lastSweep = now;
  const guild = await client.guilds.fetch(config.guildId);
  const players = db.prepare('SELECT discord_id, name FROM players WHERE left_at IS NULL').all();
  const left = [];
  for (const p of players) {
    try {
      await guild.members.fetch({ user: p.discord_id, force: true });
    } catch (err) {
      if (err.code !== RESTJSONErrorCodes.UnknownMember && err.code !== RESTJSONErrorCodes.UnknownUser) throw err;
      if (markLeft(db, p.discord_id)) left.push(p);
    }
  }
  if (left.length) console.log(`Marked as left the server: ${left.map((p) => p.name).join(', ')}`);
  return left;
}
