import { SlashCommandBuilder, StringSelectMenuBuilder } from 'discord.js';
import { assertNoPausedCraft, findRecipes, getRecipe, listRecipes, prepareCraft, startCraft } from '../game/crafting.js';
import { assertCanAct, getStatus } from '../game/actions.js';
import { ButtonStyle, button, card, cid, COLORS, line, open, paginate, row, table, text, view } from '../ui/kit.js';
import { recipeTable } from './recipes.js';

export const data = new SlashCommandBuilder()
  .setName('craft')
  .setDescription("Use today's action to start crafting (you're busy until it's done)")
  .addStringOption((o) => o.setName('recipe').setDescription('What to craft (leave empty to pick from what you can make)')
    .setAutocomplete(true));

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
      text("-# This uses today's action, and you can't act again until it's finished, unless you pause or cancel it.")),
    row(
      button(cid('craft', 'confirm', recipe.id), 'Start crafting', ButtonStyle.Success),
      button(cid('craft', 'cancel'), 'Cancel'),
      back,
    ),
  );
}

const PAGE = 8;

// The picker: only the recipes the player has every ingredient for, listed like in 📜 Recipes.
export function pickView(db, discordId, clock, page = 0) {
  const status = getStatus(db, discordId, { now: new Date(), ...clock });
  assertCanAct(status); // busy or already acted today: say so right away
  assertNoPausedCraft(status);
  const found = findRecipes(db, status.player.id, '', { onlyCraftable: true });
  if (!found.length) {
    return view(card(COLORS.stone, text("## 🔨 Craft\nYou don't have the materials for any recipe yet. " +
      'Gather some, or check 📜 Recipes to see what each one needs.')), row(open('recipes'), open('inventory')));
  }
  const p = paginate(found, page, PAGE);
  const pick = new StringSelectMenuBuilder().setCustomId(cid('craft', 'pick', p.page)).setPlaceholder('What do you want to craft?')
    .addOptions(p.items.map((r) => ({ label: r.name.slice(0, 100), value: String(r.id),
      description: `${r.days} day${r.days === 1 ? '' : 's'} · ${r.inputs.map((i) => `${i.qty} ${i.name}`).join(', ')}`.slice(0, 100) })));
  return view(
    card(COLORS.blue, text('## 🔨 Craft\nYou have everything for these. Pick one to see what it uses before you start.'),
      line(), text(recipeTable(p.items, false)),
      text(`-# ${found.length} recipe${found.length === 1 ? '' : 's'} you can make` + (p.pages > 1 ? ` · page ${p.page + 1}/${p.pages}` : ''))),
    row(pick),
    row(
      p.pages > 1 && button(cid('craft', 'list', p.page - 1), '◀', ButtonStyle.Secondary, p.page === 0),
      p.pages > 1 && button(cid('craft', 'list', p.page + 1), '▶', ButtonStyle.Secondary, p.page >= p.pages - 1),
      open('recipes'), open('inventory'),
    ),
  );
}

export async function execute(interaction, { db, clock }) {
  const recipe = interaction.options.getString('recipe');
  await interaction.reply(recipe ? confirmView(db, interaction.user.id, recipe, clock) : pickView(db, interaction.user.id, clock));
}

export async function handleWidget(interaction, { db, clock }) {
  const [, action, id] = interaction.customId.split(':');
  const me = interaction.user.id;
  if (action === 'open') return interaction.reply(pickView(db, me, clock));
  if (action === 'list') return interaction.update(pickView(db, me, clock, Number(id) || 0));
  if (action === 'pick') {
    return interaction.update(confirmView(db, me, getRecipe(db, interaction.values[0]).name, clock,
      button(cid('craft', 'list', id), '◀ Back')));
  }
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
