// Settings admins can change from Discord (/settings). The .env values are the defaults;
// a change made here is stored in the `settings` table and wins over .env, also after a restart.
// The token, ids, database path and backup folder stay in .env: the bot needs them to start.
import { GameError } from './errors.js';

export const SETTINGS = [
  { key: 'timezone', env: 'TIMEZONE', group: 'Game', type: 'timezone', label: 'Time zone of the game day',
    hint: 'e.g. Europe/Madrid' },
  { key: 'resetHour', env: 'DAY_RESET_HOUR', group: 'Game', type: 'int', min: 0, max: 23, label: 'Hour the daily action resets',
    hint: '0-23, in that time zone' },
  { key: 'reminderHour', env: 'REMINDER_HOUR', group: 'Game', type: 'int', min: 0, max: 23, label: 'Hour of the evening reminder',
    hint: '0-23, for players who turned it on and have not acted' },
  { key: 'voteFraction', env: 'VOTE_FRACTION', group: 'Votes', type: 'fraction', label: 'Share of yes votes a project needs',
    hint: '0.5 = half, or 50%' },
  { key: 'activeDays', env: 'ACTIVE_DAYS', group: 'Votes', type: 'int', min: 1, max: 365, label: 'Days a player counts as active',
    hint: 'only active players count for the threshold' },
  { key: 'announcementsChannelId', env: 'ANNOUNCEMENTS_CHANNEL_ID', group: 'Channels', type: 'channel',
    label: 'Announcements (polls, quests, news)' },
  { key: 'staffChannelId', env: 'STAFF_CHANNEL_ID', group: 'Channels', type: 'channel', label: 'Staff channel (errors, failed backups)' },
  { key: 'questEventChannelId', env: 'QUEST_EVENT_CHANNEL_ID', group: 'Channels', type: 'voice', label: 'Voice channel for quest events' },
  { key: 'questBoardChannelId', env: 'QUEST_BOARD_CHANNEL_ID', group: 'Quests', type: 'channel',
    label: 'Quest board (empty: the announcements channel)' },
  { key: 'questCategoryId', env: 'QUEST_CATEGORY_ID', group: 'Quests', type: 'category',
    label: 'Category for quest channels (empty: "Quests")' },
  { key: 'questArchiveId', env: 'QUEST_ARCHIVE_ID', group: 'Quests', type: 'category',
    label: 'Category for finished quests (empty: "Quest archive")' },
  { key: 'questRoomDays', env: 'QUEST_ROOM_DAYS', group: 'Quests', type: 'int', min: 1, max: 90,
    label: 'Days a finished quest channel is kept', hint: 'read-only in the archive, then deleted' },
  { key: 'chatRequestsChannelId', env: 'CHAT_REQUESTS_CHANNEL_ID', group: 'Conversations', type: 'channel',
    label: 'Shop requests for DMs (empty: the staff channel)' },
  { key: 'chatCategoryId', env: 'CHAT_CATEGORY_ID', group: 'Conversations', type: 'category',
    label: 'Category for conversations (empty: "Conversations")' },
  { key: 'questSessionHours', env: 'QUEST_SESSION_HOURS', group: 'Quests', type: 'int', min: 1, max: 24,
    label: 'Quest event length (hours)', hint: 'used when the event is not in a voice channel' },
  { key: 'dmRoleName', env: 'DM_ROLE_NAME', group: 'Roles', type: 'text', label: 'Name of the DM role' },
  { key: 'adminRoleName', env: 'ADMIN_ROLE_NAME', group: 'Roles', type: 'text', label: 'Name of the Admin role' },
  { key: 'backupKeep', env: 'BACKUP_KEEP', group: 'Backups', type: 'int', min: 1, max: 365, label: 'Days of daily backups to keep' },
];

const CHANNEL_TYPES = new Set(['channel', 'voice', 'category']);
export const isChannel = (def) => CHANNEL_TYPES.has(def.type);

export const getSettingDef = (key) => {
  const def = SETTINGS.find((s) => s.key === key);
  if (!def) throw new GameError('Unknown setting.');
  return def;
};

// Turns what the admin typed into the value the bot uses. Throws a friendly error if it doesn't fit.
export function parseSetting(def, raw) {
  const t = raw == null ? '' : String(raw).trim();
  if (isChannel(def)) {
    if (!t) return null;
    if (!/^\d{15,25}$/.test(t)) throw new GameError('That is not a channel id.');
    return t;
  }
  if (!t) throw new GameError(`**${def.label}** can't be empty.`);
  if (def.type === 'text') return t.slice(0, 100);
  if (def.type === 'timezone') {
    try { new Intl.DateTimeFormat('en', { timeZone: t }); } catch {
      throw new GameError(`"${t}" isn't a time zone. Use a name like Europe/Madrid or America/New_York.`);
    }
    return t;
  }
  if (def.type === 'int') {
    const n = Number(t);
    if (!Number.isInteger(n) || n < def.min || n > def.max) throw new GameError(`**${def.label}** must be a whole number from ${def.min} to ${def.max}.`);
    return n;
  }
  if (def.type === 'fraction') {
    const pct = t.endsWith('%');
    const n = Number(pct ? t.slice(0, -1) : t) / (pct ? 100 : 1);
    if (!Number.isFinite(n) || n <= 0 || n > 1) throw new GameError('Write a share like 0.5 or 50%.');
    return n;
  }
  throw new Error(`Unknown setting type ${def.type}`);
}

// The .env values, remembered the first time so "use the .env value" can go back to them.
const envDefaults = new Map();

function apply(config, clock, key, value) {
  config[key] = value;
  if (clock && key === 'timezone') clock.timezone = value;
  if (clock && key === 'resetHour') clock.resetHour = value;
}

// On startup: applies the changes stored in the database on top of the .env values.
export function loadSettings(db, config, clock) {
  for (const def of SETTINGS) if (!envDefaults.has(def.key)) envDefaults.set(def.key, config[def.key]);
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    const def = SETTINGS.find((s) => s.key === row.key);
    if (!def) continue;
    try { apply(config, clock, def.key, parseSetting(def, row.value)); } catch (err) {
      console.error(`Ignoring the stored setting ${row.key}: ${err.message}`);
    }
  }
}

// Changes one setting now and for good. `raw` null = go back to the .env value.
// Returns { def, old, value, fromEnv }.
export function setSetting(db, config, clock, key, raw) {
  const def = getSettingDef(key);
  if (!envDefaults.has(key)) envDefaults.set(key, config[key]);
  const old = config[key];
  if (raw === null) {
    db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    apply(config, clock, key, envDefaults.get(key));
    return { def, old, value: config[key], fromEnv: true };
  }
  const value = parseSetting(def, raw);
  db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
    .run(key, value == null ? null : String(value));
  apply(config, clock, key, value);
  return { def, old, value, fromEnv: false };
}

// Which settings were changed from Discord (the rest come from .env).
export function changedKeys(db) {
  return new Set(db.prepare('SELECT key FROM settings').all().map((r) => r.key));
}

export function showSetting(def, value) {
  if (value == null || value === '') return '*not set*';
  if (isChannel(def)) return `<#${value}>`;
  if (def.type === 'fraction') return `${Math.round(value * 100)}%`;
  if (def.key === 'resetHour' || def.key === 'reminderHour') return `${String(value).padStart(2, '0')}:00`;
  return String(value);
}
