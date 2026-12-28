// Public messages: quests and their results (`board`: QUEST_BOARD_CHANNEL_ID if set), polls, approvals, funded and finished projects, secret discoveries.
// They go to ANNOUNCEMENTS_CHANNEL_ID, or, while that's empty (testing), to `fallbackChannelId`:
// the chat where the command was used.
import { GameError } from './game/errors.js';

export function makeAnnouncer(client, config) {
  return async function announce(fallbackChannelId, payload, { board = false } = {}) {
    const channelId = (board && config.questBoardChannelId) || config.announcementsChannelId || fallbackChannelId;
    if (!channelId) return null;
    try {
      const channel = await client.channels.fetch(channelId);
      return await channel.send({ allowedMentions: { parse: [] }, ...payload });
    } catch (err) {
      console.error(`Couldn't post in channel ${channelId}:`, err.message);
      const why = { 50001: "I can't see that channel", 50013: "I'm missing a permission there" }[err.code] ?? err.message;
      throw new GameError(`I couldn't post in <#${channelId}> (${why}). In that channel's settings, give the bot ` +
        'View Channel, Send Messages, Send Polls and Read Message History.');
    }
  };
}
