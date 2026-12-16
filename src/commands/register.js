import { SlashCommandBuilder } from 'discord.js';
import { getPlayer, registerPlayer } from '../game/players.js';
import { ButtonStyle, button, card, cid, COLORS, open, row, text, view } from '../ui/kit.js';
import { charactersView } from './character.js';

export const data = new SlashCommandBuilder()
  .setName('register')
  .setDescription('Join the West Marches game as a player');

function welcome(player) {
  return view(card(COLORS.green,
    text(`## 👋 Welcome to the West Marches, ${player.name}!\n` +
      'Add your character next: you need one to propose and vote on hub projects. ' +
      'Your items, gold and daily action are shared by all your characters.')),
  row(button(cid('character', 'add'), '➕ Add a character', ButtonStyle.Success), open('status'), open('help')));
}

export async function execute(interaction, { db }) {
  const player = registerPlayer(db, {
    discordId: interaction.user.id,
    name: interaction.member?.displayName ?? interaction.user.username,
  });
  await interaction.reply(welcome(player));
}

export async function handleWidget(interaction, { db }) {
  const me = interaction.user.id;
  if (getPlayer(db, me)) return interaction.reply(charactersView(db, me, "You're already registered."));
  const player = registerPlayer(db, { discordId: me, name: interaction.member?.displayName ?? interaction.user.username });
  await interaction.reply(welcome(player));
}
