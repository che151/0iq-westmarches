import { SlashCommandBuilder } from 'discord.js';
import { listRecipes, startCraft } from '../game/crafting.js';

export const data = new SlashCommandBuilder()
  .setName('craft')
  .setDescription("Use today's action to start crafting (you're busy until it's done)")
  .addStringOption((o) => o.setName('recipe').setDescription('What to craft').setRequired(true).setAutocomplete(true));

export async function execute(interaction, { db, clock }) {
  const r = startCraft(db, interaction.user.id, interaction.options.getString('recipe'), { now: new Date(), ...clock });
  const ts = Math.floor(r.readyAt.getTime() / 1000);
  const makes = r.recipe.output_qty > 1 ? `${r.recipe.output_qty} ${r.recipe.output_name}` : r.recipe.output_name;
  const used = r.recipe.inputs.map((i) => `${i.qty} ${i.name}`).join(', ');
  await interaction.reply({
    content: `🔨 ${interaction.user} started **${r.recipe.name}** (used ${used}). ` +
      `**${makes}** will be ready <t:${ts}:R>, on <t:${ts}:f>.` +
      (r.recipe.requires ? `\n-# Requires: ${r.recipe.requires}` : ''),
    allowedMentions: { users: [] },
  });
}

export async function autocomplete(interaction, { db }) {
  const typed = interaction.options.getFocused().toLowerCase();
  const matches = listRecipes(db)
    .filter((r) => r.name.toLowerCase().includes(typed) || r.output_name.toLowerCase().includes(typed))
    .slice(0, 25);
  await interaction.respond(matches.map((r) => ({ name: `${r.name} (${r.days}d)`, value: r.name })));
}
