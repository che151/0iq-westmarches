import { ButtonBuilder, SectionBuilder, SlashCommandBuilder, StringSelectMenuBuilder } from 'discord.js';
import { dayStartsAt } from '../game/actions.js';
import { daysBetween, gameDate } from '../game/time.js';
import { formatCost, getProject, LIMITS, listProjects, STATUS_LABEL } from '../game/projects.js';
import { ButtonStyle, button, card, cid, COLORS, line, open, paginate, parseCid, progressBar, row, text, view } from '../ui/kit.js';
import { proposeProject } from './propose.js';
import { proposeCancel } from './vote-cancel.js';
import { searchModal } from './inventory.js';

export const data = new SlashCommandBuilder()
  .setName('projects')
  .setDescription('Hub buildings and upgrades: what can be proposed, what is being built')
  .addStringOption((o) => o.setName('search').setDescription('Part of a project name'))
  .addStringOption((o) => o.setName('status').setDescription('Only show projects in this state')
    .addChoices(...Object.entries(STATUS_LABEL).map(([value, name]) => ({ name, value }))));

const PAGE = 4;
const ICON = { available: '📜', voting: '🗳️', waiting_funds: '💰', building: '🏗️', built: '✅' };
const when = (iso) => `<t:${Math.floor(Date.parse(iso) / 1000)}:R>`;

export function describe(p, clock) {
  const lines = [`### ${ICON[p.status]} ${p.name}`,
    `**${STATUS_LABEL[p.status]}**` + (['available', 'voting', 'waiting_funds'].includes(p.status)
      ? ` · ${p.build_days} day${p.build_days === 1 ? '' : 's'} to build` : '')];
  if (p.description) lines.push(`*${p.description}*`);
  if (p.effects) lines.push(`**Effects:** ${p.effects}`);
  if (p.status === 'voting' && p.poll_ends_at) lines.push(`Vote closes ${when(p.poll_ends_at)}`);
  if (p.cancel_poll_ends_at) lines.push(`🗳️ A vote to cancel it closes ${when(p.cancel_poll_ends_at)}`);
  if (p.status === 'waiting_funds' && p.costs.length) {
    // each cost counts the same, however many units it asks for
    const share = p.costs.reduce((sum, c) => sum + Math.min(1, c.have / c.qty), 0) / p.costs.length;
    lines.push(`${progressBar(share, 1)} ${Math.floor(share * 100)}% funded`);
  }
  if (p.status === 'building') {
    const left = daysBetween(gameDate(new Date(), clock.timezone, clock.resetHour), p.build_finishes_on);
    const done = Math.min(p.build_days, Math.max(0, p.build_days - left));
    lines.push(`${progressBar(done, p.build_days)} ${done} of ${p.build_days} day${p.build_days === 1 ? '' : 's'} done`);
    lines.push(`Finished <t:${Math.floor(dayStartsAt(p.build_finishes_on, clock).getTime() / 1000)}:R>`);
  }
  if (p.blockedBy && p.status === 'available') lines.push(`🔒 Needs **${p.blockedBy.name}** built first`);
  if (p.costs.length && !['building', 'built'].includes(p.status)) {
    lines.push('Cost: ' + p.costs.map((c) => (c.have >= c.qty ? `~~${formatCost(c)}~~ ✓` : formatCost(c))).join(' · '));
  }
  return lines.join('\n');
}

