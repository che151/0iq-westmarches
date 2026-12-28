import { Client, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import { clock, config, requireConfig } from './config.js';
import fs from 'node:fs';
import { openDb } from './db/index.js';
import { describeUpdate, loadCatalog } from './db/catalog.js';
import { dailyBackup } from './db/backup.js';
import { gameDate } from './game/time.js';
import { buildDb } from '../scripts/build-db.js';
import { commands } from './commands/index.js';
import { GameError, NotRegisteredError } from './game/errors.js';
import { joinPrompt } from './commands/register.js';
import { deliverCrafts } from './game/actions.js';
import { dueReminders } from './game/reminders.js';
import { getPlayer, touchPlayer } from './game/players.js';
import { projectTick } from './projectWatch.js';
import { makeAnnouncer } from './announce.js';
import { note } from './ui/kit.js';
import { makeReporter } from './report.js';
import { loadSettings } from './game/settings.js';
import { chatTick } from './chatRooms.js';
import { weeklyRestock } from './game/shop.js';
import { membershipSweep, questTick } from './questWatch.js';

requireConfig('token');
if (!fs.existsSync(config.dbPath)) {
  // First start (e.g. on a new host): create the database with the item catalog.
  buildDb(config.dbPath);
  console.log(`Created a new database at ${config.dbPath}`);
}
const db = openDb(config.dbPath);
const update = loadCatalog(db); // new items, recipes, places and projects that came with an update, once
if (update) console.log(`Catalog update: ${describeUpdate(update)}`);
loadSettings(db, config, clock); // changes made with /settings win over .env
const byName = new Map(commands.map((c) => [c.data.name, c]));
const STAFF_COMMANDS = new Set(['dm', 'admin', 'help', 'ping']);

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const announce = makeAnnouncer(client, config);
const report = makeReporter(client, config);
const ctx = { db, config, clock, announce, report };

// Every minute: deliver crafts whose day has come (and tell their owners by DM),
// count project polls, pay for approved projects, finish builds, and back up the database once a day.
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
      await user?.send(note(`📦 Your **${d.recipe_name}** is finished: +${d.output_qty} ${d.output_name}. ` +
        'Your daily action is free again.', 'inventory', 'status')).catch(() => {}); // they may have DMs closed
    }
  } catch (err) {
    await report('Craft delivery failed', err);
  }
  try {
    for (const r of dueReminders(db, { now: new Date(), ...clock, reminderHour: config.reminderHour })) {
      const user = await client.users.fetch(r.discord_id).catch(() => null);
      await user?.send(note("🔔 You haven't used today's action yet. " +
        (r.paused ? `Your craft **${r.paused.recipe_name}** is paused. ` : '') +
        `The day ends <t:${Math.floor(r.resetAt.getTime() / 1000)}:R>. To stop these, press 🔕 Stop reminder in 🎲 Actions.`, 'status'))
        .catch(() => {}); // they may have DMs closed
    }
  } catch (err) {
    await report('Evening reminders failed', err);
  }
  try {
    await projectTick(client, ctx);
  } catch (err) {
    await report('Project check failed (polls, funding, builds)', err);
  }
  try {
    await questTick(client, ctx);
  } catch (err) {
    await report('Quest check failed', err);
  }
  try {
    await chatTick(client, ctx);
  } catch (err) {
    await report('Conversation check failed', err);
  }
  try {
    const n = weeklyRestock(db, { now: new Date(), ...clock });
    if (n != null) console.log(`Weekly shop stock change: ${n} items`);
  } catch (err) {
    await report('The weekly shop stock change failed', err);
  }
  try {
    await membershipSweep(client, ctx);
  } catch (err) {
    await report('Daily check of who left the server failed', err);
  }
  try {
    const file = dailyBackup(db, config.backupDir, {
      date: gameDate(new Date(), clock.timezone, clock.resetHour), keep: config.backupKeep,
    });
    if (file) console.log(`Backed up the database to ${file}`);
  } catch (err) {
    await report('The daily backup failed', err);
  }
}

client.once(Events.ClientReady, (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  deliveryTick();
  setInterval(deliveryTick, 60 * 1000);
});

client.on(Events.InteractionCreate, async (interaction) => {
  // Buttons, dropdowns and forms carry "<command>:..." in their customId.
  const isWidget = interaction.isMessageComponent() || interaction.isModalSubmit();
  const name = isWidget ? interaction.customId.split(':')[0] : interaction.commandName;
  const command = byName.get(name);
  if (!command) return;

  if (interaction.isAutocomplete()) {
    try { await command.autocomplete?.(interaction, ctx); } catch (err) { console.error(err); }
    return;
  }
  if (!interaction.isChatInputCommand() && !isWidget) return;

  // Command answers are always private: only the person who used the command sees them.
  // Public messages go through `announce` instead.
  const reply = interaction.reply.bind(interaction);
  interaction.reply = (r) => {
    const opts = typeof r === 'string' ? { content: r } : r;
    return reply({ ...opts, flags: (opts.flags ?? 0) | MessageFlags.Ephemeral });
  };

  // Banned players can still read the help, but nothing else (staff tools check their own roles).
  const me = getPlayer(db, interaction.user.id);
  if (!STAFF_COMMANDS.has(name) && me?.banned_at) {
    return reply({ content: "🚫 You're banned from using the bot" + (me.ban_reason ? `: ${me.ban_reason}` : '.') +
      ' Talk to an admin if you think this is a mistake.', flags: MessageFlags.Ephemeral }).catch(() => {});
  }
  // Any command or button keeps a player active for the vote threshold.
  if (me) touchPlayer(db, interaction.user.id);

  try {
    if (isWidget) await command.handleWidget(interaction, ctx);
    else await command.execute(interaction, ctx);
  } catch (err) {
    // GameErrors are normal "you can't do that" answers; anything else is a bug.
    const isGame = err instanceof GameError;
    if (!isGame) report(`${isWidget ? `A button (${interaction.customId.split(':').slice(0, 2).join(':')})` : `/${name}`} failed for ${interaction.user.tag ?? interaction.user.id}`, err);
    const answer = err instanceof NotRegisteredError ? { ...joinPrompt(), flags: joinPrompt().flags | MessageFlags.Ephemeral } : {
      content: isGame ? err.message : 'Something went wrong on my side. Please tell a DM.',
      flags: MessageFlags.Ephemeral,
    };
    if (interaction.replied || interaction.deferred) await interaction.followUp(answer).catch(() => {});
    else await reply(answer).catch(() => {});
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { client.destroy(); db.close(); process.exit(0); });
}

client.login(config.token).catch((err) => {
  console.error(err.code === 'TokenInvalid'
    ? 'Discord refused the token. Check DISCORD_TOKEN (Developer Portal > Bot > Reset Token).'
    : `Couldn't connect to Discord: ${err.message}`);
  db.close();
  process.exit(1);
});
