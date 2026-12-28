// The staff shop screen (DMs and admins): the shops and their stock, and price changes for many items at once.
// One item's own prices are on its card (📦 Items). Widgets: "admin:s:<action>:<arg>" (routed here from admin.js).
import {
  LabelBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, line, paginate, row, table, text, view } from '../ui/kit.js';
import {
  activeChanges, addChange, addShop, changeStock, deleteShop, describeChange, getShop, listShops, recentSales, removeChange,
  nextRestock, shopStock, SIDE_LABEL, updateShop,
} from '../game/shop.js';
import { GameError } from '../game/errors.js';
import { itemTypes, RARITIES, setUnlockedBy } from '../game/catalog.js';
import { findItem } from '../game/inventory.js';
import { formatCoins } from '../game/money.js';
import { listLocations } from '../game/world.js';
import { logAction } from '../game/staff.js';
import { form } from './staff-ui.js';
import { projectOptions } from './items.js';
import { changeLines } from './shop.js';
import { requireDm } from './util.js';

const s = (action, ...args) => cid('admin', 's', action, ...args);
const toHome = () => button(s('home'), '◀ Shops');
const toMenu = () => button(cid('admin', 'menu'), '◀ Menu');
const cap = (t) => t[0].toUpperCase() + t.slice(1);
const PAGE = 20;

export function shopsAdminView(db, clock, notice = null) {
  const shops = listShops(db, { all: true });
  const changes = activeChanges(db);
  const state = { open: () => '🟢 open', locked: (x) => `🔒 ${x.project.name}`, hidden: (x) => `🙈 ${x.project.name}` };
  return view(
    card(COLORS.gold,
      text(`## 🏪 Shops and prices${notice ? `\n${notice}` : ''}\n-# Set the prices of one item on its card in 📦 Items. Limited stock changes next <t:${Math.floor(nextRestock(new Date(), clock).getTime() / 1000)}:R>.`),
      line(),
      text(shops.map((x) => `**${x.name}** · ${x.items} item${x.items === 1 ? '' : 's'} · ${state[x.state](x)}` +
        `${x.sold_out ? ` · 📭 ${x.sold_out} sold out` : ''}`).join('\n') || '*No shops yet.*'),
      line(),
      text(`**Price changes running now**\n${changeLines(changes).slice(0, 1800) || '*None: every item has its normal price.*'}`)),
    shops.length && row(new StringSelectMenuBuilder().setCustomId(s('pick')).setPlaceholder('Open a shop…')
      .addOptions(shops.slice(0, 25).map((x) => ({ label: x.name.slice(0, 100), value: String(x.id) })))),
    changes.length && row(new StringSelectMenuBuilder().setCustomId(s('chdel')).setPlaceholder('End a price change…')
      .addOptions(changes.slice(0, 25).map((c) => ({ label: describeChange(c).slice(0, 100), value: String(c.id),
        description: c.reason?.slice(0, 100) })))),
    row(button(s('change'), '📈 New price change', ButtonStyle.Primary), button(s('new'), '➕ New shop', ButtonStyle.Success),
      button(s('sales'), '🧾 Last sales'), toMenu()),
  );
}

