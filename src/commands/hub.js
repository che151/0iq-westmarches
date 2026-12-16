import { SlashCommandBuilder } from 'discord.js';
import { getHub, topContributors } from '../game/hub.js';
import { formatCoins } from '../game/money.js';
import { ButtonStyle, button, card, cid, COLORS, line, open, paginate, parseCid, row, table, text, view } from '../ui/kit.js';
import { searchModal } from './inventory.js';

export const data = new SlashCommandBuilder()
  .setName('hub')
  .setDescription("See the hub's common fund")
  .addStringOption((o) => o.setName('search').setDescription('A type (stone, ore, ingot...) or part of an item name'));

const PAGE = 15;

export function hubView(db, { page = 0, query = '' } = {}) {
  const { coins, items, matchedType } = getHub(db, query);
  const p = paginate(items, page, PAGE);
  const cols = [{ key: 'name', title: 'Item', max: 24 }, { key: 'qty', title: 'Qty', align: 'right' }];
  if (!matchedType) cols.push({ key: 'category', title: 'Type', max: 12 });
  const body = items.length ? table(p.items, cols)
    : query ? `Nothing matching "${query}".` : 'No items yet. Add some with `/contribute`.';
  const top = query ? [] : topContributors(db);
  const medals = ['🥇', '🥈', '🥉', '4.', '5.'];
  return view(
    card(COLORS.gold,
      text(`## 🏦 Hub fund\n💰 **Gold:** ${formatCoins(coins)}`),
      line(),
      text(body),
      items.length && text(`-# Page ${p.page + 1}/${p.pages} · ${items.length} kind${items.length === 1 ? '' : 's'} of item` +
        (matchedType ? ` · type: ${matchedType}` : query ? ` · search: "${query}"` : '')),
      top.length && line(),
      top.length && text('**🏅 Top contributors**\n' + top.map((r, i) => {
        const parts = [r.coins ? formatCoins(r.coins) : null, r.items ? `${r.items} item${r.items === 1 ? '' : 's'}` : null];
        return `${medals[i]} <@${r.discord_id}>: ${parts.filter(Boolean).join(' + ')}`;
      }).join('\n'))),
    row(
      button(cid('hub', 'prev', p.page - 1, query), '◀', ButtonStyle.Secondary, p.page === 0),
      button(cid('hub', 'next', p.page + 1, query), '▶', ButtonStyle.Secondary, p.page >= p.pages - 1),
      button(cid('hub', 'search'), '🔍 Search', ButtonStyle.Primary),
      query && button(cid('hub', 'clear'), '✖ Clear'),
    ),
    row(button(cid('contribute', 'open'), '🤝 Contribute', ButtonStyle.Success), open('projects')),
  );
}

export async function execute(interaction, { db }) {
  await interaction.reply(hubView(db, { query: interaction.options.getString('search') ?? '' }));
}

export async function handleWidget(interaction, { db }) {
  const [, action, page, query] = parseCid(interaction.customId, 4);
  if (action === 'open') return interaction.reply(hubView(db));
  if (action === 'search') return interaction.showModal(searchModal('hub', 'Search the hub fund', 'A type (stone, ingot…) or part of a name'));
  if (action === 'searchform') return interaction.update(hubView(db, { query: interaction.fields.getTextInputValue('q').trim() }));
  if (action === 'clear') return interaction.update(hubView(db));
  return interaction.update(hubView(db, { page: Number(page), query }));
}
