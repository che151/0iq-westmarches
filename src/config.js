// All settings come from environment variables (.env locally, the host's secrets in production).
const env = process.env;

export const config = {
  token: env.DISCORD_TOKEN,
  clientId: env.CLIENT_ID,
  guildId: env.GUILD_ID,
  dbPath: env.DB_PATH || './westmarches.db',
  timezone: env.TIMEZONE || 'Europe/Madrid',
  dmRoleName: env.DM_ROLE_NAME || 'DM',
};

export function requireConfig(...keys) {
  const missing = keys.filter((k) => !config[k]);
  if (missing.length) {
    throw new Error(`Missing settings: ${missing.join(', ')}. Copy .env.example to .env and fill it in.`);
  }
}