export function shopAdminCard(db, id, page = 0, notice = null) {
  const x = getShop(db, id);
  const p = paginate(shopStock(db, x.id, { all: true }), page, PAGE);
  return view(
    card(COLORS.gold,
      text(`## ${notice ? `${notice}: ` : ''}${x.name}${x.description ? `\n*${x.description}*` : ''}\n` +
        `**Unlocked by:** ${x.project ? x.project.name : 'nothing, always open'}`),
      line(),
      text(p.items.length ? table(p.items.map((i) => ({ name: i.name, left: i.stock ?? '∞', week: i.stock == null || !i.weekly ? '' : `${i.weekly > 0 ? '+' : ''}${i.weekly}`,
        max: i.stock == null ? '' : i.max_stock ?? '', price: i.price == null ? 'not set' : formatCoins(i.price) })), [
        { key: 'name', title: 'Item', max: 20 }, { key: 'left', title: 'Left', align: 'right' }, { key: 'week', title: 'Week', align: 'right' },
        { key: 'max', title: 'Max', align: 'right' }, { key: 'price', title: 'Price', align: 'right' }])
        : '*Nothing for sale yet.*'),
      text(`-# ∞ = never runs out. Week = how much the stock changes every Monday, up to Max. ${x.items} item${x.items === 1 ? '' : 's'}${p.pages > 1 ? ` · page ${p.page + 1}/${p.pages}` : ''}. ` +
        "Items without a price, or still locked by their own project, don't show to players.")),
    row(new StringSelectMenuBuilder().setCustomId(s('unlock', x.id)).setPlaceholder('Unlocked by…').addOptions(projectOptions(db, x.unlocked_by))),
    p.items.length && row(new StringSelectMenuBuilder().setCustomId(s('one', x.id, p.page)).setPlaceholder('Change the stock of…')
      .addOptions(p.items.map((i) => ({ label: i.name.slice(0, 100), value: String(i.id), description: i.stock == null ? 'unlimited' : `${i.stock} left` })))),
    p.pages > 1 && row(button(s('open', x.id, p.page - 1), '◀', ButtonStyle.Secondary, p.page === 0),
      button(s('open', x.id, p.page + 1), '▶', ButtonStyle.Secondary, p.page >= p.pages - 1)),
    x.items > 0 && row(button(s('stock', x.id, 'set'), '📦 Stock of many items', ButtonStyle.Primary)),
    row(
      button(s('stock', x.id, 'add'), '➕ Add items', ButtonStyle.Success),
      button(s('stock', x.id, 'del'), '➖ Remove items', ButtonStyle.Danger, !x.items),
      button(s('edit', x.id), '✏️ Name / text', ButtonStyle.Primary),
      button(s('del', x.id), '🗑️ Delete', ButtonStyle.Danger),
      toHome(),
    ),
  );
}

const shopForm = (id, title, x = null) => form(id, title, [
  ['name', 'Name', { value: x?.name, placeholder: 'The Gilded Anvil', max: 60 }],
  ['description', 'Description (players see it)', { value: x?.description, required: false, long: true, max: 300 }]]);

const AMOUNTS = {
  stock: ['How many the shop has', '12 = twelve, +5 = five more, or: unlimited'],
  weekly: ['Change every Monday', '5 = restocks five, -10 = other customers buy ten, 0 = none'],
  max: ['Maximum it restocks to', 'A number, or: none'],
};
const amount = (key) => new LabelBuilder().setLabel(AMOUNTS[key][0]).setDescription(`${AMOUNTS[key][1]}. Empty = no change.`)
  .setTextInputComponent(new TextInputBuilder().setCustomId(key).setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(10));

// One item by name, or everything of a type and/or rarity.
function stockForm(db, x, how) {
  const select = (id, options) => new StringSelectMenuBuilder().setCustomId(id).setRequired(false).setMinValues(0).setMaxValues(1).addOptions(options);
  return new ModalBuilder().setCustomId(s('stockform', x.id, how)).setTitle(`${{ add: 'Add to', del: 'Remove from', set: 'Stock of' }[how]} ${x.name}`.slice(0, 45))
    .addLabelComponents(
      // changing one item's stock is in the dropdown on the card; a form holds 5 fields
      ...(how === 'set' ? [] : [new LabelBuilder().setLabel('One item').setDescription('Its name. Or leave it empty and pick many below.')
        .setTextInputComponent(new TextInputBuilder().setCustomId('item').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(60).setPlaceholder('Iron Ore'))]),
      new LabelBuilder().setLabel('Everything of this type').setStringSelectMenuComponent(
        select('type', itemTypes(db).slice(0, 25).map((t) => ({ label: cap(t), value: t })))),
      new LabelBuilder().setLabel('Only of this rarity').setStringSelectMenuComponent(
        select('rarity', RARITIES.map((r) => ({ label: cap(r), value: r })))),
      ...(how === 'del' ? [] : how === 'add' ? [amount('stock')] : ['stock', 'weekly', 'max'].map(amount)),
    );
}

// ---- a new price change, built with dropdowns ------------------------------------------------

const drafts = new Map(); // per person, in memory
const newDraft = () => ({ side: 'both', category: null, originId: null, shopId: null, days: 7 });
const DAYS = [[1, '1 day'], [3, '3 days'], [7, '1 week'], [14, '2 weeks'], [30, '30 days'], [0, 'Until someone ends it']];

