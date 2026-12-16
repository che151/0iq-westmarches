import { SlashCommandBuilder } from 'discord.js';
import { getRecipe, listRecipes, prepareCraft, startCraft } from '../game/crafting.js';
import { ButtonStyle, button, card, cid, COLORS, line, open, row, table, text, view } from '../ui/kit.js';

export const data = new SlashCommandBuilder()
  .setName('craft')
  .setDescription("Use today's action to start crafting (you're busy until it's done)")
  .addStringOption((o) => o.setName('recipe').setDescription('What to craft').setRequired(true).setAutocomplete(true));

const ts = (d, style) => `<t:${Math.floor(d.getTime() / 1000)}:${style}>`;
const makes = (r) => (r.output_qty > 1 ? `${r.output_qty} ${r.output_name}` : r.output_name);

// "Are you sure?" before the action is spent. `back` is an optional extra button.
export function confirmView(db, discordId, recipeName, clock, back = null) {
  const { recipe, readyAt } = prepareCraft(db, discordId, recipeName, { now: new Date(), ...clock });
  return view(
    card(COLORS.blue,
      text(`## 🔨 Craft ${recipe.name}?\nMakes **${makes(recipe)}**, ready ${ts(readyAt, 'R')} (${ts(readyAt, 'f')}).`),
      line(),
      text(table(recipe.inputs.map((i) => ({ ...i, left: i.have - i.qty })), [
        { key: 'name', title: 'Uses', max: 24 }, { key: 'qty', title: 'Qty', align: 'right' },
        { key: 'left', title: 'Left after', align: 'right' }])),
      recipe.requires && text(`-# Requires: ${recipe.requires}`),
      text("-# This uses today's action, and you can't act again until it's finished.")),
    row(
      button(cid('craft', 'confirm', recipe.id), 'Start crafting', ButtonStyle.Success),
      button(cid('craft', 'cancel'), 'Cancel'),
      back,
    ),
  );
}

export async function execute(interaction, { db, clock }) {
  await interaction.reply(confirmView(db, interaction.user.id, interaction.options.getString('recipe'), clock));
}

export async function handleWidget(interaction, { db, clock }) {
  const [, action, id] = interaction.customId.split(':');
  if (action === 'ask') {
    return interaction.update(confirmView(db, interaction.user.id, getRecipe(db, id).name, clock));
  }
  if (action === 'cancel') {
    return interaction.update(view(card(COLORS.stone, text('Crafting cancelled. Your action is still free.'))));
  }
  // confirm
  const r = startCraft(db, interaction.user.id, getRecipe(db, id).name, { now: new Date(), ...clock });
  await interaction.update(view(card(COLORS.green,
    text(`## 🔨 Crafting ${r.recipe.name}\n**${makes(r.recipe)}** will be ready ${ts(r.readyAt, 'R')}, on ${ts(r.readyAt, 'f')}. ` +
      "I'll send you a DM when it's done."),
    text(`-# Used ${r.recipe.inputs.map((i) => `${i.qty} ${i.name}`).join(', ')}.`)),
    row(open('status'), open('inventory'))));
}

export async function autocomplete(interaction, { db }) {
  const typed = interaction.options.getFocused().toLowerCase();
  const matches = listRecipes(db)
    .filter((r) => r.name.toLowerCase().includes(typed) || r.output_name.toLowerCase().includes(typed))
    .slice(0, 25);
  await interaction.respond(matches.map((r) => ({ name: `${r.name} (${r.days}d)`, value: r.name })));
}
