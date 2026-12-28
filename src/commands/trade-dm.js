// The DMs' trade wizard: offer a player items and gold for other items and gold. DMs have no inventory, so they can
// offer and ask for anything; the player can only accept if they have what's asked. Picking a shop makes its
// stock follow the trade. Opened from the staff menu, or from a conversation (then the offer is posted there).
// Widgets: "trade:dm<action>:<player>" (routed here from trade.js), checked for the DM role there.
import { StringSelectMenuBuilder, UserSelectMenuBuilder } from 'discord.js';
import { closeTrade, dmPartner, listOf, offerDmTrade, openDmTrades, stockOf } from '../game/trades.js';
import { getChat, insideIds } from '../game/chats.js';
import { listShops, pricer } from '../game/shop.js';
import { getItem } from '../game/catalog.js';
import { formatCoins } from '../game/money.js';
import { GameError } from '../game/errors.js';
import { logAction, showQty } from '../game/staff.js';
import { chatId, sayInChat, tellUser } from '../chatRooms.js';
import { ButtonStyle, button, card, cid, COLORS, line, note, open, row, text, view } from '../ui/kit.js';
import { addMode, clearPicked, pickedItems } from './picker.js';
import { form } from './staff-ui.js';

const tr = (action, ...args) => cid('trade', action, ...args);

// Which shop and conversation the offer being built belongs to, per DM and player. In memory, like the lists.
const drafts = new Map();
const draftOf = (me, who) => {
  const k = `${me}|${who}`;
  if (!drafts.has(k)) drafts.set(k, { shopId: null, chatId: null });
  return drafts.get(k);
};
function forget(me, who) {
  drafts.delete(`${me}|${who}`);
  for (const m of ['dgive', 'dwant']) clearPicked(me, m, who);
}

const mode = (extra) => ({ ns: 'trade', role: 'dm', source: 'catalog', allowEmpty: true, verb: '✅ Done',
  back: (who) => button(tr('dmbuild', who), '◀ Back to the trade'),
  finish: (interaction, { db }, { dest }) => interaction.update(dmBuildView(db, interaction.user.id, dest)), ...extra });
addMode('dgive', mode({ color: COLORS.green, title: (d) => `📤 What <@${d}> gets`, hint: 'Anything from the catalog.' }));
addMode('dwant', mode({ color: COLORS.blue, title: (d) => `📥 What <@${d}> gives`, hint: 'Anything. They can only accept if they have it.' }));

export function dmHomeView(db, notice = null) {
  const waiting = openDmTrades(db);
  return view(
    card(COLORS.gold,
      text(`## 🤝 Trade with a player${notice ? `\n${notice}` : ''}\n-# You can offer and ask for anything. The player accepts or declines.`),
      line(),
      text(waiting.map((t) => `\`#${t.id}\` <@${t.dm_id}>${t.shop_name ? ` (${t.shop_name})` : ''} → <@${t.to_discord}>: gives ${listOf(t.give)} for ${listOf(t.want)}`)
        .join('\n').slice(0, 2500) || '*No offers waiting for an answer.*')),
    row(new UserSelectMenuBuilder().setCustomId(tr('dmwith')).setPlaceholder('New trade: pick a player…')),
    waiting.length && row(new StringSelectMenuBuilder().setCustomId(tr('dmcancel')).setPlaceholder('Take an offer back…')
      .addOptions(waiting.map((t) => ({ label: `#${t.id} to ${t.to_name}`.slice(0, 100), value: String(t.id), description: listOf(t.give).slice(0, 100) })))),
    row(button(cid('admin', 'menu'), '◀ Menu')),
  );
}

