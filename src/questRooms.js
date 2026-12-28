// A private Discord channel for each posted quest, in the "Quests" category: only its players, its DM and
// co-DMs see it (per-person permissions, no roles). When the quest is over it becomes read-only, moves to the
// archive category, and is deleted some days later.
// The bot needs Manage Channels and Manage Roles (Discord asks for it to change who sees a channel).
import { ChannelType, OverwriteType, PermissionFlagsBits as P } from 'discord.js';
import { coDms, getQuest, signups } from './game/quests.js';

const SEE = [P.ViewChannel, P.ReadMessageHistory];
const TALK = [...SEE, P.SendMessages];
const why = (err) => ([50001, 50013].includes(err.code) ? 'I need the **Manage Channels** and **Manage Roles** permissions'
  : err.code === 30013 ? 'the server has reached its channel limit'
    : err.code === 50035 ? 'that category is full (Discord allows 50 channels in one)' : err.message);

// Discord ids of everyone who should see the quest's channel now.
export function roomMembers(db, q) {
  const players = signups(db, q.id).filter((s) => s.status === 'in' && !s.left_at && !s.banned_at).map((s) => s.discord_id);
  return [...new Set([q.dm_discord_id, ...coDms(db, q.id), ...players])];
}

const overwrites = (guild, botId, members, { readOnly = false } = {}) => [
  { id: guild.id, type: OverwriteType.Role, deny: [P.ViewChannel] },
  { id: botId, type: OverwriteType.Member, allow: TALK },
  ...members.map((id) => ({ id, type: OverwriteType.Member, ...(readOnly ? { allow: SEE, deny: [P.SendMessages] } : { allow: TALK }) })),
];

// "The Drowned Lighthouse" -> "the-drowned-lighthouse"
const channelName = (q) => (q.title ?? 'quest').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-')
  .replace(/^-+|-+$/g, '').slice(0, 80) || `quest-${q.id}`;

// The category from the settings, else one with that name, made if there is none.
async function category(guild, id, name) {
  if (id) {
    const c = await guild.channels.fetch(id).catch(() => null);
    if (c) return c;
  }
  const all = await guild.channels.fetch();
  const found = all.find((c) => c?.type === ChannelType.GuildCategory && c.name.toLowerCase() === name.toLowerCase());
  return found ?? guild.channels.create({ name, type: ChannelType.GuildCategory });
}

const getGuild = (client, config) => (config.guildId ? client.guilds.fetch(config.guildId) : null);

// Null = there is none, or someone deleted it.
async function getRoom(guild, q) {
  if (!q.room_id) return null;
  try {
    return await guild.channels.fetch(q.room_id);
  } catch (err) {
    if (err.code === 10003) return null; // Unknown Channel
    throw err;
  }
}

// One change at a time per quest, so two quick sign-ups don't make two channels.
const queue = new Map();
function inTurn(questId, job) {
  const next = (queue.get(questId) ?? Promise.resolve()).then(job, job);
  queue.set(questId, next.catch(() => {}));
  return next;
}

// Makes the channel if the quest doesn't have one (`create`), and lets in exactly the right people.
// Returns a short note for the DM, or null.
export function syncRoom(client, { db, config }, questId, { create = true } = {}) {
  return inTurn(Number(questId), async () => {
    const q = getQuest(db, questId);
    if (q.status === 'draft' || q.ended) return null;
    const members = roomMembers(db, q);
    const access = members.join(',');
    if (q.room_id && q.room_access === access) return null;
    if (!q.room_id && !create) return null;
    try {
      const guild = await getGuild(client, config);
      if (!guild) return null;
      const save = db.prepare('UPDATE quests SET room_id = ?, room_access = ? WHERE id = ?');
      let room = await getRoom(guild, q);
      if (!room) {
        if (!create) { save.run(null, null, q.id); return null; }
        const parent = await category(guild, config.questCategoryId, 'Quests');
        room = await guild.channels.create({ name: channelName(q), type: ChannelType.GuildText, parent: parent.id,
          topic: `Quest: ${q.title ?? ''}`.slice(0, 1000), permissionOverwrites: overwrites(guild, client.user.id, members) });
        save.run(room.id, access, q.id);
        const post = q.message_id ? `https://discord.com/channels/${guild.id}/${q.channel_id}/${q.message_id}` : null;
        await room.send({ content: `📜 **${q.title}**\nThis channel is only for the players of this quest and <@${q.dm_discord_id}>.` +
          `${post ? ` The quest: ${post}` : ''}`, allowedMentions: { parse: [] } });
        await welcome(room, members.filter((id) => id !== q.dm_discord_id));
        return `🔒 Made the quest channel: <#${room.id}>`;
      }
      await room.permissionOverwrites.set(overwrites(guild, client.user.id, members));
      save.run(room.id, access, q.id);
      const before = new Set((q.room_access ?? '').split(','));
      await welcome(room, members.filter((id) => !before.has(id)));
      return null;
    } catch (err) {
      console.error(`Couldn't make or update the channel of quest ${q.id}:`, err.message);
      return `🔒 Couldn't ${q.room_id ? 'update who sees' : 'make'} the quest channel: ${why(err)}.`;
    }
  });
}

