import { SlashCommandBuilder } from 'discord.js';
import {
  checkCancelProposal, POLL_HOURS, startCancelVote, votesNeededNow,
} from '../game/projects.js';

export const data = new SlashCommandBuilder()
  .setName('vote-cancel')
  .setDescription('Ask the players to vote on cancelling the queued project (not one under construction)')
  .addStringOption((o) => o.setName('project').setDescription('Which project').setRequired(true).setAutocomplete(true));

export async function execute(interaction, ctx) {
  const { project, message } = await proposeCancel(interaction, ctx, interaction.options.getString('project'));
  await interaction.reply(`🗳️ The vote to cancel **${project.name}** is up: ${message.url}`);
}

// Posts the poll. Used by /vote-cancel and by the button in /projects.
export async function proposeCancel(interaction, { db, config, announce }, projectName) {
  const { project } = checkCancelProposal(db, interaction.user.id, projectName);
  const needed = votesNeededNow(db, { fraction: config.voteFraction, activeDays: config.activeDays });
  const content = [
    `🗳️ ${interaction.user} asks to cancel **${project.name}**, which is waiting in the queue.`,
    'Cancelling frees the queue spot for another project. Nothing has been paid yet, so the hub fund keeps everything.',
    `It needs **${needed} yes vote${needed === 1 ? '' : 's'}** from players with a character ` +
      `(counted from the players who used the bot in the last ${config.activeDays} days). ` +
      `The vote closes in ${POLL_HOURS} hours, or as soon as there are enough yes votes.`,
  ].join('\n');
  const message = await announce(interaction.channelId, {
    content,
    poll: {
      question: { text: `Cancel ${project.name}?`.slice(0, 300) },
      answers: [{ text: 'Yes', emoji: '✅' }, { text: 'No', emoji: '❌' }],
      duration: POLL_HOURS,
      allowMultiselect: false,
    },
  });
  startCancelVote(db, project.id, {
    channelId: message.channelId, messageId: message.id, endsAt: new Date(Date.now() + POLL_HOURS * 3600 * 1000),
  });
  return { project, message };
}

// Only the queued project can be cancelled by vote.
export async function autocomplete(interaction, { db }) {
  const typed = interaction.options.getFocused().toLowerCase();
  const rows = db.prepare(`SELECT name FROM hub_projects WHERE status = 'waiting_funds'
    AND cancel_poll_message_id IS NULL ORDER BY name`).all();
  await interaction.respond(rows.filter((p) => p.name.toLowerCase().includes(typed)).slice(0, 25)
    .map((p) => ({ name: p.name, value: p.name })));
}
