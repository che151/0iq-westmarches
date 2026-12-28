// The item wizard (DMs and admins): find an item, create a new one, edit it, say where it comes from
// and which hub project unlocks it (and the recipes that make it).
// Widgets: "admin:it:<action>:<arg>" (routed here from admin.js).
import {
  ActionRowBuilder, LabelBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, line, row, text, view } from '../ui/kit.js';
import {
  createItem, getItem, itemDetails, itemTypes, RARITIES, searchItems, setItemOrigin, setUnlockedBy, updateItem,
} from '../game/catalog.js';
import { listLocations } from '../game/world.js';
import { STATUS_LABEL } from '../game/projects.js';
import { logAction } from '../game/staff.js';
import { formatCoins } from '../game/money.js';
import { pricer, setPrices, shopsOf } from '../game/shop.js';
import { form } from './staff-ui.js';
import { requireDm } from './util.js';

const it = (action, arg) => cid('admin', 'it', action, arg);
const toItems = () => button(it('home'), '◀ Items');
const toMenu = () => button(cid('admin', 'menu'), '◀ Menu');
const NEW_TYPE = '__new__';

export function itemsView(db, search = null, notice = null) {
  const found = search ? searchItems(db, search) : db.prepare("SELECT * FROM items WHERE name != 'Coins' ORDER BY id DESC LIMIT 25").all();
  const total = db.prepare("SELECT count(*) AS n FROM items WHERE name != 'Coins'").get().n;
  return view(
    card(COLORS.gold,
      text(`## 📦 Items${notice ? `\n${notice}` : ''}\n` +
        (search ? `${found.length ? `${found.length}${found.length === 25 ? '+' : ''}` : 'Nothing'} matching **${search}**.`
          : `${total} items in the catalog. The list shows the newest 25: search to find others.`))),
    found.length && row(new StringSelectMenuBuilder().setCustomId(it('pick')).setPlaceholder('Open an item…')
      .addOptions(found.map((i) => ({ label: i.name.slice(0, 100), value: String(i.id),
        description: [i.category, i.rarity].filter(Boolean).join(' · ').slice(0, 100) || undefined })))),
    row(
      button(it('search'), '🔍 Search', ButtonStyle.Primary),
      button(it('new'), '➕ New item', ButtonStyle.Success),
      search && button(it('home'), 'Clear search'),
      toMenu(),
    ),
  );
}

export const projectOptions = (db, current) => [{ label: 'Nothing (always available)', value: '0', default: !current },
  ...db.prepare('SELECT id, name FROM hub_projects ORDER BY building IS NULL, building, level, name LIMIT 24').all()
    .map((p) => ({ label: p.name.slice(0, 100), value: String(p.id), default: p.id === current }))];

export function itemCard(db, id, notice = null) {
  const i = itemDetails(db, id);
  const recipes = db.prepare(`SELECT r.*, p.name AS unlock_name FROM recipes r LEFT JOIN hub_projects p ON p.id = r.unlocked_by
    WHERE r.output_item_id = ? ORDER BY r.id`).all(i.id);
  const places = listLocations(db);
  const u = i.uses;
  const now = pricer(db)(i);
  const shops = shopsOf(db, i.id);
  const priceText = (base, today) => (base == null ? '*no*' : `${formatCoins(base)}${today !== base ? ` (${formatCoins(today)} now)` : ''}`);
  return view(
    card(COLORS.gold,
      text(`## ${notice ? `${notice}: ` : ''}${i.name}\n` + [i.category, i.rarity].filter(Boolean).join(' · ')),
      i.description && text(`*${i.description}*`),
      line(),
      text(`**Comes from:** ${i.origin ?? '*not set*'}\n` +
        `**Unlocked by:** ${i.unlock ? `${i.unlock.name} (${STATUS_LABEL[i.unlock.status] ?? i.unlock.status})` : 'nothing, always available'}\n` +
        `**Shop price:** buying ${priceText(i.buy_price, now.buy)} · selling ${priceText(i.sell_price, now.sell)}` +
        `${shops.length ? ` · sold in ${shops.map((s) => s.name).join(', ')}` : ' · not for sale in any shop'}\n` +
        `**Gathered at:** ${u.gather.join(', ') || 'nowhere'}\n` +
        `**Used in:** made by ${u.recipesOut} recipe${u.recipesOut === 1 ? '' : 's'} · ` +
        `ingredient in ${u.recipesIn} · ${u.owners} player${u.owners === 1 ? '' : 's'} own some`),
      recipes.length && text('**Recipes that make it:** ' + recipes.map((r) => `${r.name}${r.unlock_name ? ` (🔒 ${r.unlock_name})` : ''}`).join(', ')),
      text('-# Items and recipes locked by a project stay hidden until it starts building, then show as locked until it is built.')),
    row(new StringSelectMenuBuilder().setCustomId(it('origin', i.id)).setPlaceholder('Comes from…')
      .addOptions([{ label: 'Not set', value: '0', default: !i.origin_id },
        ...places.slice(0, 24).map((l) => ({ label: `${'· '.repeat(l.depth)}${l.name}`.slice(0, 100), value: String(l.id),
          default: l.id === i.origin_id }))])),
    row(new StringSelectMenuBuilder().setCustomId(it('unlock', i.id)).setPlaceholder('Item unlocked by…')
      .addOptions(projectOptions(db, i.unlocked_by))),
    recipes[0] && row(new StringSelectMenuBuilder().setCustomId(it('runlock', recipes[0].id)).setPlaceholder(`Recipe "${recipes[0].name}" unlocked by…`.slice(0, 150))
      .addOptions(projectOptions(db, recipes[0].unlocked_by).map((o) => ({ ...o, label: `Recipe: ${o.label}`.slice(0, 100) })))),
    row(button(it('edit', i.id), '✏️ Edit', ButtonStyle.Primary), button(it('price', i.id), '💰 Prices', ButtonStyle.Primary), toItems(), toMenu()),
  );
}

