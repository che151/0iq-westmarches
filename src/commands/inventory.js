import {
  ActionRowBuilder, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { getInventory } from '../game/inventory.js';
import { formatCoins } from '../game/money.js';
import { ButtonStyle, button, card, cid, COLORS, line, open, paginate, parseCid, row, table, text, view } from '../ui/kit.js';

export const data = new SlashCommandBuilder()
  .setName('inventory')
  .setDescription('See your items and gold')
  .addStringOption((o) => o.setName('search')
    .setDescription('A type (herb, ore, gem, ingot...) or part of an item name'));

const PAGE = 15;

// The whole inventory screen for one page and one search (a type or part of a name).
export function inventoryView(db, discordId, { page = 0, query = '' } = {}) {
  const all = getInventory(db, discordId).items;
  const { coins, items, matchedType } = getInventory(db, discordId, query);
  const p = paginate(items, page, PAGE);

  let body;
  if (!all.length) body = 'No items yet. Go `/gather` something!';
  else if (!items.length) body = `Nothing matching "${query}".`;
  else {
    const cols = [{ key: 'name', title: 'Item', max: 24 }, { key: 'qty', title: 'Qty', align: 'right' }];
    if (!matchedType) cols.push({ key: 'category', title: 'Type', max: 12 });
    body = table(p.items, cols);
  }
  const showing = matchedType ? `type: ${matchedType}` : query ? `search: "${query}"` : 'everything';
  const footer = items.length
    ? `-# Page ${p.page + 1}/${p.pages} · ${items.length} kind${items.length === 1 ? '' : 's'} of item · ${showing}`
    : null;

  // Type dropdown: only types the player actually has
  const counts = new Map();
  for (const i of all) counts.set(i.category, (counts.get(i.category) ?? 0) + i.qty);
  const types = [...counts].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 24);
  const typeMenu = all.length ? new StringSelectMenuBuilder().setCustomId(cid('inventory', 'type'))
    .setPlaceholder('Filter by type…')
    .addOptions({ label: 'All types', value: '*', default: !query },
      ...types.map(([t, n]) => ({ label: `${t} (${n})`, value: t, default: matchedType === t }))) : null;

  const q = query;
  return view(
    card(COLORS.gold,
      text(`## 🎒 Your inventory\n💰 **Gold:** ${formatCoins(coins)}`),
      line(),
      text(body),
      footer && text(footer)),
    typeMenu && row(typeMenu),
    row(
      button(cid('inventory', 'prev', p.page - 1, q), '◀', ButtonStyle.Secondary, p.page === 0),
      button(cid('inventory', 'next', p.page + 1, q), '▶', ButtonStyle.Secondary, p.page >= p.pages - 1),
      button(cid('inventory', 'search'), '🔍 Search', ButtonStyle.Primary),
      query && button(cid('inventory', 'clear'), '✖ Clear'),
    ),
    row(button(cid('craft', 'open'), '🔨 Craft', ButtonStyle.Success), open('recipes'), open('shop'), open('trade')),
  );
}

export async function execute(interaction, { db }) {
  await interaction.reply(inventoryView(db, interaction.user.id, { query: interaction.options.getString('search') ?? '' }));
}

export function searchModal(command, title, placeholder) {
  return new ModalBuilder().setCustomId(cid(command, 'searchform')).setTitle(title).addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('q').setLabel('Search')
      .setPlaceholder(placeholder).setStyle(TextInputStyle.Short).setMaxLength(40).setRequired(false)));
}

export async function handleWidget(interaction, { db }) {
  const [, action, page, query] = parseCid(interaction.customId, 4);
  const me = interaction.user.id;
  if (action === 'open') return interaction.reply(inventoryView(db, me));
  if (action === 'search') return interaction.showModal(searchModal('inventory', 'Search your inventory', 'A type (ore, gem…) or part of a name'));
  if (action === 'searchform') {
    return interaction.update(inventoryView(db, me, { query: interaction.fields.getTextInputValue('q').trim() }));
  }
  if (action === 'type') {
    const v = interaction.values[0];
    return interaction.update(inventoryView(db, me, { query: v === '*' ? '' : v }));
  }
  if (action === 'clear') return interaction.update(inventoryView(db, me));
  return interaction.update(inventoryView(db, me, { page: Number(page), query }));
}
