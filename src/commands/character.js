import {
  ActionRowBuilder, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, open, row, text, view } from '../ui/kit.js';
import {
  addCharacter, listCharacters, removeCharacter, requirePlayer, updateCharacterSheet,
} from '../game/players.js';
import { buildText, getMyCharacter, listClasses, setBuild } from '../game/classes.js';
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
  const build = buildText(c);
  return `• **${c.name}**${build ? `, ${build}` : ''}${c.sheet_url ? `: <${c.sheet_url}>` : ' (no sheet link)'}`;
}

export async function execute(interaction, { db }) {
  const sub = interaction.options.getSubcommand();
  const me = interaction.user.id;

  if (sub === 'add') {
    const c = addCharacter(db, me, {
      name: interaction.options.getString('name'),
      sheetUrl: interaction.options.getString('sheet'),
    });
    return interaction.reply(pcView(db, getMyCharacter(db, me, c.id), `✅ Added. Now pick their class and level.`));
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

// Your characters, with a button to add one and a menu to manage each.
export function charactersView(db, discordId, notice = null) {
  const player = requirePlayer(db, discordId);
  const chars = listCharacters(db, player.id);
  const pick = chars.length ? new StringSelectMenuBuilder().setCustomId(cid('character', 'pick'))
    .setPlaceholder('Edit or delete a PC…')
    .addOptions(chars.slice(0, 25).map((c) => ({ label: `${c.banned_at ? '🚫 ' : ''}${c.name}`.slice(0, 100), value: String(c.id) }))) : null;
  return view(
    card(COLORS.blue,
      text('## 👤 Your PCs' + (notice ? `\n${notice}` : '')),
      text(chars.length ? chars.map(line).join('\n')
        : 'No characters yet. Add one to be able to propose and vote on hub projects.')),
    row(button(cid('character', 'add'), '➕ Add a character', ButtonStyle.Success), open('status')),
    pick && row(pick),
  );
}

// One PC: pick class, subclass and level, change the sheet link, or delete it (with a confirmation).
function pcView(db, c, notice = null) {
  const select = (action, placeholder, options) => row(new StringSelectMenuBuilder().setCustomId(cid('character', action, c.id))
    .setPlaceholder(placeholder).addOptions(options.slice(0, 25)));
  const pick = (list, current) => list.map((k) => ({ label: k.name.slice(0, 100), value: String(k.id), default: k.id === current }));
  const subclasses = c.class_id ? listClasses(db, c.class_id) : [];
  return view(
    card(c.banned_at ? COLORS.red : COLORS.blue,
      text(`## 👤 ${c.name}` + (notice ? `\n${notice}` : '') + '\n' +
        `${buildText(c) ? `**${buildText(c)[0].toUpperCase()}${buildText(c).slice(1)}**` : '*Pick a class and level below.*'}\n` +
        (c.sheet_url ? `Sheet: <${c.sheet_url}>` : 'No sheet link yet.') +
        (c.banned_at ? `\n🚫 **Banned**${c.ban_reason ? `: ${c.ban_reason}` : ''}. Only an admin can delete this PC.` : ''))),
    select('class', 'Class…', pick(listClasses(db), c.class_id)),
    subclasses.length > 0 && select('subclass', 'Subclass…', pick(subclasses, c.subclass_id)),
    select('level', 'Level…', Array.from({ length: 20 }, (_, i) => ({ label: `Level ${i + 1}`, value: String(i + 1), default: c.level === i + 1 }))),
    row(
      button(cid('character', 'sheet', c.id), '🔗 Sheet link', ButtonStyle.Primary),
      button(cid('character', 'del', c.id), '🗑️ Delete', ButtonStyle.Danger, Boolean(c.banned_at)),
      button(cid('character', 'back'), '◀ Back'),
    ),
  );
}

function addForm() {
  const input = (id, label, required, placeholder, max) => new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(required)
      .setPlaceholder(placeholder).setMaxLength(max));
  return new ModalBuilder().setCustomId(cid('character', 'addform')).setTitle('New character').addComponents(
    input('name', 'Name', true, 'Elra Moonwhisper', 60),
    input('sheet', 'Sheet link (optional)', false, 'https://app.roll20.net/… or dndbeyond.com/…', 300));
}

export async function handleWidget(interaction, { db }) {
  const me = interaction.user.id;
  const [, action, id] = interaction.customId.split(':');
  if (action === 'open') return interaction.reply(charactersView(db, me));
  if (action === 'add') return interaction.showModal(addForm());
  if (action === 'addform') {
    const c = addCharacter(db, me, {
      name: interaction.fields.getTextInputValue('name'),
      sheetUrl: interaction.fields.getTextInputValue('sheet') || null,
    });
    const v = pcView(db, getMyCharacter(db, me, c.id), '✅ Added. Now pick their class and level.');
    return interaction.isFromMessage?.() ? interaction.update(v) : interaction.reply(v);
  }
  if (['class', 'subclass', 'level'].includes(action)) {
    const key = { class: 'classId', subclass: 'subclassId', level: 'level' }[action];
    return interaction.update(pcView(db, setBuild(db, me, id, { [key]: Number(interaction.values[0]) }), '✅ Saved.'));
  }
  if (action === 'back') return interaction.update(charactersView(db, me));
  if (action === 'pick') return interaction.update(pcView(db, getMyCharacter(db, me, interaction.values[0])));
  if (action === 'sheet') {
    const c = getMyCharacter(db, me, id);
    const t = new TextInputBuilder().setCustomId('sheet').setLabel('Sheet link').setStyle(TextInputStyle.Short)
      .setRequired(true).setPlaceholder('https://app.roll20.net/… or dndbeyond.com/…').setMaxLength(300);
    if (c.sheet_url) t.setValue(c.sheet_url);
    return interaction.showModal(new ModalBuilder().setCustomId(cid('character', 'sheetform', c.id))
      .setTitle(`${c.name}: sheet link`.slice(0, 45)).addComponents(new ActionRowBuilder().addComponents(t)));
  }
  if (action === 'sheetform') {
    const c = getMyCharacter(db, me, id);
    const updated = updateCharacterSheet(db, me, { name: c.name, sheetUrl: interaction.fields.getTextInputValue('sheet') });
    return interaction.update(pcView(db, getMyCharacter(db, me, updated.id), '✅ Sheet link saved.'));
  }
  if (action === 'del') {
    const c = getMyCharacter(db, me, id);
    return interaction.update(view(
      card(COLORS.red, text(`## 🗑️ Delete ${c.name}?\nThis can't be undone. Their quest sign-ups go too. ` +
        'Your items and gold stay: they belong to you, not to the PC.')),
      row(button(cid('character', 'delyes', c.id), 'Delete', ButtonStyle.Danger), button(cid('character', 'pick2', c.id), 'Cancel'))));
  }
  if (action === 'pick2') return interaction.update(pcView(db, getMyCharacter(db, me, id)));
  if (action === 'delyes') {
    const c = removeCharacter(db, me, getMyCharacter(db, me, id).name);
    return interaction.update(charactersView(db, me, `🗑️ Deleted **${c.name}**.`));
  }
}
