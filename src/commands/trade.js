// /trade: swap items and gold with another player, or give them a gift. Free: no action used.
// Pick a player → build both lists with the item picker → send. The other player gets a DM with
// Accept and Decline; the same offer also waits in their /trade, in case their DMs are closed.
import { SlashCommandBuilder, StringSelectMenuBuilder, UserSelectMenuBuilder } from 'discord.js';
import {
  acceptTrade, closeTrade, getTrade, listOf, OFFER_DAYS, offerTrade, tradePartner, tradesOf,
} from '../game/trades.js';
import { GameError } from '../game/errors.js';
import { ButtonStyle, button, card, cid, COLORS, line, note, open, row, text, view } from '../ui/kit.js';
import { addMode, clearPicked, pickedItems, pickerView, pickerWidget } from './picker.js';
import { showQty } from '../game/staff.js';
import { form } from './staff-ui.js';
import { dmTradeWidget } from './trade-dm.js';
import { requireDm } from './util.js';

export const data = new SlashCommandBuilder()
  .setName('trade')
  .setDescription('Trade items and gold with another player, or give a gift (free, no action used)')
  .addUserOption((o) => o.setName('player').setDescription('Who to trade with (leave empty to see your offers)'));

const tr = (action, ...args) => cid('trade', action, ...args);
const toBuild = (dest) => button(tr('build', dest), '◀ Back to the trade');

const mode = (extra) => ({ ns: 'trade', role: null, setAmounts: false, allowEmpty: true, back: toBuild,
  finish: (interaction, { db }, { dest }) => interaction.update(buildView(db, interaction.user.id, dest)), ...extra });
addMode('tgive', mode({ source: 'player', mine: true, color: COLORS.green, verb: '✅ Done', title: (d) => `📤 What you give <@${d}>`,
  empty: 'You have nothing to give yet.' }));
addMode('twant', mode({ source: 'catalog', color: COLORS.blue, verb: '✅ Done', title: (d) => `📥 What you want from <@${d}>`,
  hint: "Leave it empty to make a gift. The bot doesn't show you what they have." }));

const ago = (iso) => `<t:${Math.floor(Date.parse(iso) / 1000)}:R>`;
const names = (db, list) => list.map(([id, qty]) => showQty(db.prepare('SELECT name FROM items WHERE id = ?').get(id), qty)).join(', ');
// What it means for the reader: "You give X · you get Y"
const terms = (t, me) => {
  const mine = t.from_discord === me;
  return `you give **${listOf(mine ? t.give : t.want)}**, you get **${listOf(mine ? t.want : t.give)}**`;
};
const other = (t, me) => (t.from_discord === me ? t.to_discord : t.from_discord);

export function tradesView(db, me, notice = null) {
  const { incoming, outgoing, past } = tradesOf(db, me);
  const section = (title, list) => list.length && text(`**${title}**\n${list.map((t) =>
    `\`#${t.id}\` <@${other(t, me)}>${t.shop_name ? ` (${t.shop_name})` : ''}: ${terms(t, me)}${t.note ? ` · *${t.note}*` : ''} · ${ago(t.created_at)}`).join('\n')}`.slice(0, 1300));
  const icon = { accepted: '✅', declined: '❌', cancelled: '🚫', expired: '⌛' };
  const waiting = [...incoming, ...outgoing];
  return view(
    card(COLORS.gold,
      text(`## 🔁 Trades${notice ? `\n${notice}` : ''}\n-# Trading is free: it doesn't use your daily action. Offers last ${OFFER_DAYS} days.`),
      line(),
      section('📥 Offers for you', incoming), section('📤 Your offers', outgoing),
      !waiting.length && text('*No offers waiting.*'),
      past.length && line(),
      past.length && text(`**Before**\n${past.map((t) => `${icon[t.status]} <@${other(t, me)}>: ${terms(t, me)}`).join('\n')}`.slice(0, 1000))),
    waiting.length && row(new StringSelectMenuBuilder().setCustomId(tr('pick')).setPlaceholder('Open an offer…')
      .addOptions(waiting.map((t) => ({ label: `#${t.id} ${t.from_discord === me ? `to ${t.to_name}` : `from ${t.from_name}`}`.slice(0, 100), value: String(t.id) })))),
    row(new UserSelectMenuBuilder().setCustomId(tr('with')).setPlaceholder('New trade or gift: pick a player…')),
    row(open('inventory')),
  );
}

function offerView(db, id, me, notice = null) {
  const t = getTrade(db, id);
  if (![t.from_discord, t.to_discord].includes(me)) throw new GameError("That trade isn't yours.");
  return view(
    card(COLORS.gold, text(`## 🔁 Trade with <@${other(t, me)}>${notice ? `\n${notice}` : ''}\n` +
      `**You give:** ${listOf(t.from_discord === me ? t.give : t.want)}\n**You get:** ${listOf(t.from_discord === me ? t.want : t.give)}` +
      `${t.note ? `\n*${t.note}*` : ''}\n-# Offered ${ago(t.created_at)}.`)),
    row(answerButtons(t, me), button(tr('home'), '◀ Trades')),
  );
}

// The offer as the other player gets it, by DM or in a conversation. `from`: a DM's shop, or whoever offers.
const offerMessage = (t, from = `<@${t.from_discord}>`) => ({
  content: `🔁 <@${t.to_discord}>, ${from} offers you a trade: ${terms(t, t.to_discord)}.${t.note ? `\n*${t.note}*` : ''}`.slice(0, 1900),
  components: [row(answerButtons(t, t.to_discord), open('trade'))] });

