import { SlashCommandBuilder } from 'discord.js';
import {
  checkProposal, formatCost, getCosts, missingPrerequisite, POLL_HOURS, startVote, votesNeededNow,
} from '../game/projects.js';

export const data = new SlashCommandBuilder()
  .setName('propose')
  .setDescription('Ask the other players to vote on building a hub project')
  .addStringOption((o) => o.setName('project').setDescription('Which building or upgrade').setRequired(true).setAutocomplete(true));

export async function execute(interaction, ctx) {
  const { project, message } = await proposeProject(interaction, ctx, interaction.options.getString('project'));
  await interaction.reply(`🗳️ Your proposal for **${project.name}** is up: ${message.url}`);
}

// Posts the poll. Used by /propose and by the Propose button in /projects.
export async function proposeProject(interaction, { db, config, announce }, projectName) {
  const { player, project } = checkProposal(db, interaction.user.id, projectName);
  const costs = getCosts(db, project.id);
  const needed = votesNeededNow(db, { fraction: config.voteFraction, activeDays: config.activeDays });
  const content = [
    `🗳️ ${interaction.user} proposes building **${project.name}**.`,
    project.description ? `> ${project.description}` : null,
    costs.length ? `Cost: ${costs.map(formatCost).join(', ')} from the hub fund.` : 'No cost.',
    `Takes ${project.build_days} day${project.build_days === 1 ? '' : 's'} to build.`,
    `It needs **${needed} yes vote${needed === 1 ? '' : 's'}** from players with a character ` +
      `(counted from the players who used the bot in the last ${config.activeDays} days). ` +
      `The vote closes in ${POLL_HOURS} hours, or as soon as there are enough yes votes.`,
  ].filter(Boolean).join('\n');

  const message = await announce(interaction.channelId, {
    content,
    poll: {
      question: { text: `Build ${project.name}?`.slice(0, 300) },
      answers: [{ text: 'Yes', emoji: '✅' }, { text: 'No', emoji: '❌' }],
      duration: POLL_HOURS,
      allowMultiselect: false,
    },
  });
  startVote(db, project.id, {
    playerId: player.id, channelId: message.channelId, messageId: message.id,
    endsAt: new Date(Date.now() + POLL_HOURS * 3600 * 1000),
  });
  return { project, message };
}

// Only projects that can be proposed right now.
export async function autocomplete(interaction, { db }) {
  const typed = interaction.options.getFocused().toLowerCase();
  const rows = db.prepare("SELECT * FROM hub_projects WHERE status = 'available' ORDER BY building IS NULL, building, level, name").all();
  await interaction.respond(rows
    .filter((p) => p.name.toLowerCase().includes(typed) && !missingPrerequisite(db, p))
    .slice(0, 25)
    .map((p) => ({ name: p.name, value: p.name })));
}
