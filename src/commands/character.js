import {
  ActionRowBuilder, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, open, row, text, view } from '../ui/kit.js';
import {
  addCharacter, listCharacters, removeCharacter, requirePlayer, updateCharacterSheet,
} from '../game/players.js';
import {
  addClassLevels, buildText, classesOf, clearClasses, getMyCharacter, listClasses, MAX_LEVEL, setStartLevel, setSubclass,
} from '../game/classes.js';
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
    return interaction.reply(pcView(db, getMyCharacter(db, me, c.id), `✅ Added. Now pick their level and classes.`));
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

// One PC: pick the starting level, the class of each level and the subclasses, change the sheet link, or delete it (with a confirmation).
function pcView(db, c, notice = null) {
  const select = (action, placeholder, options) => row(new StringSelectMenuBuilder().setCustomId(cid('character', action, c.id))
    .setPlaceholder(placeholder).addOptions(options.slice(0, 25)));
  const pick = (list, current) => list.map((k) => ({ label: k.name.slice(0, 100), value: String(k.id), default: k.id === current }));
  const mine = classesOf(db, c.id);
  const free = (c.level ?? 0) - c.assigned;
  const other = listClasses(db).filter((k) => !mine.some((m) => m.class_id === k.id));
  const build = buildText(c);
  return view(
    card(c.banned_at ? COLORS.red : COLORS.blue,
      text(`## 👤 ${c.name}` + (notice ? `\n${notice}` : '') + '\n' +
        `${build ? `**${build[0].toUpperCase()}${build.slice(1)}**` : '*Pick their level below.*'}\n` +
        (free > 0 ? `🆕 **${free} level${free === 1 ? '' : 's'} to put in a class.** Pick a second class to multiclass.\n` : '') +
        (c.level ? '-# Only a DM can change the level.\n' : '') +
        (c.sheet_url ? `Sheet: <${c.sheet_url}>` : 'No sheet link yet.') +
        (c.banned_at ? `\n🚫 **Banned**${c.ban_reason ? `: ${c.ban_reason}` : ''}. Only an admin can delete this PC.` : ''))),
    c.level == null && select('level', 'What level are they?', Array.from({ length: MAX_LEVEL }, (_, i) => ({ label: `Level ${i + 1}`, value: String(i + 1) }))),
    free > 0 && select('class', free === 1 ? 'Put the new level in…' : 'Put levels in…', [
      ...mine.map((m) => ({ label: `${m.name} (now ${m.level})`.slice(0, 100), value: String(m.class_id) })),
      ...other.map((k) => ({ label: k.name.slice(0, 100), value: String(k.id), description: mine.length ? 'A new class: multiclass' : undefined }))]),
    ...mine.slice(0, 8).map((m) => ({ m, list: listClasses(db, m.class_id) })).filter((x) => x.list.length)
      .map(({ m, list }) => select(`subclass${m.class_id}`, `${m.name} subclass…`, pick(list, m.subclass_id))),
    row(
      button(cid('character', 'sheet', c.id), '🔗 Sheet link', ButtonStyle.Primary),
      mine.length > 0 && button(cid('character', 'redo', c.id), '🔀 Pick the classes again'),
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
  const [, action, id, extra] = interaction.customId.split(':');
  if (action === 'open') return interaction.reply(charactersView(db, me));
  if (action === 'add') return interaction.showModal(addForm());
  if (action === 'addform') {
    const c = addCharacter(db, me, {
      name: interaction.fields.getTextInputValue('name'),
      sheetUrl: interaction.fields.getTextInputValue('sheet') || null,
    });
    const v = pcView(db, getMyCharacter(db, me, c.id), '✅ Added. Now pick their level and classes.');
    return interaction.isFromMessage?.() ? interaction.update(v) : interaction.reply(v);
  }
  const pc = () => getMyCharacter(db, me, id);
  const saved = (c) => interaction.update(pcView(db, c, '✅ Saved.'));
  if (action === 'openpc') return interaction.reply(pcView(db, pc()));
  if (action === 'level') { // a question first: it can only be set once
    const n = Number(interaction.values[0]);
    return interaction.update(view(
      card(COLORS.gold, text(`## 👤 Is ${pc().name} level ${n}?\nCheck it: after this, only a DM can change it. With several classes, this is the total.`)),
      row(button(cid('character', 'levelyes', id, n), `✅ Yes, level ${n}`, ButtonStyle.Success), button(cid('character', 'pick2', id), '◀ Back'))));
  }
  if (action === 'levelyes') return saved(setStartLevel(db, me, id, extra));
  if (action === 'class') {
    const classId = interaction.values[0];
    const free = pc().level - pc().assigned;
    if (free <= 1) return saved(addClassLevels(db, me, id, classId));
    const t = new TextInputBuilder().setCustomId('levels').setLabel(`How many of the ${free} levels?`).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(2).setValue(String(free));
    return interaction.showModal(new ModalBuilder().setCustomId(cid('character', 'classform', id, classId)).setTitle('Levels in this class')
      .addComponents(new ActionRowBuilder().addComponents(t)));
  }
  if (action === 'classform') return saved(addClassLevels(db, me, id, extra, interaction.fields.getTextInputValue('levels')));
  if (action.startsWith('subclass')) return saved(setSubclass(db, me, id, interaction.values[0]));
  if (action === 'redo') return interaction.update(pcView(db, clearClasses(db, me, id), 'Put every level in a class again, and pick the subclasses.'));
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
