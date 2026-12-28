// The world screen (admins): continents and the places inside them, and the DM who runs each.
// A place without its own DM is run by its parent's DM. Places are used by quests ("where") and
// items ("comes from"); later by gathering spots and shops.
// Widgets: "admin:w:<action>:<arg>" (routed here from admin.js).
import {
  ActionRowBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, UserSelectMenuBuilder,
} from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, line, row, text, view } from '../ui/kit.js';
import {
  addLocation, deleteLocation, getLocation, listLocations, PLACE_TYPES, setLocationDm, updateLocation,
} from '../game/world.js';
import { logAction } from '../game/staff.js';
import { requireAdmin } from './util.js';

const w = (action, arg) => cid('admin', 'w', action, arg);
const toWorld = () => button(w('home'), '◀ World');
const toMenu = () => button(cid('admin', 'menu'), '◀ Menu');
const TEXT_LIMIT = 3500;

function tree(all) {
  const lines = [];
  let used = 0;
  for (const l of all) {
    const own = l.dm_discord_id ? ` · <@${l.dm_discord_id}>` : '';
    const s = l.depth === 0
      ? `**${l.name}** (${l.type})${own || ' · *no DM*'}`
      : `${'\u2003'.repeat(l.depth)}↳ ${l.name} *(${l.type})*${own}`;
    if (used + s.length > TEXT_LIMIT) { lines.push(`…and ${all.length - lines.length} more`); break; }
    lines.push(s);
    used += s.length + 1;
  }
  return lines.join('\n') || '*No places yet.*';
}

const placeOptions = (all, current = null) => all.slice(0, 25).map((l) => ({
  label: `${'· '.repeat(l.depth)}${l.name}`.slice(0, 100), value: String(l.id),
  description: (l.depth ? `${l.type} in ${l.continent}` : l.type).slice(0, 100), default: l.id === current,
}));

export function worldView(db, notice = null) {
  const all = listLocations(db);
  return view(
    card(COLORS.blue,
      text(`## 🗺️ The world${notice ? `\n${notice}` : ''}\n` +
        '-# A place without its own DM is run by the DM of the place it is in. Pick a place to rename it, move its DM or delete it.'),
      line(),
      text(tree(all))),
    all.length && row(new StringSelectMenuBuilder().setCustomId(w('pick')).setPlaceholder('Edit a place…')
      .addOptions(placeOptions(all))),
    row(
      button(w('add', 'top'), '➕ New continent', ButtonStyle.Success),
      button(w('addin'), '➕ New place inside…', ButtonStyle.Success, !all.length),
      button(cid('admin', 'c', 'home'), '🧙 Classes'),
      toMenu(),
    ),
  );
}

function placeView(db, id, notice = null) {
  const all = listLocations(db);
  const l = all.find((x) => x.id === Number(id));
  if (!l) return worldView(db, 'That place no longer exists.');
  const parent = all.find((x) => x.id === l.parent_id);
  const inside = all.filter((x) => x.parent_id === l.id);
  const dmLine = l.dm_discord_id ? `<@${l.dm_discord_id}>`
    : l.effective_dm ? `none of its own, so <@${l.effective_dm}> (from ${parent?.name ?? 'above'})` : '*nobody yet*';
  return view(
    card(COLORS.blue,
      text(`## ${notice ? `${notice}: ` : ''}${l.name}\n${l.type}${parent ? ` in **${parent.name}**` : ''}`),
      text(`**DM:** ${dmLine}` + (inside.length ? `\n**Inside:** ${inside.map((x) => x.name).join(', ')}` : ''))),
    row(new UserSelectMenuBuilder().setCustomId(w('dm', l.id)).setPlaceholder('Who runs it? Pick a DM…')),
    row(
      button(w('edit', l.id), '✏️ Rename / type', ButtonStyle.Primary),
      button(w('add', l.id), '➕ Place inside', ButtonStyle.Success),
      button(w('nodm', l.id), 'No DM of its own', ButtonStyle.Secondary, !l.dm_discord_id),
      button(w('del', l.id), '🗑️ Delete', ButtonStyle.Danger),
      toWorld(),
    ),
  );
}

