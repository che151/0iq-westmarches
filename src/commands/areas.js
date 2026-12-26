// The gathering screen (DMs and admins): the places to forage, mine…, their d100 tables, and which
// hub project opens them. Widgets: "admin:g:<action>:<arg>" (routed here from admin.js).
import {
  ActionRowBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, line, row, table, text, view } from '../ui/kit.js';
import {
  addActivity, addArea, areaLocation, deleteArea, getActivity, getArea, getAreaRolls, listActivities, listAreas,
  setAreaLocation, setTable, setTableLine, tableText, updateArea,
} from '../game/gather.js';
import { setUnlockedBy } from '../game/catalog.js';
import { listLocations } from '../game/world.js';
import { STATUS_LABEL } from '../game/projects.js';
import { GameError } from '../game/errors.js';
import { logAction } from '../game/staff.js';
import { projectOptions } from './items.js';
import { requireDm } from './util.js';

const g = (action, arg, extra) => cid('admin', 'g', action, ...[arg, extra].filter((x) => x != null));
const toHome = () => button(g('home'), '◀ Gathering');
const toMenu = () => button(cid('admin', 'menu'), '◀ Menu');
const RARITY = { common: 'C', uncommon: 'U', rare: 'R', 'very rare': 'VR', legendary: 'L' };
const range = (a, b) => (a === b ? `${a}` : `${a}-${b}`);

// A table someone typed that had mistakes, so they can fix it instead of typing it again.
const drafts = new Map();
const draftKey = (user, areaId) => `${user}|${areaId}`;

export function areasView(db, notice = null) {
  const all = listAreas(db, { all: true });
  const status = (a) => (!getAreaRolls(db, a.id).length ? '⚠️ no table yet' : a.state === 'open' ? '🟢 open' : `🔒 ${a.project.name}`);
  return view(
    card(COLORS.green,
      text(`## 🌿 Gathering places${notice ? `\n${notice}` : ''}\n-# Players pick an activity, then a place. Each place has its own d100 table.`),
      line(),
      text(listActivities(db).map((v) => `**${v.emoji} ${v.name}**\n` +
        (all.filter((a) => a.activity === v.key).map((a) => `${a.name} · ${status(a)}`).join('\n') || '*No places yet.*')).join('\n\n').slice(0, 3500))),
    all.length && row(new StringSelectMenuBuilder().setCustomId(g('pick')).setPlaceholder('Open a place…')
      .addOptions(all.slice(0, 25).map((a) => ({ label: a.name.slice(0, 100), value: String(a.id), description: getActivity(db, a.activity).name })))),
    row(new StringSelectMenuBuilder().setCustomId(g('new')).setPlaceholder('➕ New place for…')
      .addOptions(listActivities(db).map((v) => ({ label: v.name, value: v.key })))),
    row(button(g('newact'), '➕ New activity', ButtonStyle.Success), toMenu()),
  );
}

