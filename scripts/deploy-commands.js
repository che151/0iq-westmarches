// Registers the slash commands on your server. Run it again whenever commands change.
import { REST, Routes } from 'discord.js';
import { config, requireConfig } from '../src/config.js';
import { commands } from '../src/commands/index.js';

requireConfig('token', 'clientId', 'guildId');
const body = commands.map((c) => c.data.toJSON());
const rest = new REST().setToken(config.token);
await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), { body });
console.log(`Registered ${body.length} command(s): ${body.map((c) => '/' + c.name).join(', ')}`);