function placeForm(arg, l = null, parent = null) {
  const input = (id, label, value, placeholder, max) => {
    const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(max);
    if (value) t.setValue(value);
    if (placeholder) t.setPlaceholder(placeholder);
    return new ActionRowBuilder().addComponents(t);
  };
  const title = l ? `Edit ${l.name}` : parent ? `New place in ${parent.name}` : 'New continent';
  return new ModalBuilder().setCustomId(w('form', arg)).setTitle(title.slice(0, 45)).addComponents(
    input('name', 'Name', l?.name, parent ? 'Brill, The Sunken Mine…' : 'Drakmora', 60),
    input('type', 'Type', l?.type ?? (parent ? 'Town' : 'Continent'), PLACE_TYPES.join(', ').slice(0, 100), 30),
  );
}

export async function worldWidget(interaction, ctx) {
  const { db, config } = ctx;
  requireAdmin(interaction, config);
  const [, , action, arg] = interaction.customId.split(':');
  const me = interaction.user.id;
  const fromPanel = !interaction.message?.flags?.has?.(64);
  const show = (v) => (fromPanel ? interaction.reply(v) : interaction.update(v));

  switch (action) {
    case 'home': return show(worldView(db));
    case 'pick': return show(placeView(db, interaction.values[0]));
    case 'addin': {
      const all = listLocations(db);
      return show(view(card(COLORS.blue, text('## ➕ A new place inside…')),
        row(new StringSelectMenuBuilder().setCustomId(w('parent')).setPlaceholder('Inside which place?')
          .addOptions(placeOptions(all))),
        row(toWorld())));
    }
    case 'parent': return interaction.showModal(placeForm(`new:${interaction.values[0]}`, null, getLocation(db, interaction.values[0])));
    case 'add': return interaction.showModal(arg === 'top' ? placeForm('new:top') : placeForm(`new:${arg}`, null, getLocation(db, arg)));
    case 'edit': return interaction.showModal(placeForm(`edit:${arg}`, getLocation(db, arg)));
    case 'form': {
      const [mode, ref] = interaction.customId.split(':').slice(3);
      const f = (k) => interaction.fields.getTextInputValue(k);
      const l = mode === 'edit'
        ? updateLocation(db, ref, { name: f('name'), type: f('type') })
        : addLocation(db, { name: f('name'), type: f('type'), parentId: ref === 'top' ? null : Number(ref) });
      logAction(db, me, mode === 'edit' ? 'place edit' : 'place add', { details: l.name });
      return show(placeView(db, l.id, mode === 'edit' ? '✏️ Saved' : '✅ Added'));
    }
    case 'dm': {
      const l = setLocationDm(db, arg, interaction.values[0]);
      logAction(db, me, 'place dm', { target: interaction.values[0], details: l.name });
      return show(placeView(db, l.id, '🛡️ DM set'));
    }
    case 'nodm': {
      const l = setLocationDm(db, arg, null);
      logAction(db, me, 'place dm', { details: `${l.name}: none` });
      return show(placeView(db, l.id, '🛡️ DM removed'));
    }
    case 'del': {
      const l = getLocation(db, arg);
      return show(view(card(COLORS.red, text(`## Delete ${l.name}?\nOnly works if nothing uses it (places inside, items, quests).`)),
        row(button(w('delyes', l.id), 'Delete', ButtonStyle.Danger), button(w('pick2', l.id), '◀ Back'))));
    }
    case 'pick2': return show(placeView(db, arg));
    case 'delyes': {
      const l = deleteLocation(db, arg);
      logAction(db, me, 'place delete', { details: l.name });
      return show(worldView(db, `🗑️ Deleted **${l.name}**.`));
    }
    default:
  }
}
