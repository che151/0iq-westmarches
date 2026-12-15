import { SlashCommandBuilder } from 'discord.js';
import { getInventory } from '../game/inventory.js';
import { formatCoins } from '../game/money.js';
import { PRIVATE, fitMessage } from './util.js';

export const data = new SlashCommandBuilder()
  .setName('inventory')
  .setDescription('See your items and gold')
  .addStringOption((o) => o.setName('search')
    .setDescription('A type (herb, ore, gem, ingot...) or part of an item name'));

export async function execute(interaction, { db }) {
  const search = interaction.options.getString('search') ?? '';
  const { coins, items, matchedType } = getInventory(db, interaction.user.id, search);

  const lines = [`💰 **Gold:** ${formatCoins(coins)}`];
  if (!items.length) {
    lines.push(search ? `No items matching "${search}".` : 'No items yet.');
  } else {
    if (search) lines.push(matchedType ? `Showing your **${matchedType}** items:` : `Items matching "${search}":`);
    let lastType = null;
    for (const item of items) {
      if (!matchedType && item.category !== lastType) {
        lines.push(`**${item.category}**`);
        lastType = item.category;
      }
      lines.push(`• ${item.name} ×${item.qty}`);
    }
  }
  await interaction.reply({ content: fitMessage(lines, 'Use a search to narrow it down.'), flags: PRIVATE });
}