const answerButtons = (t, me) => (t.status !== 'open' ? [] : t.to_discord === me
  ? [button(tr('yes', t.id), '✅ Accept', ButtonStyle.Success), button(tr('no', t.id), '❌ Decline', ButtonStyle.Danger)]
  : [button(tr('no', t.id), '🚫 Cancel offer', ButtonStyle.Danger)]);

export function buildView(db, me, dest, notice = null) {
  tradePartner(db, me, dest);
  const give = pickedItems(me, 'tgive', dest);
  const want = pickedItems(me, 'twant', dest);
  return view(
    card(COLORS.gold,
      text(`## 🔁 Trade with <@${dest}>${notice ? `\n${notice}` : ''}`),
      text(`**You give:** ${names(db, give) || '*nothing yet*'}\n**You want:** ${names(db, want) || '*nothing: it will be a gift*'}`.slice(0, 3000)),
      text(want.length ? '-# They get your offer and can accept or decline it. Nothing moves until they accept.' : '-# A gift arrives right away.')),
    row(
      button(tr('pk', 'open', 'tgive', dest), '📤 What you give', ButtonStyle.Primary),
      button(tr('pk', 'open', 'twant', dest), '📥 What you want', ButtonStyle.Primary),
    ),
    row(button(tr('send', dest), want.length ? '✉️ Send the offer' : '🎁 Send the gift', ButtonStyle.Success, !give.length),
      button(tr('drop', dest), '🗑️ Forget it')),
  );
}

// Tells a player by DM. Returns whether it arrived.
async function tell(interaction, discordId, message) {
  const user = await interaction.client.users.fetch(discordId).catch(() => null);
  return Boolean(await user?.send(message).then(() => true).catch(() => false));
}

export async function execute(interaction, { db }) {
  const who = interaction.options.getUser('player');
  await interaction.reply(who ? buildView(db, interaction.user.id, who.id) : tradesView(db, interaction.user.id));
}

export async function handleWidget(interaction, ctx) {
  const { db } = ctx;
  const [, action, arg] = interaction.customId.split(':');
  const me = interaction.user.id;
  if (action.startsWith('dm')) {
    requireDm(interaction, ctx.config);
    return dmTradeWidget(interaction, ctx, { offerMessage });
  }
  switch (action) {
    case 'open': return interaction.reply(tradesView(db, me));
    case 'home': return interaction.update(tradesView(db, me));
    case 'pk': return pickerWidget(interaction, ctx);
    case 'with': return interaction.update(buildView(db, me, interaction.values[0]));
    case 'build': return interaction.update(buildView(db, me, arg));
    case 'pick': return interaction.update(offerView(db, interaction.values[0], me));
    case 'drop':
      for (const m of ['tgive', 'twant']) clearPicked(me, m, arg);
      return interaction.update(tradesView(db, me));
    case 'send':
      return interaction.showModal(form(tr('sendform', arg), 'Send', [['note', 'A message (optional)', { required: false, max: 200 }]]));
    case 'sendform': {
      const t = offerTrade(db, me, arg, { give: pickedItems(me, 'tgive', arg), want: pickedItems(me, 'twant', arg),
        note: interaction.fields.getTextInputValue('note') });
      for (const m of ['tgive', 'twant']) clearPicked(me, m, arg);
      const gift = t.status === 'accepted';
      const extra = t.note ? `\n*${t.note}*` : '';
      const sent = await tell(interaction, arg, gift
        ? note(`🎁 <@${me}> gave you **${listOf(t.give)}**.${extra}`.slice(0, 1900), 'inventory', 'trade')
        : offerMessage(t));
      return interaction.update(tradesView(db, me, (gift ? `🎁 You gave <@${arg}> **${listOf(t.give)}**.` : `✉️ Offer sent to <@${arg}>.`) +
        (sent ? '' : ` I couldn't DM them, so tell them${gift ? '' : ' to look in 🔁 Trade'}.`)));
    }
    case 'yes': case 'no': {
      const t = action === 'yes' ? acceptTrade(db, arg, me) : closeTrade(db, arg, me);
      const what = { accepted: '✅ accepted', declined: '❌ declined', cancelled: '🚫 cancelled' }[t.status];
      // a message in DMs is a plain one: it can't turn into a card, so its text just changes
      const inDm = !interaction.message?.flags?.has?.(64);
      const done = t.status === 'accepted' ? `✅ Done: ${terms(t, me)}.` : `Trade ${what}.`;
      if (inDm) await interaction.update({ content: `🔁 Trade between <@${t.to_discord}> and ${t.shop_name ? `**${t.shop_name}**` : `<@${t.from_discord}>`}. ${t.chat_id ? `<@${t.to_discord}>: ` : ''}${done}`.slice(0, 1900),
        components: [row(open('inventory'), open('trade'))], allowedMentions: { parse: [] } });
      else await interaction.update(tradesView(db, me, done));
      await tell(interaction, other(t, me), note(`🔁 <@${me}> ${what} ${t.status === 'cancelled' ? 'their' : 'your'} trade offer: ${terms(t, other(t, me))}.`.slice(0, 1900), 'inventory', 'trade'));
      return undefined;
    }
    default:
  }
}