const welcome = (room, ids) => ids.length && room.send({ content: `👋 ${ids.map((id) => `<@${id}>`).join(', ')}, welcome to the quest!`,
  allowedMentions: { users: ids.slice(0, 100) } });

// Posts in the quest's channel, pinging `users`. Returns whether it worked.
export async function sayInRoom(client, { db, config }, questId, content, users = []) {
  const q = getQuest(db, questId);
  if (!q.room_id) return false;
  try {
    const room = await getRoom(await getGuild(client, config), q);
    await room.send({ content: content.slice(0, 2000), allowedMentions: { users: users.slice(0, 100) } });
    return true;
  } catch (err) {
    console.error(`Couldn't write in the channel of quest ${q.id}:`, err.message);
    return false;
  }
}

// The quest is over: the channel becomes read-only, moves to the archive and gets a deletion date.
export function archiveRoom(client, { db, config }, questId, now = new Date()) {
  return inTurn(Number(questId), async () => {
    const q = getQuest(db, questId);
    if (!q.room_id || q.room_delete_at) return null;
    const deleteAt = new Date(now.getTime() + config.questRoomDays * 86400000);
    // set even if the move fails, so the channel still goes away
    db.prepare('UPDATE quests SET room_delete_at = ? WHERE id = ?').run(deleteAt.toISOString(), q.id);
    try {
      const guild = await getGuild(client, config);
      const room = await getRoom(guild, q);
      if (!room) return null;
      const parent = await category(guild, config.questArchiveId, 'Quest archive');
      await room.edit({ parent: parent.id, lockPermissions: false,
        permissionOverwrites: overwrites(guild, client.user.id, roomMembers(db, q), { readOnly: true }) });
      const t = Math.floor(deleteAt.getTime() / 1000);
      await room.send({ content: `📦 This channel is read-only now. It will be deleted <t:${t}:R> (<t:${t}:D>), so save what you want to keep.`,
        allowedMentions: { parse: [] } });
      return null;
    } catch (err) {
      console.error(`Couldn't archive the channel of quest ${q.id}:`, err.message);
      return `📦 Couldn't archive the quest channel: ${why(err)}.`;
    }
  });
}

// Once a minute: fix who sees the channels of quests still on (someone deleted a PC, was banned or left),
// and delete the archived ones whose time is up.
const failedUntil = new Map();
export async function roomTick(client, ctx, now = new Date()) {
  const { db, config } = ctx;
  for (const q of db.prepare('SELECT id FROM quests WHERE ended IS NULL AND room_id IS NOT NULL').all()) {
    if ((failedUntil.get(q.id) ?? 0) > now.getTime()) continue;
    if (await syncRoom(client, ctx, q.id, { create: false })) failedUntil.set(q.id, now.getTime() + 3600000); // try again in an hour
  }
  for (const q of db.prepare('SELECT * FROM quests WHERE room_id IS NOT NULL AND room_delete_at <= ?').all(now.toISOString())) {
    if ((failedUntil.get(q.id) ?? 0) > now.getTime()) continue;
    try {
      const room = await getRoom(await getGuild(client, config), q);
      await room?.delete('Quest over');
      db.prepare('UPDATE quests SET room_id = NULL, room_access = NULL WHERE id = ?').run(q.id);
    } catch (err) {
      console.error(`Couldn't delete the channel of quest ${q.id}:`, err.message);
      failedUntil.set(q.id, now.getTime() + 3600000);
    }
  }
}
