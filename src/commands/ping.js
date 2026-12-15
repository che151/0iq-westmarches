import { MessageFlags, SlashCommandBuilder } from 'discord.js';

export const data = new SlashCommandBuilder()
  .setName('ping')
  .setDescription('Check that the bot is awake');

export async function execute(interaction, { db }) {
  const items = db.prepare('SELECT count(*) AS n FROM items').get().n;
  await interaction.reply({
    content: `Pong! The database is loaded with ${items} items.`,
    flags: MessageFlags.Ephemeral,
  });
}