function changeView(db, me) {
  const d = drafts.get(me) ?? newDraft();
  drafts.set(me, d);
  const places = listLocations(db);
  const select = (action, placeholder, options) => row(new StringSelectMenuBuilder().setCustomId(s(action)).setPlaceholder(placeholder).addOptions(options));
  const from = places.find((l) => l.id === d.originId)?.name;
  const shops = listShops(db, { all: true });
  const shop = shops.find((x) => x.id === d.shopId)?.name;
  return view(
    card(COLORS.gold, text('## 📈 New price change\n' +
      `**${cap(d.category ?? 'every item')}${from ? ` from ${from}` : ''}** ${shop ? `at **${shop}**` : 'in every shop'}, when ${SIDE_LABEL[d.side]}, ` +
      `${d.days ? `for ${DAYS.find(([n]) => n === d.days)[1]}` : 'until someone ends it'}.\n` +
      '-# It goes on top of the normal prices, which come back when it ends. Several changes add up. ' +
      'A shop never pays more for something than it charges.')),
    select('chtype', 'Which items…', [{ label: 'Every item type', value: '*', default: !d.category },
      ...itemTypes(db).slice(0, 24).map((t) => ({ label: cap(t), value: t, default: t === d.category }))]),
    select('chfrom', 'From where…', [{ label: 'From anywhere', value: '0', default: d.originId == null },
      ...places.slice(0, 24).map((l) => ({ label: `From ${'· '.repeat(l.depth)}${l.name}`.slice(0, 100), value: String(l.id), default: l.id === d.originId }))]),
    select('chshop', 'In which shop…', [{ label: 'In every shop', value: '0', default: d.shopId == null },
      ...shops.slice(0, 24).map((x) => ({ label: `At ${x.name}`.slice(0, 100), value: String(x.id), default: x.id === d.shopId }))]),
    select('chside', 'Which price…', [['both', 'Buying and selling'], ['buy', 'Only buying (what players pay)'], ['sell', 'Only selling (what players get)']]
      .map(([value, label]) => ({ value, label, default: value === d.side }))),
    select('chdays', 'How long…', DAYS.map(([n, label]) => ({ label, value: String(n), default: n === d.days }))),
    row(button(s('chform', 'quiet'), '✅ Set the %', ButtonStyle.Success),
      button(s('chform', 'tell'), '📣 Set the % and announce it', ButtonStyle.Primary), toHome()),
  );
}

