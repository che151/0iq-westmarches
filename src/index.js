import { Client, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import { config, requireConfig } from './config.js';
import { openDb } from './db/index.js';
import { commands } from './commands/index.js';

requireConfig('token');
const db = openDb(config.dbPath);
const byName = new Map(commands.map((c) => [c.data.name, c]));

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, (c) => {
  console.log(`Logged in as ${c.user.tag}`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  const command = byName.get(interaction.commandName);
  if (!command) return;
  try {
    await command.execute(interaction, { db, config });
  } catch (err) {
    console.error(`/${interaction.commandName} failed:`, err);
    const reply = { content: 'Something went wrong. A DM has been told.', flags: MessageFlags.Ephemeral };
    if (interaction.replied || interaction.deferred) await interaction.followUp(reply);
    else await interaction.reply(reply);
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { client.destroy(); db.close(); process.exit(0); });
}

client.login(config.token);
