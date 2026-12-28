// The Discord side of conversations (src/game/chats.js): the request post in the DMs' channel, the private
// channel, who sees it, and asking to close the quiet ones. DMs and admins always see it, through their roles;
// players are let in one by one.
import { ChannelType, UserSelectMenuBuilder } from 'discord.js';
import {
  chatPlayers, closeChat, GRACE_HOURS, getChat, IDLE_HOURS, idleChats, insideIds, KIND, markActive, markWarned, MESSAGE_TYPES,
} from './game/chats.js';
import { getDeal } from './game/shop.js';
import { formatCoins } from './game/money.js';
import { showQty } from './game/staff.js';
import { category, fetchRoom, getGuild, inTurn, overwrites, slug, why } from './rooms.js';
import { ButtonStyle, button, card, cid, COLORS, line, open, row, text, view } from './ui/kit.js';

export const chatId = (action, ...args) => cid('chat', action, ...args);
const quote = (t) => t.split('\n').map((l) => `> ${l}`).join('\n');
const icon = (c) => MESSAGE_TYPES.find((m) => m.label === c.title)?.icon ?? '✉️';
export const chatTitle = (c) => (c.kind === 'letter' ? `${icon(c)} ${c.title}` : `${KIND[c.kind].split(' ')[0]} ${c.title}`);

// ---- the request post ------------------------------------------------------------------

export function requestPost(c) {
  const state = c.status === 'closed' ? `✅ Over${c.closed_why ? `: ${c.closed_why}` : ''}.`
    : c.status === 'resolved' ? `🏁 The player is done. <@${c.dm_id}> has to confirm in <#${c.room_id}>.`
      : c.dm_id ? `🛡️ <@${c.dm_id}> has it${c.room_id ? `: <#${c.room_id}>` : ", but the channel couldn't be made"}.`
        : '⏳ Waiting for a DM.';
  return view(
    card(c.status === 'closed' ? COLORS.stone : c.dm_id ? COLORS.green : COLORS.gold,
      text(`### ${chatTitle(c)}\n<@${c.player_discord}>:\n${quote(c.opening)}\n${state}`)),
    c.status !== 'closed' && row(
      !c.dm_id && button(chatId('take', c.id), '🙋 I take it', ButtonStyle.Success),
      !c.dm_id && c.shop_id && button(chatId('allshop', c.id), '🏪 All from this shop', ButtonStyle.Primary),
      !c.dm_id && button(chatId('allplayer', c.id), '🧑 All from this player', ButtonStyle.Primary),
      button(chatId('card', c.id), '🛡️ More'),
    ),
  );
}

// Posts a new request where only DMs and admins see it. Returns whether it worked (it's in 💬 Conversations anyway).
export async function postRequest(client, { db, config, report }, id) {
  const c = getChat(db, id);
  const channelId = config.chatRequestsChannelId || config.staffChannelId;
  if (!channelId) return false;
  try {
    const channel = await client.channels.fetch(channelId);
    const m = await channel.send({ ...requestPost(c), allowedMentions: { parse: [] } });
    db.prepare('UPDATE chats SET post_channel = ?, post_message = ? WHERE id = ?').run(channelId, m.id, c.id);
    return true;
  } catch (err) {
    await report(`Couldn't post a shop request in <#${channelId}>. It's in /admin → 💬 Conversations`, err);
    return false;
  }
}

export async function refreshPost(client, { db }, id) {
  const c = getChat(db, id);
  if (!c.post_message) return;
  try {
    const channel = await client.channels.fetch(c.post_channel);
    await channel.messages.edit(c.post_message, { ...requestPost(c), allowedMentions: { parse: [] } });
  } catch (err) {
    console.error(`Couldn't update the post of conversation ${c.id}:`, err.message); // someone deleted it: fine
  }
}

// ---- the channel -----------------------------------------------------------------------

// The menu at the top of the channel.
const roomMenu = (c) => view(
  card(COLORS.gold,
    text(`## ${chatTitle(c)}\n${c.kind === 'letter' ? '' : `<@${c.player_discord}>:\n`}${quote(c.opening)}`),
    line(),
    text(`-# Talk here in character. Only you, <@${c.dm_id}>, the other DMs and the admins see this channel. ` +
      'If a player invites someone, a DM has to approve, and then the invited player says yes or no.')),
  row(new UserSelectMenuBuilder().setCustomId(chatId('invite', c.id)).setPlaceholder('Invite another player…')),
  row(button(chatId('done', c.id), "🏁 I'm done"), button(chatId('card', c.id), '🛡️ DM tools')),
);

// DMs and admins see every conversation through their roles.
async function staffRoles(guild, config) {
  const names = [config.dmRoleName, config.adminRoleName];
  const roles = await guild.roles.fetch();
  return [...roles.filter((r) => names.includes(r.name)).values()].map((r) => r.id);
}

const channelName = (c) => slug(c.kind === 'letter' ? `${c.title} ${c.player_name}` : `${c.kind} ${c.player_name} ${c.shop_name ?? ''}`) || `chat-${c.id}`;