function itemForm(db, item = null) {
  const textInput = (id, style, value, placeholder, max, required) => {
    const t = new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required).setMaxLength(max);
    if (value) t.setValue(value);
    if (placeholder) t.setPlaceholder(placeholder);
    return t;
  };
  const types = itemTypes(db).slice(0, 24);
  return new ModalBuilder().setCustomId(it('form', item?.id ?? 'new')).setTitle(item ? `Edit ${item.name}`.slice(0, 45) : 'New item')
    .addLabelComponents(
      new LabelBuilder().setLabel('Name').setTextInputComponent(textInput('name', TextInputStyle.Short, item?.name, 'Moonpetal', 60, true)),
      new LabelBuilder().setLabel('Type').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('type')
        .setRequired(false).setMinValues(0).setMaxValues(1).setPlaceholder('Pick a type…')
        .addOptions([...types.map((t) => ({ label: t[0].toUpperCase() + t.slice(1), value: t, default: t === item?.category })),
          { label: '➕ A new type (write it below)', value: NEW_TYPE }])),
      new LabelBuilder().setLabel('New type').setDescription('Only if the type is not in the list above.')
        .setTextInputComponent(textInput('newtype', TextInputStyle.Short, null, 'scale, fungus…', 30, false)),
      new LabelBuilder().setLabel('Rarity').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('rarity')
        .setRequired(false).setMinValues(0).setMaxValues(1)
        .addOptions(RARITIES.map((r) => ({ label: r[0].toUpperCase() + r.slice(1), value: r, default: r === item?.rarity })))),
      new LabelBuilder().setLabel('Description').setTextInputComponent(
        textInput('description', TextInputStyle.Paragraph, item?.description, 'What it looks like, what it is used for…', 500, false)),
    );
}

const searchForm = () => new ModalBuilder().setCustomId(it('searchform')).setTitle('Find an item').addComponents(
  new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('q').setLabel('Name or type')
    .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(40).setPlaceholder('iron, herb…')));

export async function itemsWidget(interaction, ctx) {
  const { db, config } = ctx;
  requireDm(interaction, config);
  const [, , action, arg] = interaction.customId.split(':');
  const me = interaction.user.id;
  const fromPanel = !interaction.message?.flags?.has?.(64);
  const show = (v) => (fromPanel ? interaction.reply(v) : interaction.update(v));
  const pick = () => Number(interaction.values[0]);

  switch (action) {
    case 'home': return show(itemsView(db));
    case 'search': return interaction.showModal(searchForm());
    case 'searchform': return show(itemsView(db, interaction.fields.getTextInputValue('q').trim()));
    case 'pick': return show(itemCard(db, pick()));
    case 'new': return interaction.showModal(itemForm(db));
    case 'edit': return interaction.showModal(itemForm(db, getItem(db, arg)));
    case 'form': {
      const f = (k) => interaction.fields.getTextInputValue(k);
      // a written new type wins; otherwise the one picked from the list
      const picked = interaction.fields.getStringSelectValues('type')[0];
      const type = f('newtype').trim() || (picked === NEW_TYPE ? '' : picked);
      const fields = { name: f('name'), type, rarity: interaction.fields.getStringSelectValues('rarity')[0] ?? null,
        description: f('description') };
      const item = arg === 'new' ? createItem(db, fields) : updateItem(db, arg, fields);
      logAction(db, me, arg === 'new' ? 'item create' : 'item edit', { details: item.name });
      return show(itemCard(db, item.id, arg === 'new' ? '✅ Created' : '✏️ Saved'));
    }
    case 'price': {
      const item = getItem(db, arg);
      const cp = (n) => (n == null ? '' : formatCoins(n));
      return interaction.showModal(form(it('priceform', item.id), `Prices: ${item.name}`, [
        ['buy', 'Players pay (empty = never for sale)', { value: cp(item.buy_price), placeholder: '3 gp 5 sp', required: false, max: 30 }],
        ['sell', 'Players get for one (empty = not wanted)', { value: cp(item.sell_price), placeholder: '1 gp', required: false, max: 30 }]]));
    }
    case 'priceform': {
      const item = setPrices(db, arg, { buy: interaction.fields.getTextInputValue('buy'), sell: interaction.fields.getTextInputValue('sell') });
      logAction(db, me, 'item price', { details: `${item.name}: ${item.buy_price == null ? 'not for sale' : formatCoins(item.buy_price)}` +
        ` / ${item.sell_price == null ? 'not wanted' : formatCoins(item.sell_price)}` });
      return show(itemCard(db, item.id, '💰 Saved'));
    }
    case 'origin': {
      const item = setItemOrigin(db, arg, pick() || null);
      logAction(db, me, 'item origin', { details: item.name });
      return show(itemCard(db, item.id, '📍 Saved'));
    }
    case 'unlock': {
      setUnlockedBy(db, 'items', arg, pick() || null);
      const item = getItem(db, arg);
      logAction(db, me, 'item unlock', { details: item.name });
      return show(itemCard(db, item.id, '🔓 Saved'));
    }
    case 'runlock': {
      setUnlockedBy(db, 'recipes', arg, pick() || null);
      const r = db.prepare('SELECT * FROM recipes WHERE id = ?').get(Number(arg));
      logAction(db, me, 'recipe unlock', { details: r.name });
      return show(itemCard(db, r.output_item_id, '🔓 Recipe saved'));
    }
    default:
  }
}
