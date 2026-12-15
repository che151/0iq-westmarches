import { Client, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import { clock, config, requireConfig } from './config.js';
import { openDb } from './db/index.js';
import { commands } from './commands/index.js';
import { GameError } from './game/errors.js';

requireConfig('token');
const db = openDb(config.dbPath);
const byName = new Map(commands.map((c) => [c.data.name, c]));

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, (c) => {
  console.log(`Logged in as ${c.user.tag}`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  const command = byName.get(interaction.commandName);
  if (!command) return;

  if (interaction.isAutocomplete()) {
    try { await command.autocomplete?.(interaction, { db, config, clock }); } catch (err) { console.error(err); }
    return;
  }
  if (!interaction.isChatInputCommand()) return;

  try {
    await command.execute(interaction, { db, config, clock });
  } catch (err) {
    // GameErrors are normal "you can't do that" answers; anything else is a bug.
    const isGame = err instanceof GameError;
    if (!isGame) console.error(`/${interaction.commandName} failed:`, err);
    const reply = {
      content: isGame ? err.message : 'Something went wrong on my side. Please tell a DM.',
      flags: MessageFlags.Ephemeral,
    };
    if (interaction.replied || interaction.deferred) await interaction.followUp(reply);
    else await interaction.reply(reply);
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { client.destroy(); db.close(); process.exit(0); });
}

client.login(config.token);
