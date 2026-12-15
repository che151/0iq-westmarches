// Registers the slash commands on your server. Run it again whenever commands change.
import { REST, Routes } from 'discord.js';
import { config, requireConfig } from '../src/config.js';
import { commands } from '../src/commands/index.js';

requireConfig('token', 'clientId', 'guildId');
const body = commands.map((c) => c.data.toJSON());
const rest = new REST().setToken(config.token);
try {
  await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), { body });
} catch (err) {
  if (err.code === 50001) {
    console.error(`Discord says "Missing Access": the bot isn't in server ${config.guildId}, or was invited
without the applications.commands scope. Invite it with this link, then run this again:
https://discord.com/oauth2/authorize?client_id=${config.clientId}&scope=bot%20applications.commands&permissions=562949953489920
Also check GUILD_ID is the server's ID (right-click the server icon > Copy Server ID), not a channel's.`);
    process.exit(1);
  }
  if (err.code === 50035 || err.status === 401) {
    console.error('Discord rejected the request. Check DISCORD_TOKEN and CLIENT_ID in .env.');
    process.exit(1);
  }
  throw err;
}
console.log(`Registered ${body.length} command(s): ${body.map((c) => '/' + c.name).join(', ')}`);