export function areaCard(db, id, notice = null) {
  const a = getArea(db, id);
  const v = getActivity(db, a.activity);
  const rolls = getAreaRolls(db, a.id);
  const places = listLocations(db);
  return view(
    card(COLORS.green,
      text(`## ${notice ? `${notice}: ` : ''}${a.name}\n${v.emoji} ${v.name}${a.description ? `\n*${a.description}*` : ''}`),
      text(`**Unlocked by:** ${a.project ? `${a.project.name} (${STATUS_LABEL[a.project.status]})` : 'nothing, always open'}\n` +
        `**In the world:** ${areaLocation(db, a) ?? '*not set*'}`),
      line(),
      text(rolls.length ? table(rolls.map((r) => ({ roll: range(r.roll_from, r.roll_to), item: r.item_name ?? '✨ Secret',
        qty: r.item_id ? range(r.qty_min, r.qty_max) : '', rarity: RARITY[r.rarity] ?? '' })), [
        { key: 'roll', title: 'd100' }, { key: 'item', title: 'Item', max: 24 }, { key: 'qty', title: 'Qty' }, { key: 'rarity', title: 'Rar' }]).slice(0, 2800)
        : '⚠️ *No table yet, so players can\'t see this place. Press 🎲 Edit table.*')),
    rolls.length > 0 && row(new StringSelectMenuBuilder().setCustomId(g('line', a.id)).setPlaceholder('Change one line (item or amount)…')
      .addOptions(rolls.slice(0, 25).map((r) => ({ label: `${range(r.roll_from, r.roll_to)}: ${r.item_name ?? 'Secret discovery'}`.slice(0, 100), value: String(r.roll_from) })))),
    rolls.length > 25 && row(new StringSelectMenuBuilder().setCustomId(g('line2', a.id)).setPlaceholder('…or one of the last lines')
      .addOptions(rolls.slice(25, 50).map((r) => ({ label: `${range(r.roll_from, r.roll_to)}: ${r.item_name ?? 'Secret discovery'}`.slice(0, 100), value: String(r.roll_from) })))),
    row(new StringSelectMenuBuilder().setCustomId(g('unlock', a.id)).setPlaceholder('Unlocked by…').addOptions(projectOptions(db, a.unlocked_by))),
    row(new StringSelectMenuBuilder().setCustomId(g('loc', a.id)).setPlaceholder('Where in the world…')
      .addOptions([{ label: 'Not set', value: '0', default: !a.location_id },
        ...places.slice(0, 24).map((l) => ({ label: `${'· '.repeat(l.depth)}${l.name}`.slice(0, 100), value: String(l.id), default: l.id === a.location_id }))])),
    row(
      button(g('table', a.id), '🎲 Edit table', ButtonStyle.Primary),
      button(g('edit', a.id), '✏️ Name / text', ButtonStyle.Primary),
      button(g('del', a.id), '🗑️ Delete', ButtonStyle.Danger),
      toHome(),
    ),
  );
}

