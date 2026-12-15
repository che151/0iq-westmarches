import { SlashCommandBuilder } from 'discord.js';
import {
  addCharacter, listCharacters, removeCharacter, requirePlayer, updateCharacterSheet,
} from '../game/players.js';
import { PRIVATE } from './util.js';

export const data = new SlashCommandBuilder()
  .setName('character')
  .setDescription('Manage your characters')
  .addSubcommand((s) => s.setName('add').setDescription('Add a character')
    .addStringOption((o) => o.setName('name').setDescription('Character name').setRequired(true).setMaxLength(60))
    .addStringOption((o) => o.setName('sheet').setDescription('Link to the Roll20 or D&D Beyond sheet')))
  .addSubcommand((s) => s.setName('sheet').setDescription("Set or change a character's sheet link")
    .addStringOption((o) => o.setName('name').setDescription('Character name').setRequired(true))
    .addStringOption((o) => o.setName('sheet').setDescription('Link to the sheet').setRequired(true)))
  .addSubcommand((s) => s.setName('list').setDescription("List your characters, or another player's")
    .addUserOption((o) => o.setName('player').setDescription('Whose characters (default: yours)')))
  .addSubcommand((s) => s.setName('remove').setDescription('Remove a character')
    .addStringOption((o) => o.setName('name').setDescription('Character name').setRequired(true)));

function line(c) {
  return c.sheet_url ? `• **${c.name}**: <${c.sheet_url}>` : `• **${c.name}** (no sheet link)`;
}

export async function execute(interaction, { db }) {
  const sub = interaction.options.getSubcommand();
  const me = interaction.user.id;

  if (sub === 'add') {
    const c = addCharacter(db, me, {
      name: interaction.options.getString('name'),
      sheetUrl: interaction.options.getString('sheet'),
    });
    return interaction.reply(`Added **${c.name}**.${c.sheet_url ? ` Sheet: <${c.sheet_url}>` : ''}`);
  }
  if (sub === 'sheet') {
    const c = updateCharacterSheet(db, me, {
      name: interaction.options.getString('name'),
      sheetUrl: interaction.options.getString('sheet'),
    });
    return interaction.reply({ content: `Updated **${c.name}**'s sheet: <${c.sheet_url}>`, flags: PRIVATE });
  }
  if (sub === 'remove') {
    const c = removeCharacter(db, me, interaction.options.getString('name'));
    return interaction.reply({ content: `Removed **${c.name}**.`, flags: PRIVATE });
  }
  // list
  const user = interaction.options.getUser('player') ?? interaction.user;
  const player = requirePlayer(db, user.id, user.id === me ? 'You' : user.displayName ?? user.username);
  const chars = listCharacters(db, player.id);
  const whose = user.id === me ? 'You have' : `${player.name} has`;
  return interaction.reply({
    content: chars.length
      ? `${whose} ${chars.length} character${chars.length === 1 ? '' : 's'}:\n${chars.map(line).join('\n')}`
      : `${whose} no characters yet.${user.id === me ? ' Add one with `/character add`.' : ''}`,
    flags: PRIVATE,
  });
}
