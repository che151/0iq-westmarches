import { Client, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import { clock, config, requireConfig } from './config.js';
import { openDb } from './db/index.js';
import { commands } from './commands/index.js';
import { GameError } from './game/errors.js';
import { deliverCrafts } from './game/actions.js';
import { projectTick } from './projectWatch.js';
import { makeAnnouncer } from './announce.js';

requireConfig('token');
const db = openDb(config.dbPath);
const byName = new Map(commands.map((c) => [c.data.name, c]));

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const announce = makeAnnouncer(client, config);
const ctx = { db, config, clock, announce };

// Every minute: deliver crafts whose day has come (and tell their owners by DM),
// count project polls, pay for approved projects and finish builds.
let ticking = false;
async function deliveryTick() {
  if (ticking) return; // the last one is still running
  ticking = true;
  try { await tick(); } finally { ticking = false; }
}

async function tick() {
  try {
    for (const d of deliverCrafts(db, { now: new Date(), ...clock })) {
      const user = await client.users.fetch(d.discord_id).catch(() => null);
      await user?.send(`📦 Your **${d.recipe_name}** is finished: +${d.output_qty} ${d.output_name}. ` +
        'Your daily action is free again.').catch(() => {}); // they may have DMs closed
    }
  } catch (err) {
    console.error('Craft delivery failed:', err);
  }
  try {
    await projectTick(client, ctx);
  } catch (err) {
    console.error('Project check failed:', err);
  }
}

client.once(Events.ClientReady, (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  deliveryTick();
  setInterval(deliveryTick, 60 * 1000);
});

client.on(Events.InteractionCreate, async (interaction) => {
  const command = byName.get(interaction.commandName);
  if (!command) return;

  if (interaction.isAutocomplete()) {
    try { await command.autocomplete?.(interaction, ctx); } catch (err) { console.error(err); }
    return;
  }
  if (!interaction.isChatInputCommand()) return;

  // Command answers are always private: only the person who used the command sees them.
  // Public messages go through `announce` instead.
  const reply = interaction.reply.bind(interaction);
  interaction.reply = (r) => reply({ ...(typeof r === 'string' ? { content: r } : r), flags: MessageFlags.Ephemeral });

  try {
    await command.execute(interaction, ctx);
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