function form(id, title, fields) {
  return new ModalBuilder().setCustomId(id).setTitle(title.slice(0, 45)).addComponents(fields.map(([key, label, o = {}]) => {
    const t = new TextInputBuilder().setCustomId(key).setLabel(label).setStyle(o.long ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(o.required ?? true).setMaxLength(o.max ?? 60);
    if (o.value) t.setValue(o.value);
    if (o.placeholder) t.setPlaceholder(o.placeholder);
    return new ActionRowBuilder().addComponents(t);
  }));
}

const areaForm = (id, title, a = null) => form(id, title, [
  ['name', 'Name', { value: a?.name, placeholder: 'Mistwood' }],
  ['description', 'Description (players see it)', { value: a?.description, long: true, required: false, max: 300 }],
]);

const tableForm = (areaId, name, value) => form(g('tableform', areaId), `Table: ${name}`, [
  ['table', 'One line per result, rolls 1 to 100', { value, long: true, max: 4000,
    placeholder: '1-60 Copper Ore x1-3\n61-99 Tin Ore x1-2\n100 Secret discovery' }],
]);

export async function areasWidget(interaction, ctx) {
  const { db, config } = ctx;
  requireDm(interaction, config);
  const [, , action, arg, extra] = interaction.customId.split(':');
  const me = interaction.user.id;
  const fromPanel = !interaction.message?.flags?.has?.(64);
  const show = (v) => (fromPanel ? interaction.reply(v) : interaction.update(v));
  const f = (k) => interaction.fields.getTextInputValue(k);

  switch (action) {
    case 'home': return show(areasView(db));
    case 'pick': return show(areaCard(db, interaction.values[0]));
    case 'open': return show(areaCard(db, arg));

    case 'new': {
      const v = getActivity(db, interaction.values[0]);
      return interaction.showModal(areaForm(g('newform', v.key), `New place: ${v.name}`));
    }
    case 'newform': {
      const a = addArea(db, { activity: arg, name: f('name'), description: f('description') });
      logAction(db, me, 'gathering place add', { details: a.name });
      return show(areaCard(db, a.id, '✅ Added'));
    }
    case 'newact':
      return interaction.showModal(form(g('actform'), 'New activity', [
        ['name', 'Name', { placeholder: 'Fishing', max: 30 }],
        ['verb', 'The button', { placeholder: 'Fish', max: 20 }],
        ['emoji', 'Emoji', { placeholder: '🎣', required: false, max: 8 }]]));
    case 'actform': {
      const v = addActivity(db, { name: f('name'), verb: f('verb'), emoji: f('emoji') });
      logAction(db, me, 'activity add', { details: v.name });
      return show(areasView(db, `✅ Added **${v.name}**. Players see it once it has an open place.`));
    }

    case 'edit': {
      const a = getArea(db, arg);
      return interaction.showModal(areaForm(g('editform', a.id), `Edit ${a.name}`, a));
    }
    case 'editform': {
      const a = updateArea(db, arg, { name: f('name'), description: f('description') });
      logAction(db, me, 'gathering place edit', { details: a.name });
      return show(areaCard(db, a.id, '✏️ Saved'));
    }

    case 'table': {
      const a = getArea(db, arg);
      return interaction.showModal(tableForm(a.id, a.name, (extra === 'draft' && drafts.get(draftKey(me, a.id))) || tableText(db, a.id)));
    }
    case 'tableform': {
      const a = getArea(db, arg);
      const typed = f('table');
      try {
        setTable(db, a.id, typed);
      } catch (err) {
        if (!(err instanceof GameError)) throw err;
        drafts.set(draftKey(me, a.id), typed);
        return show(view(card(COLORS.red, text(`## The table wasn't saved\n${err.message}`.slice(0, 3500))),
          row(button(g('table', a.id, 'draft'), '✏️ Fix what I wrote', ButtonStyle.Primary), button(g('open', a.id), '◀ Back'))));
      }
      drafts.delete(draftKey(me, a.id));
      logAction(db, me, 'gathering table', { details: a.name });
      return show(areaCard(db, a.id, '🎲 Table saved'));
    }
    case 'line':
    case 'line2': {
      const a = getArea(db, arg);
      const r = getAreaRolls(db, a.id).find((x) => x.roll_from === Number(interaction.values[0]));
      if (!r) throw new GameError('That line of the table has changed. Open the place again.');
      return interaction.showModal(form(g('lineform', a.id, r.roll_from), `${a.name}: ${range(r.roll_from, r.roll_to)}`, [
        ['item', 'Item (or: Secret discovery)', { value: r.item_name ?? 'Secret discovery' }],
        ['amount', 'How many (like 2, or 1-3)', { value: range(r.qty_min, r.qty_max), max: 9 }]]));
    }
    case 'lineform': {
      const a = setTableLine(db, arg, extra, { item: f('item'), amount: f('amount') });
      logAction(db, me, 'gathering table', { details: `${a.name}: ${f('item')} x${f('amount')}` });
      return show(areaCard(db, a.id, '🎲 Saved'));
    }

    case 'unlock': {
      setUnlockedBy(db, 'areas', arg, Number(interaction.values[0]) || null);
      const a = getArea(db, arg);
      logAction(db, me, 'gathering place unlock', { details: `${a.name}: ${a.project?.name ?? 'always open'}` });
      return show(areaCard(db, a.id, '🔓 Saved'));
    }
    case 'loc': {
      const a = setAreaLocation(db, arg, Number(interaction.values[0]) || null);
      logAction(db, me, 'gathering place edit', { details: a.name });
      return show(areaCard(db, a.id, '📍 Saved'));
    }
    case 'del': {
      const a = getArea(db, arg);
      return show(view(card(COLORS.red, text(`## Delete ${a.name}?\nIts table is deleted too. Players keep what they found there.`)),
        row(button(g('delyes', a.id), 'Delete', ButtonStyle.Danger), button(g('open', a.id), '◀ Back'))));
    }
    case 'delyes': {
      const a = deleteArea(db, arg);
      logAction(db, me, 'gathering place delete', { details: a.name });
      return show(areasView(db, `🗑️ Deleted **${a.name}**.`));
    }
    default:
  }
}
