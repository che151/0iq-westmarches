// /shop: the hub's shops. Players buy from a shop's stock and sell what they have, for gold (free, no action used).
// Both lists are built with the item picker.
import { SlashCommandBuilder, StringSelectMenuBuilder } from 'discord.js';
import { activeChanges, buy, describeChange, listShops, openShop, sell, sellable, shopStock } from '../game/shop.js';
import { coinsItemId, getQty } from '../game/inventory.js';
import { formatCoins } from '../game/money.js';
import { requirePlayer } from '../game/players.js';
import { showQty } from '../game/staff.js';
import { lockedText } from '../game/unlocks.js';
import { ButtonStyle, button, card, cid, COLORS, line, open, row, text, view } from '../ui/kit.js';
import { chatId } from '../chatRooms.js';
import { addMode, clearPicked, pickerView, pickerWidget } from './picker.js';

export const data = new SlashCommandBuilder()
  .setName('shop')
  .setDescription('Buy and sell items for gold (free, does not use your action)');

const goldOf = (db, me) => getQty(db, requirePlayer(db, me).id, coinsItemId(db));
const toShops = () => button(cid('shop', 'home'), '◀ Shops');

const until = (c) => (c.ends_at ? ` · until <t:${Math.floor(Date.parse(c.ends_at) / 1000)}:f>` : '');
export const changeLines = (changes) => changes.map((c) => `${c.percent > 0 ? '📈' : '📉'} ${describeChange(c)}` +
  `${c.reason ? ` (*${c.reason}*)` : ''}${until(c)}`).join('\n');

export function shopsView(db, me, notice = null) {
  const shops = listShops(db);
  const isOpen = shops.filter((s) => s.state === 'open');
  const changes = activeChanges(db);
  return view(
    card(COLORS.gold,
      text(`## 🏪 Shops${notice ? `\n${notice}` : ''}\n💰 **Your gold:** ${formatCoins(goldOf(db, me))}\n` +
        "-# Buying and selling is free: it doesn't use your daily action."),
      line(),
      text(shops.map((s) => `**${s.name}**${s.description ? `\n${s.description}` : ''}` +
        (s.state === 'locked' ? `\n${lockedText(s.project)}` : '')).join('\n\n').slice(0, 2500) || '*No shops yet.*'),
      changes.length && line(),
      changes.length && text(`**Prices right now**\n${changeLines(changes)}`.slice(0, 1000))),
    ...chunk(isOpen.map((s) => button(cid('shop', 'pk', 'open', 'buy', s.id), `🛒 ${s.name}`.slice(0, 80), ButtonStyle.Primary))),
    isOpen.length > 0 && row(new StringSelectMenuBuilder().setCustomId(chatId('talk')).setPlaceholder('🗣️ Talk to a shopkeeper: haggle, or ask for help…')
      .addOptions(isOpen.slice(0, 25).map((s) => ({ label: s.name.slice(0, 100), value: String(s.id) })))),
    isOpen.length > 0 && row(new StringSelectMenuBuilder().setCustomId(cid('shop', 'sellto')).setPlaceholder('💰 Sell my items to…')
      .addOptions(isOpen.slice(0, 25).map((s) => ({ label: s.name.slice(0, 100), value: String(s.id) })))),
    row(open('inventory'), open('trade'), open('chat')),
  );
}

function chunk(buttons) {
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push(row(buttons.slice(i, i + 5)));
  return rows;
}

const traded = (r) => r.lines.map((l) => `**${showQty(l.item, l.qty)}**`).join(', ');

addMode('buy', { ns: 'shop', role: null, mine: true, unlimited: true, noGold: true, price: true, color: COLORS.gold, verb: '🛒 Buy',
  title: (d, db) => `🛒 ${openShop(db, d).name}`,
  rows: (db, me, d) => { requirePlayer(db, me); openShop(db, d); return shopStock(db, d).map((i) => ({ ...i, have: i.stock })); },
  hint: 'Prices are for one. Pick what you want, then press Buy.',
  empty: 'Nothing for sale right now.',
  extra: (d) => [button(chatId('ask', 'haggle', d), '🗣️ Haggle'), button(chatId('ask', 'help', d), '🙋 Ask for help')],
  back: toShops,
  finish: (interaction, { db }, { dest, items, total }) => {
    const r = buy(db, interaction.user.id, dest, items, total);
    clearPicked(interaction.user.id, 'buy', dest);
    return interaction.update(pickerView(db, interaction.user.id, 'buy', dest,
      `✅ You bought ${traded(r)} for **${formatCoins(r.total)}**. You have ${formatCoins(r.gold)} left.`));
  } });

addMode('sell', { ns: 'shop', role: null, mine: true, noGold: true, price: true, color: COLORS.green, verb: '💰 Sell',
  title: (d, db) => `💰 Sell to ${openShop(db, d).name}`,
  rows: (db, me, d) => { openShop(db, d); return sellable(db, me, d); },
  hint: 'Prices are what you get for one.',
  empty: "You have nothing the shop wants.",
  back: toShops,
  finish: (interaction, { db }, { dest, items, total }) => {
    const r = sell(db, interaction.user.id, dest, items, total);
    clearPicked(interaction.user.id, 'sell', dest);
    return interaction.update(pickerView(db, interaction.user.id, 'sell', dest,
      `✅ You sold ${traded(r)} for **${formatCoins(r.total)}**. You have ${formatCoins(r.gold)} now.`));
  } });

export async function execute(interaction, { db }) {
  await interaction.reply(shopsView(db, interaction.user.id));
}

export async function handleWidget(interaction, ctx) {
  const [, action] = interaction.customId.split(':');
  if (action === 'open') return interaction.reply(shopsView(ctx.db, interaction.user.id));
  if (action === 'home') return interaction.update(shopsView(ctx.db, interaction.user.id));
  if (action === 'sellto') return interaction.update(pickerView(ctx.db, interaction.user.id, 'sell', interaction.values[0], null, { fresh: true }));
  if (action === 'pk') return pickerWidget(interaction, ctx);
}
