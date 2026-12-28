// What the private channels have in common (quest channels in questRooms.js, conversations in chatRooms.js):
// who sees them, the category they go in, and doing one change at a time.
// The bot needs Manage Channels and Manage Roles (Discord asks for it to change who sees a channel).
import { ChannelType, OverwriteType, PermissionFlagsBits as P } from 'discord.js';

const SEE = [P.ViewChannel, P.ReadMessageHistory];
const TALK = [...SEE, P.SendMessages];
export const why = (err) => ([50001, 50013].includes(err.code) ? 'I need the **Manage Channels** and **Manage Roles** permissions'
  : err.code === 30013 ? 'the server has reached its channel limit'
    : err.code === 50035 ? 'that category is full (Discord allows 50 channels in one)' : err.message);

// `members` are people's ids, `roles` role ids that can always see and write.
export const overwrites = (guild, botId, members, { readOnly = false, roles = [] } = {}) => [
  { id: guild.id, type: OverwriteType.Role, deny: [P.ViewChannel] },
  { id: botId, type: OverwriteType.Member, allow: TALK },
  ...roles.map((id) => ({ id, type: OverwriteType.Role, allow: TALK })),
  ...members.map((id) => ({ id, type: OverwriteType.Member, ...(readOnly ? { allow: SEE, deny: [P.SendMessages] } : { allow: TALK }) })),
];

// "The Drowned Lighthouse" -> "the-drowned-lighthouse"
export const slug = (text) => text.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80);

// The category from the settings, else one with that name, made if there is none.
export async function category(guild, id, name) {
  if (id) {
    const c = await guild.channels.fetch(id).catch(() => null);
    if (c) return c;
  }
  const all = await guild.channels.fetch();
  const found = all.find((c) => c?.type === ChannelType.GuildCategory && c.name.toLowerCase() === name.toLowerCase());
  return found ?? guild.channels.create({ name, type: ChannelType.GuildCategory });
}

export const getGuild = (client, config) => (config.guildId ? client.guilds.fetch(config.guildId) : null);

// Null = there is none, or someone deleted it. `force`: ask Discord, not the copy in memory.
export async function fetchRoom(guild, id, { force = false } = {}) {
  if (!id) return null;
  try {
    return await guild.channels.fetch(id, { force });
  } catch (err) {
    if (err.code === 10003) return null; // Unknown Channel
    throw err;
  }
}

// One change at a time per quest or conversation, so two quick clicks don't make two channels.
const queue = new Map();
export function inTurn(key, job) {
  const next = (queue.get(key) ?? Promise.resolve()).then(job, job);
  queue.set(key, next.catch(() => {}));
  return next;
}