const pollUrl = (guildId, channelId, messageId) => `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;

// The button next to each project: what a player can do with it right now.
function action(p, guildId, st) {
  const disabled = (label) => button(cid('projects', 'noop', p.id), label, ButtonStyle.Secondary, true);
  const link = (label, ch, msg) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label)
    .setURL(pollUrl(guildId ?? '@me', ch, msg));
  if (p.status === 'available') {
    return p.blockedBy ? disabled('Locked')
      : button(cid('projects', 'propose', p.id, ...st), 'Propose', ButtonStyle.Primary);
  }
  if (p.status === 'voting') return p.poll_message_id ? link('Go vote', p.poll_channel_id, p.poll_message_id) : disabled('Voting');
  if (p.status === 'waiting_funds') {
    return p.cancel_poll_message_id ? link('Cancel vote', p.cancel_poll_channel_id, p.cancel_poll_message_id)
      : button(cid('projects', 'cancel', p.id, ...st), 'Vote to cancel', ButtonStyle.Danger);
  }
  return disabled(p.status === 'building' ? 'Building' : 'Built');
}

export function projectsView(db, { clock, guildId, page = 0, status = '', query = '', notice = null } = {}) {
  const all = listProjects(db, { search: query, status: status || null });
  const p = paginate(all, page, PAGE);
  const st = [p.page, status, query];
  const sections = p.items.flatMap((proj, i) => [
    i > 0 && line(),
    new SectionBuilder().addTextDisplayComponents(text(describe(proj, clock))).setButtonAccessory(action(proj, guildId, st)),
  ]);
  const filters = [status && STATUS_LABEL[status], query && `"${query}"`].filter(Boolean).join(' · ');
  const statusMenu = new StringSelectMenuBuilder().setCustomId(cid('projects', 'status', 0, '', query))
    .setPlaceholder('Filter by status…')
    .addOptions({ label: 'All', value: '*', default: !status },
      ...Object.entries(STATUS_LABEL).map(([value, label]) => ({ label, value, default: status === value })));
  return view(
    notice && card(COLORS.green, text(notice)),
    card(COLORS.gold,
      text('## 🏛️ Hub projects\n-# ~~Crossed out~~ ✓ = the hub fund already has enough of it. ' +
        `At most ${LIMITS.polls} polls, ${LIMITS.queue} project in the queue and ${LIMITS.building} under construction.`),
      line(),
      all.length ? sections : text(query || status ? 'No projects match that.' : 'No projects yet. A DM can add them.'),
      all.length && line(),
      all.length && text(`-# Page ${p.page + 1}/${p.pages} · ${all.length} project${all.length === 1 ? '' : 's'}${filters ? ` · ${filters}` : ''}`)),
    row(statusMenu),
    row(
      button(cid('projects', 'prev', p.page - 1, status, query), '◀', ButtonStyle.Secondary, p.page === 0),
      button(cid('projects', 'next', p.page + 1, status, query), '▶', ButtonStyle.Secondary, p.page >= p.pages - 1),
      button(cid('projects', 'search'), '🔍 Search', ButtonStyle.Primary),
      (status || query) && button(cid('projects', 'clear'), '✖ Clear'),
      open('hub'),
    ),
  );
}

export async function execute(interaction, { db, clock }) {
  await interaction.reply(projectsView(db, {
    clock, guildId: interaction.guildId,
    query: interaction.options.getString('search') ?? '', status: interaction.options.getString('status') ?? '',
  }));
}

export async function handleWidget(interaction, ctx) {
  const { db, clock } = ctx;
  const [, action, a, b, c, d] = parseCid(interaction.customId, 6);
  const base = { clock, guildId: interaction.guildId };
  if (action === 'open') return interaction.reply(projectsView(db, base));
  if (action === 'search') return interaction.showModal(searchModal('projects', 'Search projects', 'Part of a project name'));
  if (action === 'searchform') {
    return interaction.update(projectsView(db, { ...base, query: interaction.fields.getTextInputValue('q').trim() }));
  }
  if (action === 'status') {
    const v = interaction.values[0];
    return interaction.update(projectsView(db, { ...base, status: v === '*' ? '' : v, query: d ?? c ?? '' }));
  }
  if (action === 'clear') return interaction.update(projectsView(db, base));
  if (action === 'propose' || action === 'cancel') {
    // a: project id; b, c, d: page, status, search to come back to
    const name = getProject(db, Number(a))?.name ?? '';
    await interaction.deferUpdate(); // posting the poll can take a moment
    const r = action === 'propose' ? await proposeProject(interaction, ctx, name) : await proposeCancel(interaction, ctx, name);
    const notice = action === 'propose' ? `🗳️ Your proposal for **${r.project.name}** is up: ${r.message.url}`
      : `🗳️ The vote to cancel **${r.project.name}** is up: ${r.message.url}`;
    return interaction.editReply(projectsView(db, { ...base, page: Number(b), status: c, query: d, notice }));
  }
  return interaction.update(projectsView(db, { ...base, page: Number(a), status: b, query: c })); // prev, next
}
