import { SlashCommandBuilder } from 'discord.js';
import { dmGive, dmTake, isCoins, searchItemNames } from '../game/inventory.js';
import { formatCoins } from '../game/money.js';
import { finishCraftNow, resetAction } from '../game/actions.js';
import { requireDm } from './util.js';

const target = (o) => o.setName('player').setDescription('Which player').setRequired(true);
const item = (o) => o.setName('item').setDescription('Item name, or "gold"').setRequired(true).setAutocomplete(true);
const amount = (o) => o.setName('amount')
  .setDescription('How many. For gold: "3 gp 5 sp", "250 cp" or just "3" for 3 gp').setRequired(true);

export const data = new SlashCommandBuilder()
  .setName('dm')
  .setDescription('DM tools')
  .addSubcommand((s) => s.setName('give').setDescription('Give a player items or gold (e.g. session loot)')
    .addUserOption(target).addStringOption(item).addStringOption(amount))
  .addSubcommand((s) => s.setName('take').setDescription('Take items or gold from a player')
    .addUserOption(target).addStringOption(item).addStringOption(amount))
  .addSubcommand((s) => s.setName('finish-craft')
    .setDescription("Finish a player's running craft right now (for testing or story reasons)")
    .addUserOption(target))
  .addSubcommand((s) => s.setName('reset-action')
    .setDescription("Undo a player's action: a gather takes the item back, a running craft refunds it")
    .addUserOption(target));

const show = (r) => (r.item.name === 'Coins' ? formatCoins(r.qty) : `${r.qty} ${r.item.name}`);
const showTotal = (r) => (r.item.name === 'Coins' ? formatCoins(r.total) : `${r.total} ${r.item.name}`);

export async function execute(interaction, { db, config, clock }) {
  requireDm(interaction, config);
  const sub = interaction.options.getSubcommand();
  const user = interaction.options.getUser('player');
  if (sub === 'finish-craft') {
    const r = finishCraftNow(db, user.id, { ...clock });
    const d = r.delivered[0];
    await interaction.reply(`${interaction.user} finished ${user}'s **${d.recipe_name}**: +${d.output_qty} ${d.output_name}.`);
    return;
  }
  if (sub === 'reset-action') {
    resetAction(db, user.id, { ...clock });
    await interaction.reply(`${interaction.user} gave ${user} back today's action.`);
    return;
  }
  const itemName = interaction.options.getString('item');
  const amt = interaction.options.getString('amount');
  const r = sub === 'give' ? dmGive(db, user.id, itemName, amt) : dmTake(db, user.id, itemName, amt);
  const verb = sub === 'give' ? `gave **${show(r)}** to` : `took **${show(r)}** from`;
  await interaction.reply(`${interaction.user} ${verb} ${user}. They now have ${showTotal(r)}.`);
}

export async function autocomplete(interaction, { db }) {
  const typed = interaction.options.getFocused();
  const names = isCoins(typed) ? ['Coins'] : searchItemNames(db, typed);
  await interaction.respond(names.map((n) => ({ name: n === 'Coins' ? 'Coins (gold)' : n, value: n })));
}