// Writes in the channel as the bot, which doesn't count as someone talking.
async function say(db, id, room, message) {
  await noticeActivity(db, getChat(db, id), room);
  const m = await room.send({ allowedMentions: { parse: [] }, ...message });
  if (m?.id) db.prepare('UPDATE chats SET bot_message = ? WHERE id = ?').run(m.id, Number(id));
  return m;
}

// A message id holds the time it was written, so the bot doesn't need to read messages.
const timeOf = (messageId) => new Date(Number((BigInt(messageId) >> 22n) + 1420070400000n));
async function noticeActivity(db, c, room) {
  const last = room.lastMessageId;
  if (last && (!c.bot_message || BigInt(last) > BigInt(c.bot_message))) markActive(db, c.id, timeOf(last));
}

const freshRoom = async (client, config, c) => {
  const guild = await getGuild(client, config);
  return guild ? fetchRoom(guild, c.room_id, { force: true }) : null;
};

// Makes the channel once a DM has the conversation, and lets in exactly the right people.
// Returns { made, note }: `note` says what went wrong.
export function syncChat(client, { db, config }, id) {
  return inTurn(`chat ${id}`, async () => {
    const c = getChat(db, id);
    if (c.status === 'closed' || !c.dm_id) return {};
    const members = [...new Set([c.dm_id, ...insideIds(db, c)])];
    const access = members.join(',');
    if (c.room_id && c.room_access === access) return {};
    try {
      const guild = await getGuild(client, config);
      if (!guild) return { note: "🔒 I couldn't make the channel: GUILD_ID isn't set." };
      const access2 = overwrites(guild, client.user.id, members, { roles: await staffRoles(guild, config) });
      if (c.room_id) {
        const room = await fetchRoom(guild, c.room_id);
        if (!room) return {}; // deleted by hand; chatTick closes it
        await room.permissionOverwrites.set(access2);
        db.prepare('UPDATE chats SET room_access = ? WHERE id = ?').run(access, c.id);
        return {};
      }
      if (c.status !== 'open') return {};
      const parent = await category(guild, config.chatCategoryId, 'Conversations');
      const room = await guild.channels.create({ name: channelName(c), type: ChannelType.GuildText, parent: parent.id,
        topic: chatTitle(c).slice(0, 1000), permissionOverwrites: access2 });
      db.prepare('UPDATE chats SET room_id = ?, room_access = ?, active_at = ? WHERE id = ?').run(room.id, access, new Date().toISOString(), c.id);
      const menu = await say(db, c.id, room, roomMenu(c));
      await menu?.pin?.().catch(() => {}); // needs Pin Messages; the menu works without it
      await say(db, c.id, room, { content: `👋 ${members.map((m) => `<@${m}>`).join(' ')}`, allowedMentions: { users: members } });
      return { made: room.id };
    } catch (err) {
      console.error(`Couldn't make or update the channel of conversation ${c.id}:`, err.message);
      return { note: `🔒 I couldn't ${c.room_id ? 'update who sees' : 'make'} the channel: ${why(err)}.` };
    }
  });
}

// Writes a bot message in the channel, pinging `users`. Returns whether it worked.
export async function sayInChat(client, { db, config }, id, message, users = []) {
  const c = getChat(db, id);
  try {
    const room = await freshRoom(client, config, c);
    if (!room) return false;
    await say(db, c.id, room, { ...message, allowedMentions: { users } });
    return true;
  } catch (err) {
    console.error(`Couldn't write in the channel of conversation ${c.id}:`, err.message);
    return false;
  }
}

// Deletes the channel of a closed conversation. Returns a note if it couldn't.
export function deleteRoom(client, { db, config }, id) {
  return inTurn(`chat ${id}`, async () => {
    const c = getChat(db, id);
    if (!c.room_id) return null;
    try {
      const room = await freshRoom(client, config, c);
      await room?.delete('Conversation over');
      db.prepare('UPDATE chats SET room_id = NULL, room_access = NULL WHERE id = ?').run(c.id);
      return null;
    } catch (err) {
      console.error(`Couldn't delete the channel of conversation ${c.id}:`, err.message);
      return `🔒 I couldn't delete the channel: ${why(err)}. I'll try again in an hour.`;
    }
  });
}

export async function tellUser(client, discordId, message) {
  const user = await client.users.fetch(discordId).catch(() => null);
  return Boolean(await user?.send(message).then(() => true).catch(() => false)); // they may have DMs closed
}

// ---- messages in it --------------------------------------------------------------------

export const askApproval = (c, p, by) => ({ content: `➕ <@${by}> wants to invite <@${p}>. A DM has to approve.`,
  components: [row(button(chatId('approve', c.id, p), '✅ Approve', ButtonStyle.Success), button(chatId('refuse', c.id, p), '❌ No', ButtonStyle.Danger))] });
