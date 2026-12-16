import { SlashCommandBuilder } from 'discord.js';
import { dayStartsAt } from '../game/actions.js';
import { formatCost, listProjects, STATUS_LABEL } from '../game/projects.js';
import { fitMessage, PRIVATE } from './util.js';

export const data = new SlashCommandBuilder()
  .setName('projects')
  .setDescription('Hub buildings and upgrades: what can be proposed, what is being built')
  .addStringOption((o) => o.setName('search').setDescription('Part of a project name'))
  .addStringOption((o) => o.setName('status').setDescription('Only show projects in this state')
    .addChoices(...Object.entries(STATUS_LABEL).map(([value, name]) => ({ name, value }))));

const ICON = { available: '📜', voting: '🗳️', waiting_funds: '💰', building: '🏗️', built: '✅' };

export function describe(p, clock) {
  const lines = [`${ICON[p.status]} **${p.name}** · ${STATUS_LABEL[p.status]}` +
    (p.status === 'available' ? ` · ${p.build_days} day${p.build_days === 1 ? '' : 's'} to build` : '')];
  if (p.description) lines.push(`> ${p.description}`);
  if (p.status === 'voting' && p.poll_ends_at) {
    lines.push(`  Vote closes <t:${Math.floor(Date.parse(p.poll_ends_at) / 1000)}:R>`);
  }
  if (p.cancel_poll_ends_at) {
    lines.push(`  🗳️ Vote to cancel it closes <t:${Math.floor(Date.parse(p.cancel_poll_ends_at) / 1000)}:R>`);
  }
  if (p.status === 'building') {
    lines.push(`  Finished <t:${Math.floor(dayStartsAt(p.build_finishes_on, clock).getTime() / 1000)}:R>`);
  }
  if (p.blockedBy && p.status === 'available') lines.push(`  Needs **${p.blockedBy.name}** built first`);
  if (p.costs.length && !['building', 'built'].includes(p.status)) {
    lines.push('  Cost: ' + p.costs.map((c) => `${formatCost(c)}${c.have >= c.qty ? ' ✓' : ''}`).join(', '));
  }
  return lines;
}

export async function execute(interaction, { db, clock }) {
  const search = interaction.options.getString('search') ?? '';
  const status = interaction.options.getString('status');
  const projects = listProjects(db, { search, status });
  if (!projects.length) {
    await interaction.reply({ content: search || status ? 'No projects match that.' : 'No projects yet. A DM can add them.', flags: PRIVATE });
    return;
  }
  const lines = ['🏛️ **Hub projects** (✓ = the hub fund already has enough)', ''];
  for (const p of projects) lines.push(...describe(p, clock));
  lines.push('', 'Propose one with `/propose`.');
  await interaction.reply({ content: fitMessage(lines, 'Use a search or status filter to narrow it down.'), flags: PRIVATE });
}
