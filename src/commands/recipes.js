import { SlashCommandBuilder } from 'discord.js';
import { getPlayer } from '../game/players.js';
import { findRecipes } from '../game/crafting.js';
import { PRIVATE, fitMessage } from './util.js';

export const data = new SlashCommandBuilder()
  .setName('recipes')
  .setDescription('Look up crafting recipes')
  .addStringOption((o) => o.setName('search')
    .setDescription('Recipe, result, ingredient or category (smelting, alloy, gem cutting...)'))
  .addBooleanOption((o) => o.setName('craftable').setDescription('Only show what you can make right now'));

const dayText = (d) => `${d} day${d === 1 ? '' : 's'}`;

export async function execute(interaction, { db }) {
  const search = interaction.options.getString('search') ?? '';
  const onlyCraftable = interaction.options.getBoolean('craftable') ?? false;
  const player = getPlayer(db, interaction.user.id);
  const found = findRecipes(db, player?.id ?? null, search, { onlyCraftable });
  if (!found.length) {
    await interaction.reply({ content: onlyCraftable ? "You can't craft anything right now with what you have."
      : `No recipes match "${search}".`, flags: PRIVATE });
    return;
  }
  // Long lists: names only. Short lists: full detail.
  const detailed = found.length <= 8;
  const lines = [];
  for (const r of found) {
    const mark = player ? (r.canCraft ? '✅' : '❌') : '•';
    const makes = r.output_qty > 1 ? `${r.output_qty} ${r.output_name}` : r.output_name;
    if (!detailed) { lines.push(`${mark} **${r.name}** (${dayText(r.days)})`); continue; }
    lines.push(`${mark} **${r.name}**: makes ${makes} in ${dayText(r.days)}`);
    lines.push(`   Needs: ${r.inputs.map((i) => `${i.qty} ${i.name}`).join(', ')}`);
    if (r.requires) lines.push(`   Requires: ${r.requires}`);
    if (r.missing.length) lines.push(`   Missing: ${r.missing.map((m) => `${m.qty - m.have} ${m.name}`).join(', ')}`);
  }
  const header = detailed ? '' : `${found.length} recipes. Search for one to see its ingredients.\n`;
  await interaction.reply({ content: header + fitMessage(lines, 'Narrow it down with a search.'), flags: PRIVATE });
}