export const invitation = (c) => ({ content: `💬 You're invited to a conversation in character: **${chatTitle(c)}**, with <@${c.player_discord}> and <@${c.dm_id}>.`,
  components: [row(inviteButtons(c))] });
export const inviteButtons = (c) => [button(chatId('yes', c.id), '✅ Join', ButtonStyle.Success), button(chatId('no', c.id), '❌ No, thanks')];
export const doneMessage = (c) => ({ content: `🏁 <@${c.dm_id}>, the players are done and can't see this channel any more. ` +
  'Close it (this deletes the channel), or bring them back if there is something left to say.',
components: [row(button(chatId('closeyes', c.id), '✅ Close and delete', ButtonStyle.Danger), button(chatId('back', c.id), '↩️ Bring them back'))] });
const idleMessage = (c, t) => ({ content: `💤 ${c.dm_id ? `<@${c.dm_id}>, n` : 'N'}obody has written here for ${IDLE_HOURS} hours. Close it, or this channel gets deleted <t:${t}:R> unless someone writes.`,
  components: [row(button(chatId('closeyes', c.id), '✅ Close and delete', ButtonStyle.Danger), button(chatId('keep', c.id), '⏳ Keep it open'))] });

export const dealText = (d) => `${d.side === 'buy' ? 'You buy' : 'You sell'} **${d.items.map((i) => showQty(i, i.qty)).join(', ')}** for **${formatCoins(d.total)}**`;
export function dealMessage(db, id) {
  const d = getDeal(db, id);
  return { content: `🤝 <@${d.discord_id}>, a deal just for you: ${dealText(d)}. It's good until <t:${Math.floor(Date.parse(d.expires_at) / 1000)}:f>, also from 🏪 Shop.`.slice(0, 2000),
    components: [row(button(chatId('deal', d.id, 'yes'), '✅ Accept', ButtonStyle.Success), button(chatId('deal', d.id, 'no'), '❌ No deal'), open('shop'))] };
}

// ---- once a minute ---------------------------------------------------------------------

// Fixes who sees the channels (someone was banned or left), asks the DM to close the quiet ones after 48 hours,
// and deletes them 24 hours later if still nobody wrote.
const failedUntil = new Map();
export async function chatTick(client, ctx, now = new Date()) {
  const { db, config } = ctx;
  const skip = (id) => (failedUntil.get(id) ?? 0) > now.getTime();
  const later = (id) => failedUntil.set(id, now.getTime() + 3600000); // try again in an hour

  for (const { id } of db.prepare("SELECT id FROM chats WHERE status != 'closed' AND room_id IS NOT NULL").all()) {
    if (!skip(id) && (await syncChat(client, ctx, id)).note) later(id);
  }
  // closed, but the channel couldn't be deleted then
  for (const { id } of db.prepare("SELECT id FROM chats WHERE status = 'closed' AND room_id IS NOT NULL").all()) {
    if (!skip(id) && await deleteRoom(client, ctx, id)) later(id);
  }
  const { warn, remove } = idleChats(db, now);
  for (const c of [...warn, ...remove]) {
    if (skip(c.id)) continue;
    try {
      const room = await freshRoom(client, config, c);
      if (!room) {
        closeChat(db, c.id, 'its channel was deleted', now);
        db.prepare('UPDATE chats SET room_id = NULL WHERE id = ?').run(c.id);
        await refreshPost(client, ctx, c.id);
        continue;
      }
      // someone wrote after all: now we know when
      await noticeActivity(db, c, room);
      const still = idleChats(db, now);
      if (still.warn.some((x) => x.id === c.id)) {
        const t = Math.floor(now.getTime() / 1000) + GRACE_HOURS * 3600;
        await say(db, c.id, room, { ...idleMessage(c, t), allowedMentions: { users: c.dm_id ? [c.dm_id] : [] } });
        markWarned(db, c.id, now);
        if (c.dm_id) {
          await tellUser(client, c.dm_id, { content: `💤 Nobody has written in <#${c.room_id}> (**${chatTitle(c)}**) for ${IDLE_HOURS} hours. ` +
            `Close it there, or it gets deleted <t:${t}:R> unless someone writes.` });
        }
      } else if (still.remove.some((x) => x.id === c.id)) {
        closeChat(db, c.id, 'nobody wrote for three days', now);
        if (await deleteRoom(client, ctx, c.id)) later(c.id);
        await refreshPost(client, ctx, c.id);
        if (c.dm_id) await tellUser(client, c.dm_id, { content: `🗑️ I deleted the channel of **${chatTitle(c)}** with <@${c.player_discord}>: nobody wrote in it.` });
      }
    } catch (err) {
      console.error(`Couldn't check conversation ${c.id}:`, err.message);
      later(c.id);
    }
  }
}

export const playersText = (db, c) => {
  const label = { in: c.status === 'open' ? '' : ' (done)', invited: ' (invited)', asked: ' (waiting for a DM to approve)', out: ' (left)' };
  return chatPlayers(db, c.id).map((p) => `<@${p.discord_id}>${label[p.status]}`).join(', ');
};
