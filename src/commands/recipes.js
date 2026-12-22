import { lockedText } from '../game/unlocks.js';
import { SlashCommandBuilder, StringSelectMenuBuilder } from 'discord.js';
import { getPlayer } from '../game/players.js';
import { findRecipes, getRecipe } from '../game/crafting.js';
import { getQty } from '../game/inventory.js';
import { ButtonStyle, button, card, cid, COLORS, line, open, paginate, parseCid, row, table, text, view } from '../ui/kit.js';
import { searchModal } from './inventory.js';

export const data = new SlashCommandBuilder()
  .setName('recipes')
  .setDescription('Look up crafting recipes')
  .addStringOption((o) => o.setName('search')
    .setDescription('Recipe, result, ingredient or category (smelting, alloy, gem cutting...)'))
  .addBooleanOption((o) => o.setName('craftable').setDescription('Only show what you can make right now'));

const PAGE = 8;
const dayText = (d) => `${d} day${d === 1 ? '' : 's'}`;

// Each recipe on one line, with its ingredients indented below it. Missing ones are marked ✗.
export function recipeTable(recipes, showMarks) {
  const name = (r) => (r.name.length > 26 ? `${r.name.slice(0, 25)}…` : r.name);
  const width = Math.max(6, ...recipes.map((r) => name(r).length));
  const lines = [];
  for (const r of recipes) {
    const mark = showMarks ? (r.canCraft ? '✓ ' : r.locked ? '🔒' : '  ') : (r.locked ? '🔒' : '');
    lines.push(`${mark}${name(r).padEnd(width)}  ${String(r.days).padStart(2)}d`);
    if (r.locked) lines.push(`    (unlocks with ${r.locked.name})`);
    const missing = new Set(r.missing.map((m) => m.id));
    const needs = r.inputs.map((i) => `${i.qty} ${i.name}${showMarks && missing.has(i.id) ? ' ✗' : ''}`);
    // wrap the ingredient list so a line never gets much wider than the recipe line
    let cur = '';
    for (const n of needs) {
      if (cur && (cur.length + n.length + 2) > Math.max(width, 24)) { lines.push(`    ${cur},`); cur = n; }
      else cur = cur ? `${cur}, ${n}` : n;
    }
    lines.push(`    ${cur}`);
  }
  return '```\n' + lines.join('\n') + '\n```';
}

// state: { page, craftable, query } is carried in every button's customId
const state = (s) => [s.page, s.craftable ? 1 : 0, s.query];

export function listView(db, discordId, { page = 0, craftable = false, query = '' } = {}) {
  const player = getPlayer(db, discordId);
  const found = findRecipes(db, player?.id ?? null, query, { onlyCraftable: craftable });
  const p = paginate(found, page, PAGE);
  const s = { page: p.page, craftable, query };

  let body;
  if (!found.length) body = craftable ? "You can't craft anything right now with what you have." : `No recipes match "${query}".`;
  else {
    body = recipeTable(p.items, Boolean(player));
  }
  const filters = [craftable && 'only what you can make', query && `search: "${query}"`].filter(Boolean).join(' · ');
  const footer = found.length ? `-# Page ${p.page + 1}/${p.pages} · ${found.length} recipes${filters ? ` · ${filters}` : ''}` +
    (player ? ' · ✓ = you have everything, ✗ = missing' : '') : null;

  const pick = p.items.length ? new StringSelectMenuBuilder().setCustomId(cid('recipes', 'show', ...state(s)))
    .setPlaceholder('See a recipe…')
    .addOptions(p.items.map((r) => ({ label: r.name.slice(0, 100), value: String(r.id),
      description: `${dayText(r.days)} · ${r.inputs.map((i) => `${i.qty} ${i.name}`).join(', ')}`.slice(0, 100),
      ...(r.canCraft ? { emoji: '✅' } : {}) }))) : null;

  return view(
    card(COLORS.blue, text('## 📜 Recipes'), line(), text(body), footer && text(footer)),
    pick && row(pick),
    row(
      button(cid('recipes', 'prev', p.page - 1, s.craftable ? 1 : 0, query), '◀', ButtonStyle.Secondary, p.page === 0),
      button(cid('recipes', 'next', p.page + 1, s.craftable ? 1 : 0, query), '▶', ButtonStyle.Secondary, p.page >= p.pages - 1),
      button(cid('recipes', 'search', ...state(s)), '🔍 Search', ButtonStyle.Primary),
      player && button(cid('recipes', 'toggle', 0, craftable ? 0 : 1, query), craftable ? 'Show all' : 'Only what I can make'),
      (query || craftable) && button(cid('recipes', 'clear'), '✖ Clear'),
    ),
  );
}

function detailView(db, discordId, recipeId, s) {
  const player = getPlayer(db, discordId);
  const r = getRecipe(db, recipeId);
  const inputs = r.inputs.map((i) => ({ ...i, have: player ? getQty(db, player.id, i.id) : 0 }));
  const canCraft = player && !r.locked && inputs.every((i) => i.have >= i.qty);
  const makes = r.output_qty > 1 ? `${r.output_qty} ${r.output_name}` : r.output_name;
  return view(
    card(canCraft ? COLORS.green : COLORS.stone,
      text(`## ${r.name}\nMakes **${makes}** in ${dayText(r.days)} · ${r.category.replace('_', ' ')}`),
      line(),
      text(table(inputs.map((i) => ({ ...i, ok: i.have >= i.qty ? '✓' : '✗' })), [
        { key: 'name', title: 'Needs', max: 24 }, { key: 'qty', title: 'Qty', align: 'right' },
        ...(player ? [{ key: 'have', title: 'Have', align: 'right' }, { key: 'ok', title: '' }] : [])])),
      r.requires && text(`-# Requires: ${r.requires}`),
      r.locked && text(lockedText(r.locked))),
    row(
      button(cid('recipes', 'back', ...state(s)), '◀ Back to the list'),
      player && button(cid('craft', 'ask', r.id), '🔨 Craft this', ButtonStyle.Success, !canCraft),
      player && open('inventory'),
    ),
  );
}

export async function execute(interaction, { db }) {
  await interaction.reply(listView(db, interaction.user.id, {
    query: interaction.options.getString('search') ?? '',
    craftable: interaction.options.getBoolean('craftable') ?? false,
  }));
}

export async function handleWidget(interaction, { db }) {
  const [, action, page, craftable, query] = parseCid(interaction.customId, 5);
  const s = { page: Number(page) || 0, craftable: craftable === '1', query };
  const me = interaction.user.id;
  if (action === 'open') return interaction.reply(listView(db, me));
  if (action === 'search') {
    return interaction.showModal(searchModal('recipes', 'Search recipes', 'Recipe, result, ingredient or category'));
  }
  if (action === 'searchform') {
    return interaction.update(listView(db, me, { query: interaction.fields.getTextInputValue('q').trim() }));
  }
  if (action === 'show') return interaction.update(detailView(db, me, interaction.values[0], s));
  if (action === 'clear') return interaction.update(listView(db, me));
  return interaction.update(listView(db, me, s)); // prev, next, toggle, back
}