export async function shopsWidget(interaction, ctx) {
  const { db, config, announce, clock } = ctx;
  requireDm(interaction, config);
  const [, , action, arg, extra] = interaction.customId.split(':');
  const me = interaction.user.id;
  const fromPanel = !interaction.message?.flags?.has?.(64);
  const show = (v) => (fromPanel ? interaction.reply(v) : interaction.update(v));
  const f = (k) => interaction.fields.getTextInputValue(k);
  const f2 = (k) => f(k).trim();
  const log = (what, details) => logAction(db, me, what, { details });

  const amounts = (how) => ({ del: {}, add: { stock: f2('stock') }, set: { stock: f2('stock'), weekly: f2('weekly'), max: f2('max') } }[how]);
  const amountText = (how) => Object.entries(amounts(how)).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ');

  switch (action) {
    case 'home': return show(shopsAdminView(db, clock));
    case 'pick': return show(shopAdminCard(db, interaction.values[0]));
    case 'open': return show(shopAdminCard(db, arg, extra));
    case 'sales': {
      const sales = recentSales(db);
      return show(view(card(COLORS.gold, text('## 🧾 Last sales'), text(sales.map((r) => `<@${r.discord_id}> ` +
        `${r.side === 'buy' ? '🛒 bought' : '💰 sold'} ${r.qty} ${r.item_name} for ${formatCoins(r.total)}${r.shop_name ? ` (${r.shop_name})` : ''}`).join('\n')
        || '*Nothing yet.*')), row(toHome())));
    }

    case 'new': return interaction.showModal(shopForm(s('newform'), 'New shop'));
    case 'newform': {
      const x = addShop(db, { name: f('name'), description: f('description') });
      log('shop add', x.name);
      return show(shopAdminCard(db, x.id, 0, '✅ Added'));
    }
    case 'edit': return interaction.showModal(shopForm(s('editform', arg), 'Edit shop', getShop(db, arg)));
    case 'editform': {
      const x = updateShop(db, arg, { name: f('name'), description: f('description') });
      log('shop edit', x.name);
      return show(shopAdminCard(db, x.id, 0, '✏️ Saved'));
    }
    case 'unlock': {
      setUnlockedBy(db, 'shops', arg, Number(interaction.values[0]) || null);
      const x = getShop(db, arg);
      log('shop unlock', `${x.name}: ${x.project?.name ?? 'always open'}`);
      return show(shopAdminCard(db, x.id, 0, '🔓 Saved'));
    }
    case 'stock': return interaction.showModal(stockForm(db, getShop(db, arg), extra));
    case 'stockform': {
      const pick = (k) => interaction.fields.getStringSelectValues(k)[0] ?? null;
      const n = changeStock(db, arg, extra, { ...amounts(extra), itemId: extra !== 'set' && f('item').trim() ? findItem(db, f('item')).id : null, category: pick('type'), rarity: pick('rarity') });
      log('shop stock', `${getShop(db, arg).name}: ${{ add: `+${n}`, del: `-${n}`, set: `${n} items, ${amountText(extra)}` }[extra]}`);
      return show(shopAdminCard(db, arg, 0, `${{ add: '➕ Added', del: '➖ Removed', set: '📦 Changed' }[extra]} ${n}`));
    }
    case 'one': {
      const i = shopStock(db, arg, { all: true }).find((r) => r.id === Number(interaction.values[0]));
      if (!i) throw new GameError("That item isn't in the shop any more.");
      return interaction.showModal(form(s('oneform', arg, `${i.id}-${extra}`), `Stock of ${i.name}`, [
        ['stock', 'Left now (+5 adds, or: unlimited)', { value: i.stock ?? 'unlimited', required: false, max: 10 }],
        ['weekly', 'Change every Monday (5, -10, 0 = none)', { value: i.weekly, required: false, max: 8 }],
        ['max', 'Maximum it restocks to (or: none)', { value: i.max_stock ?? 'none', required: false, max: 8 }]]));
    }
    case 'oneform': {
      const [itemId, page] = extra.split('-');
      changeStock(db, arg, 'set', { itemId, ...amounts('set') });
      const i = shopStock(db, arg, { all: true }).find((r) => r.id === Number(itemId));
      log('shop stock', `${getShop(db, arg).name}: ${i?.name}, ${amountText('set')}`);
      return show(shopAdminCard(db, arg, page, `📦 ${i?.name}: ${i?.stock ?? 'unlimited'}`));
    }
    case 'del': {
      const x = getShop(db, arg);
      return show(view(card(COLORS.red, text(`## Delete ${x.name}?\nPlayers keep what they bought. The items and their prices stay in the catalog.`)),
        row(button(s('delyes', x.id), 'Delete', ButtonStyle.Danger), button(s('open', x.id), '◀ Back'))));
    }
    case 'delyes': {
      const x = deleteShop(db, arg);
      log('shop delete', x.name);
      return show(shopsAdminView(db, clock, `🗑️ Deleted **${x.name}**.`));
    }

    case 'change': drafts.delete(me); return show(changeView(db, me));
    case 'chtype': case 'chfrom': case 'chshop': case 'chside': case 'chdays': {
      const v = interaction.values[0];
      const d = drafts.get(me) ?? newDraft();
      drafts.set(me, { ...d, ...{ chtype: { category: v === '*' ? null : v }, chfrom: { originId: Number(v) || null }, chshop: { shopId: Number(v) || null },
        chside: { side: v }, chdays: { days: Number(v) } }[action] });
      return show(changeView(db, me));
    }
    case 'chform':
      return interaction.showModal(form(s('chsave', arg), 'Price change', [
        ['percent', 'Change in % (20 = dearer, -15 = cheaper)', { placeholder: '20', max: 5 }],
        ['reason', 'Why (optional, players see it)', { required: false, placeholder: 'Storms closed the Drakmora routes', max: 150 }]]));
    case 'chsave': {
      const c = addChange(db, me, { ...(drafts.get(me) ?? newDraft()), percent: f('percent'), reason: f('reason') });
      drafts.delete(me);
      log('price change', describeChange(c));
      await show(shopsAdminView(db, clock, `✅ ${describeChange(c)}.`));
      if (arg === 'tell') await announce(interaction.channelId, { content: `🏪 **Shop prices changed**\n${changeLines([c])}` });
      return undefined;
    }
    case 'chdel': {
      const c = removeChange(db, interaction.values[0]);
      log('price change end', describeChange(c));
      return show(shopsAdminView(db, clock, `✅ Ended: ${describeChange(c)}.`));
    }
    default:
  }
}
