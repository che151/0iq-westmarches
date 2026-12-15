import { SlashCommandBuilder } from 'discord.js';
import { registerPlayer } from '../game/players.js';

export const data = new SlashCommandBuilder()
  .setName('register')
  .setDescription('Join the West Marches game as a player');

export async function execute(interaction, { db }) {
  const player = registerPlayer(db, {
    discordId: interaction.user.id,
    name: interaction.member?.displayName ?? interaction.user.username,
  });
  await interaction.reply(
    `Welcome to the West Marches, ${player.name}! Add your character with \`/character add\` ` +
    'to be able to vote on hub projects.');
}
