import { SlashCommandBuilder } from 'discord.js';
import { getHub, topContributors } from '../game/hub.js';
import { formatCoins } from '../game/money.js';
import { fitMessage } from './util.js';

export const data = new SlashCommandBuilder()
  .setName('hub')
  .setDescription("See the hub's common fund")
  .addStringOption((o) => o.setName('search').setDescription('A type (stone, ore, ingot...) or part of an item name'));

export async function execute(interaction, { db }) {
  const search = interaction.options.getString('search') ?? '';
  const { coins, items, matchedType } = getHub(db, search);
  const lines = ['🏛️ **Hub fund**', `💰 **Gold:** ${formatCoins(coins)}`];
  if (!items.length) {
    lines.push(search ? `No items matching "${search}".` : 'No items yet. Add some with `/contribute`.');
  } else {
    if (search) lines.push(matchedType ? `Showing **${matchedType}** items:` : `Items matching "${search}":`);
    let lastType = null;
    for (const item of items) {
      if (!matchedType && item.category !== lastType) { lines.push(`**${item.category}**`); lastType = item.category; }
      lines.push(`• ${item.name} ×${item.qty}`);
    }
  }
  const top = topContributors(db);
  if (top.length && !search) {
    lines.push('', '🏅 **Top contributors**');
    top.forEach((r, i) => {
      const parts = [r.coins ? formatCoins(r.coins) : null, r.items ? `${r.items} item${r.items === 1 ? '' : 's'}` : null];
      lines.push(`${i + 1}. <@${r.discord_id}>: ${parts.filter(Boolean).join(' + ')}`);
    });
  }
  await interaction.reply({
    content: fitMessage(lines, 'Use a search to narrow it down.'),
    allowedMentions: { parse: [] }, // show the @names without pinging anyone
  });
}
