import { SlashCommandBuilder } from 'discord.js';
import { isAdmin, isDm } from './util.js';
import { card, COLORS, line, text, view } from '../ui/kit.js';

export const data = new SlashCommandBuilder()
  .setName('help')
  .setDescription('What the bot does and its commands');

const PLAYER = [
  ['Getting started', [
    ['/register', 'join the game'],
    ['/character add', 'add a PC with level and classes (needed to vote, propose and join quests)'],
  ]],
  ['Your daily action (resets at {reset})', [
    ['/gather', 'forage or mine: pick a place, roll a d100 and keep what you find'],
    ['/craft', 'pick from what you can make and start it; you are busy until it is finished'],
    ['/status', 'is your action free; pause or cancel your craft, see your history, turn on the evening reminder'],
  ]],
  ['Your stuff', [
    ['/inventory', 'your items and gold (search by name or type)'],
    ['/recipes', 'what you can make with what you have'],
    ['/shop', 'buy and sell for gold (free, no action used)'],
    ['/chat', 'your conversations in character: haggle or ask for help in 🏪 Shop, or answer an invitation'],
    ['/trade', 'swap items and gold with another player, or give a gift (free)'],
  ]],
  ['The hub', [
    ['/hub', "the common fund and its top contributors"],
    ['/contribute', 'give items or gold to the fund (free, no action used)'],
    ['/projects', 'buildings and upgrades, their cost and status'],
    ['/propose', 'start a vote to build a project'],
    ['/vote-cancel', 'start a vote to cancel the project waiting in the queue'],
  ]],
];

const DM = [
  ['/admin', 'the staff menu: every DM tool below behind buttons (admins also get the admin tools)'],
  ['/quest new', 'write a quest step by step and post it; players sign up with a button'],
  ['/quest list · mine', 'every quest on now, or yours: edit, sign-ups, co-DMs, rewards, 🏁 played (loot, level up), cancel'],
  ['/dm player', "a player's card: inventory, PCs and today's action, with buttons to give, take, undo or finish"],
  ['/dm level-up', 'a PC goes up a level and its player gets a message'],
  ['/dm give · take', 'items or gold, e.g. loot (leave the item empty to pick several)'],
  ['/admin → 📒 Staff log', 'what DMs did, with filters and ↩️ Undo (DMs see their own and their players\')'],
  ['/admin → 📦 Items', 'find, create or edit items: prices, origin, which project unlocks them'],
  ['/admin → 💬 Conversations', 'shop requests to take, and ✉️ letters or telepathy to players, each in a private channel'],
  ['/admin → 🏪 Shops', 'what shops sell, their stock and weekly restock, and price changes by type, place or shop'],
  ['/admin → 🤝 Trade', 'offer a player anything for anything, with or without a shop'],
  ['/admin → ✨ Discoveries', 'say what players found with a 100 while gathering'],
  ['/admin → 🌿 Gathering', 'the places to forage and mine, their d100 tables, and which project opens them'],
  ['/admin → ➕ New / ✏️ Edit project', 'hub buildings and upgrades: effects, costs, and which project unlocks them'],
  ['/dm contributions', 'the last 10 hub contributions (filter by player) to revert one made by mistake'],
  ['/dm reset-action · finish-craft', "undo a player's action, or finish their craft now"],
  ['/dm project approve · cancel · finish', 'skip a vote, stop a project (a build refunds the hub), finish a build now'],
];

const ADMIN = [
  ['/dm panel', 'post the welcome panel with buttons in this channel'],
  ['/dm project form', 'create or edit a project in a form, then 💰 Set costs picks the items'],
  ['/dm project add · edit · cost · remove', 'the same, one field at a time'],
  ['/dm player (admin buttons)', 'rename a player, ban or unban them, ban or delete one of their PCs'],
  ['/admin → 📌 Post staff panel', 'post the staff menu in this channel (pin it in a DM-only channel)'],
  ['/settings', 'change channels, reset hour, vote share, active days, role names… right away, no restart'],
  ['/admin → 🌍 Game-wide', 'extra actions for everyone, or a pause of the daily action'],
  ['/admin → 💾 Send me a backup', 'a fresh copy of the database as a file, only to you'],
  ['/admin → 🗺️ World', 'continents and the places in them, and the DM who runs each'],
  ['/admin → 🏦 Hub fund', 'add items or gold to the hub fund, or take them out'],
  ['/admin → 🛠️ SQL', 'run SQL on the database (changes ask for confirmation and make a backup first)'],
];

// A card instead of plain text: plain messages max out at 2000 characters, a card holds 4000.
export function helpView({ dm = false, admin = false, resetHour = 7 } = {}) {
  const reset = `${String(resetHour).padStart(2, '0')}:00`;
  const list = (cmds) => cmds.map(([c, d]) => `\`${c}\` ${d}`).join('\n');
  const player = PLAYER.map(([title, cmds]) => `**${title.replace('{reset}', reset)}**\n${list(cmds)}`).join('\n\n');
  return view(card(COLORS.blue,
    text('## ❓ Help\n**West Marches bot**: one downtime action a day, your own inventory, and a shared hub you build together.\n' +
      "-# Everything below also works from the buttons on the bot's panel."),
    line(),
    text(player),
    dm && line(), dm && text(`**🛡️ DM tools**\n${list(DM)}`),
    admin && line(), admin && text(`**👑 Admin tools**\n${list(ADMIN)}`)));
}

const helpFor = (interaction, config) => helpView({
  dm: isDm(interaction, config), admin: isAdmin(interaction, config), resetHour: config.resetHour ?? 7 });

export async function execute(interaction, { config }) {
  await interaction.reply(helpFor(interaction, config));
}

export async function handleWidget(interaction, { config }) {
  await interaction.reply(helpFor(interaction, config));
}