export function dmBuildView(db, me, who, notice = null) {
  dmPartner(db, me, who);
  const d = draftOf(me, who);
  const [give, want] = ['dgive', 'dwant'].map((m) => pickedItems(me, m, who).map(([id, qty]) => ({ item: getItem(db, id), qty })));
  const shops = listShops(db, { all: true });
  const shop = shops.find((s) => s.id === d.shopId);
  const stock = shop ? stockOf(db, shop.id, give.map((g) => g.item.id)) : new Map();
  const price = pricer(db);
  // what the lists are worth at today's prices, to compare with what was agreed
  const worth = (list, side) => list.filter((x) => x.item.name !== 'Coins').reduce((n, x) => n + (price(x.item, shop?.id)[side] ?? 0) * x.qty, 0);
  const items = (list, none) => list.map((x) => `${showQty(x.item, x.qty)}${stock.has(x.item.id) ? ` *(the shop has ${stock.get(x.item.id)})*` : ''}`).join(', ') || none;
  const usual = [worth(give, 'buy') && `players usually pay ${formatCoins(worth(give, 'buy'))} for what they get`,
    worth(want, 'sell') && `shops usually pay ${formatCoins(worth(want, 'sell'))} for what they give`].filter(Boolean).join('; ');
  return view(
    card(COLORS.gold,
      text(`## 🤝 Trade with <@${who}>${notice ? `\n${notice}` : ''}`),
      text(`**They get:** ${items(give, '*nothing yet*')}\n**They give:** ${items(want, '*nothing: it will be a gift*')}`.slice(0, 2800) +
        `\n**With:** ${shop ? `🏪 ${shop.name}, and its stock follows` : 'no shop'}${usual ? `\n-# At normal prices, ${usual}.` : ''}`)),
    row(button(tr('pk', 'open', 'dgive', who), '📤 What they get', ButtonStyle.Primary), button(tr('pk', 'open', 'dwant', who), '📥 What they give', ButtonStyle.Primary)),
    shops.length && row(new StringSelectMenuBuilder().setCustomId(tr('dmshop', who)).setPlaceholder('With a shop (optional)…')
      .addOptions([{ label: 'No shop', value: '0', default: !shop },
        ...shops.slice(0, 24).map((s) => ({ label: s.name.slice(0, 100), value: String(s.id), default: s.id === shop?.id }))])),
    row(button(tr('dmsend', who), want.length ? '✉️ Send the offer' : '🎁 Send the gift', ButtonStyle.Success, !give.length && !want.length),
      button(tr('dmdrop', who), '🗑️ Forget it'), d.chatId && button(chatId('card', d.chatId), '◀ Conversation')),
  );
}

const pickPlayerView = (db, c, ids) => view(
  card(COLORS.gold, text('## 🤝 Trade with whom?')),
  row(new StringSelectMenuBuilder().setCustomId(tr('dmchatwith', c.id)).setPlaceholder('Pick a player…')
    .addOptions(ids.map((id) => ({ label: db.prepare('SELECT name FROM players WHERE discord_id = ?').get(id).name.slice(0, 100), value: id })))),
  row(button(chatId('card', c.id), '◀ Conversation')),
);

export async function dmTradeWidget(interaction, ctx, { offerMessage }) {
  const { db } = ctx;
  const [, action, arg] = interaction.customId.split(':');
  const me = interaction.user.id;
  const show = (v) => (interaction.message?.flags?.has?.(64) ? interaction.update(v) : interaction.reply(v));

  // from a conversation: with its shop, and with the players in it
  const start = (c, who) => {
    if (draftOf(me, who).chatId !== c.id) forget(me, who);
    Object.assign(draftOf(me, who), { chatId: c.id, shopId: draftOf(me, who).shopId ?? c.shop_id });
    return show(dmBuildView(db, me, who));
  };
  switch (action) {
    case 'dmhome': return show(dmHomeView(db));
    case 'dmwith': {
      const who = interaction.values[0];
      dmPartner(db, me, who);
      if (draftOf(me, who).chatId) forget(me, who);
      return show(dmBuildView(db, me, who));
    }
    case 'dmchat': {
      const c = getChat(db, arg);
      const ids = insideIds(db, c);
      if (!ids.length) throw new GameError('No player is in that conversation now.');
      return ids.length === 1 ? start(c, ids[0]) : show(pickPlayerView(db, c, ids.slice(0, 25)));
    }
    case 'dmchatwith': return start(getChat(db, arg), interaction.values[0]);
    case 'dmbuild': return show(dmBuildView(db, me, arg));
    case 'dmshop':
      draftOf(me, arg).shopId = Number(interaction.values[0]) || null;
      return show(dmBuildView(db, me, arg));
    case 'dmdrop': forget(me, arg); return show(dmHomeView(db));
    case 'dmsend':
      return interaction.showModal(form(tr('dmsendform', arg), 'Send', [['note', 'A message (optional, they read it)', { required: false, max: 200 }]]));
    case 'dmsendform': {
      const d = draftOf(me, arg);
      const t = offerDmTrade(db, me, arg, { give: pickedItems(me, 'dgive', arg), want: pickedItems(me, 'dwant', arg), shopId: d.shopId,
        chatId: d.chatId, note: interaction.fields.getTextInputValue('note') });
      forget(me, arg);
      const gift = t.status === 'accepted';
      logAction(db, me, gift ? 'dm gift' : 'dm trade offer', { target: arg, details: `#${t.id}: gives ${listOf(t.give)} for ${listOf(t.want)}${t.shop_name ? ` (${t.shop_name})` : ''}`.slice(0, 500) });
      await interaction.update(dmHomeView(db, gift ? `🎁 <@${arg}> got **${listOf(t.give)}**.` : `✉️ Offer #${t.id} sent to <@${arg}>.`));
      const from = t.shop_name ? `**${t.shop_name}**` : `<@${me}>`;
      const message = gift ? note(`🎁 <@${arg}>, ${from} gave you **${listOf(t.give)}**.${t.note ? `\n*${t.note}*` : ''}`.slice(0, 1900), 'inventory')
        : offerMessage(t, from);
      const sent = (d.chatId && await sayInChat(interaction.client, ctx, d.chatId, message, [arg])) || await tellUser(interaction.client, arg, message);
      return sent ? undefined : interaction.followUp({ content: `I couldn't write to <@${arg}>. Tell them to look in ${gift ? '🎒 Inventory' : '🔁 Trade'}.`, flags: 64 });
    }
    case 'dmcancel': {
      const t = closeTrade(db, interaction.values[0], me, new Date(), { staff: true });
      await tellUser(interaction.client, t.to_discord, note(`🔁 The offer of **${listOf(t.give)}** for **${listOf(t.want)}** was taken back.`.slice(0, 1900), 'trade'));
      return show(dmHomeView(db, `🚫 Took back offer #${t.id}.`));
    }
    default:
  }
}
