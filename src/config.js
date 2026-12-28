// Settings come from environment variables (.env locally, the host's secrets in production).
// Admins can change most of them from the settings wizard; those changes are kept in the database
// and applied on top of these on startup (src/game/settings.js).
const env = process.env;

export const config = {
  token: env.DISCORD_TOKEN,
  clientId: env.CLIENT_ID,
  guildId: env.GUILD_ID,
  dbPath: env.DB_PATH || './westmarches.db',
  timezone: env.TIMEZONE || 'Europe/Madrid',
  resetHour: Number(env.DAY_RESET_HOUR || 7), // the daily action resets at this hour (0-23)
  dmRoleName: env.DM_ROLE_NAME || 'DM',
  adminRoleName: env.ADMIN_ROLE_NAME || 'Admin', // admins can do everything DMs can, and more
  backupDir: env.BACKUP_DIR || './backups',
  backupKeep: Number(env.BACKUP_KEEP || 14), // days of daily backups to keep
  // Polls and announcements go here. Empty = the chat where the command was used (for testing).
  announcementsChannelId: env.ANNOUNCEMENTS_CHANNEL_ID || null,
  // Quest sessions become Discord events: in this voice channel if set, else "somewhere else" linking the quest post.
  questEventChannelId: env.QUEST_EVENT_CHANNEL_ID || null,
  // Quest posts and results go here. Empty = the announcements channel.
  questBoardChannelId: env.QUEST_BOARD_CHANNEL_ID || null,
  // Each posted quest gets a private channel in this category, and moves to the archive when it's over.
  // Empty = categories called "Quests" and "Quest archive", which the bot makes if they don't exist.
  questCategoryId: env.QUEST_CATEGORY_ID || null,
  questArchiveId: env.QUEST_ARCHIVE_ID || null,
  questRoomDays: Number(env.QUEST_ROOM_DAYS || 10), // days a finished quest's channel is kept
  // Haggling and help requests from the shops are posted here, for DMs. Empty = the staff channel.
  chatRequestsChannelId: env.CHAT_REQUESTS_CHANNEL_ID || null,
  // Private channels for conversations in character. Empty = a category called "Conversations", made by the bot.
  chatCategoryId: env.CHAT_CATEGORY_ID || null,
  questSessionHours: Number(env.QUEST_SESSION_HOURS || 4), // event length, when it isn't in a voice channel
  voteFraction: Number(env.VOTE_FRACTION || 0.5), // share of eligible players whose yes approves a project
  // Errors, failed backups and other things admins should see. Empty = only the console.
  staffChannelId: env.STAFF_CHANNEL_ID || null,
  reminderHour: Number(env.REMINDER_HOUR || 20), // hour (0-23) of the opt-in "you haven't acted today" reminder
  activeDays: Number(env.ACTIVE_DAYS || 30), // only players who used the bot in this many days count for the vote threshold
};

// What the game rules need to know about time
export const clock = { timezone: config.timezone, resetHour: config.resetHour };

export function requireConfig(...keys) {
  const missing = keys.filter((k) => !config[k]);
  if (missing.length) {
    throw new Error(`Missing settings: ${missing.join(', ')}. Copy .env.example to .env and fill it in.`);
  }
}
