// A Discord server event (the 📅 Events list) for each posted quest that has a session date.
// Members can press "Interested" and Discord reminds them when it starts.
// The bot needs the Create Events / Manage Events permission.
import {
  GuildScheduledEventEntityType, GuildScheduledEventPrivacyLevel,
} from 'discord.js';
import { formatRange, getQuest } from './game/quests.js';

const HOUR = 60 * 60 * 1000;

function details(q, postUrl) {
  const facts = [
    q.giver && `Quest giver: ${q.giver}`,
    q.type && `Type: ${q.type}`,
    q.continent && `Where: ${q.continent}`,
    formatRange(q.min_players, q.max_players) && `Players: ${formatRange(q.min_players, q.max_players)}`,
    formatRange(q.min_level, q.max_level) && `Level: ${formatRange(q.min_level, q.max_level)}`,
    q.reward && `Reward: ${q.reward}`,
  ].filter(Boolean).join('\n');
  const tail = postUrl ? `\n\nSign up on the quest post: ${postUrl}` : '';
  const room = 1000 - tail.length - facts.length - 4;
  const desc = q.description ? (q.description.length > room ? `${q.description.slice(0, room - 1)}…` : q.description) : '';
  return [facts, desc].filter(Boolean).join('\n\n') + tail;
}

function eventData(q, config, postUrl) {
  const start = new Date(q.session_at);
  const base = {
    name: (q.title ?? 'Quest').slice(0, 100),
    description: details(q, postUrl),
    scheduledStartTime: start,
    privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
  };
  if (config.questEventChannelId) {
    // a voice or stage channel where sessions happen
    return { ...base, entityType: GuildScheduledEventEntityType.Voice, channel: config.questEventChannelId };
  }
  return { ...base, entityType: GuildScheduledEventEntityType.External,
    scheduledEndTime: new Date(start.getTime() + config.questSessionHours * HOUR),
    entityMetadata: { location: (postUrl ?? 'The quest board').slice(0, 100) } };
}

const why = (err) => ([50001, 50013].includes(err.code)
  ? 'I need the **Create Events** / **Manage Events** permission'
  : err.message);

// Creates, updates or deletes the quest's event to match it. Returns a short note for the DM, or null.
export async function syncQuestEvent(interaction, db, config, id) {
  const q = getQuest(db, id);
  if (!q.message_id) return null; // only posted quests get an event
  const guild = interaction.guild;
  if (!guild) return null;
  const events = guild.scheduledEvents;
  const existing = q.event_id ? await events.fetch(q.event_id).catch(() => null) : null;
  const setId = (v) => db.prepare('UPDATE quests SET event_id = ? WHERE id = ?').run(v, q.id);

  // it was cancelled or played: no event left waiting (one that already started is left alone)
  if (q.ended) {
    if (existing && Date.parse(q.session_at) > Date.now()) {
      await existing.delete().catch((err) => console.error(`Couldn't delete the event of quest ${q.id}:`, err.message));
      setId(null);
    }
    return null;
  }

  // no date, or the date has passed: no event (an event that already started is left alone)
  const start = q.session_at ? Date.parse(q.session_at) : null;
  if (!start || start <= Date.now()) {
    if (existing && start == null) {
      await existing.delete().catch((err) => console.error(`Couldn't delete the event of quest ${q.id}:`, err.message));
      setId(null);
      return '📅 The session has no date now, so I removed the Discord event.';
    }
    if (!existing && start) return '📅 No Discord event: the session date is already in the past.';
    return null;
  }

  const postUrl = `https://discord.com/channels/${guild.id}/${q.channel_id}/${q.message_id}`;
  const data = eventData(q, config, postUrl);
  try {
    if (existing) {
      await events.edit(existing, data);
      return null;
    }
    const event = await events.create(data);
    setId(event.id);
    return `📅 Created a Discord event: ${event.url}`;
  } catch (err) {
    console.error(`Couldn't create/update the event of quest ${q.id}:`, err.message);
    return `📅 Couldn't ${existing ? 'update' : 'create'} the Discord event: ${why(err)}.`;
  }
}
