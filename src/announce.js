// Public messages: polls, approvals, funded and finished projects, secret discoveries.
// They go to ANNOUNCEMENTS_CHANNEL_ID, or, while that's empty (testing), to `fallbackChannelId`:
// the chat where the command was used.
import { GameError } from './game/errors.js';

export function makeAnnouncer(client, config) {
  return async function announce(fallbackChannelId, payload) {
    const channelId = config.announcementsChannelId || fallbackChannelId;
    if (!channelId) return null;
    try {
      const channel = await client.channels.fetch(channelId);
      return await channel.send({ allowedMentions: { parse: [] }, ...payload });
    } catch (err) {
      console.error(`Couldn't post in channel ${channelId}:`, err.message);
      throw new GameError(`I couldn't post in <#${channelId}>. Check that I can see it and send messages there.`);
    }
  };
}
