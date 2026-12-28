// /chat: conversations in character, in private channels. Players see theirs and their invitations; the staff
// screen (/admin → 💬 Conversations) has the requests from the shops and ✉️ writing to players.
// The buttons on the request posts and inside the channels come here too. The rules are in src/game/chats.js,
// the channels in src/chatRooms.js.
import { SlashCommandBuilder, StringSelectMenuBuilder, UserSelectMenuBuilder } from 'discord.js';
import {
  answerInvite, approveInvite, askShop, chatPlayers, chatsOf, closeChat, getChat, invite, listDefaults, markActive,
  MESSAGE_TYPES, openChats, playerDone, removePlayer, reopen, requireLive, stopDefault, takeAll, takeChat, writeLetter,
} from '../game/chats.js';
import { acceptDeal, addDeal, declineDeal, openShop, sellable, shopStock } from '../game/shop.js';
import {
  askApproval, chatId, chatTitle, dealMessage, dealText, deleteRoom, doneMessage, invitation, inviteButtons, playersText,
  postRequest, refreshPost, sayInChat, syncChat, tellUser,
} from '../chatRooms.js';
import { GameError } from '../game/errors.js';
import { getPlayer, requirePlayer } from '../game/players.js';
import { logAction, showQty } from '../game/staff.js';
import { ButtonStyle, button, card, cid, COLORS, line, note, open, row, text, view } from '../ui/kit.js';
import { addMode, clearPicked, pickedItems, pickerWidget } from './picker.js';
import { form } from './staff-ui.js';
import { isAdmin, isDm, requireDm } from './util.js';

export const data = new SlashCommandBuilder()
  .setName('chat')
  .setDescription('Your conversations in character, and your invitations');

const ts = (iso) => `<t:${Math.floor(Date.parse(iso) / 1000)}:R>`;
const toStaff = () => button(chatId('staff'), '◀ Conversations');

// ---- players ---------------------------------------------------------------------------

export function chatsView(db, me, notice = null) {
  const { inside, invited } = chatsOf(db, me);
  const lineOf = (c) => `**${chatTitle(c)}** · ${c.room_id ? `<#${c.room_id}>` : 'waiting for a DM'} · ${ts(c.created_at)}`;
  const waiting = inside.filter((c) => !c.room_id && c.kind !== 'letter');
  return view(
    card(COLORS.blue,
      text(`## 💬 Conversations${notice ? `\n${notice}` : ''}\n-# Talk in character with a shopkeeper or someone else a DM plays, in a private channel. ` +
        'Start one with a shop in 🏪 Shop.'),
      line(),
      text(inside.map(lineOf).join('\n').slice(0, 2500) || '*None right now.*'),
      ...invited.slice(0, 5).flatMap((c) => [line(), text(`**You're invited:** ${chatTitle(c)}, with <@${c.player_discord}>`), row(inviteButtons(c))])),
    waiting.length && row(new StringSelectMenuBuilder().setCustomId(chatId('withdraw')).setPlaceholder('I no longer need…')
      .addOptions(waiting.slice(0, 25).map((c) => ({ label: c.title, value: String(c.id) })))),
    row(open('shop'), open('inventory')),
  );
}

export function talkView(db, shopId) {
  const shop = openShop(db, shopId);
  return view(
    card(COLORS.gold, text(`## 🗣️ Talk at ${shop.name}\nA DM plays the shopkeeper and you talk in character, in a private channel. ` +
      '**Haggle** to get a better price, or **ask for help** with anything else.')),
    row(button(chatId('ask', 'haggle', shop.id), '🗣️ Haggle', ButtonStyle.Primary), button(chatId('ask', 'help', shop.id), '🙋 Ask for help', ButtonStyle.Primary),
      button(cid('shop', 'home'), '◀ Shops')),
  );
}

// ---- staff -----------------------------------------------------------------------------

const defaultText = (d) => (d.shop_name ? `🏪 ${d.shop_name}` : `🧑 ${d.player_name}`);

export function staffView(db, { me, admin = false }, notice = null) {
  const chats = openChats(db);
  const defaults = listDefaults(db);
  const mine = defaults.filter((d) => admin || d.dm_id === me);
  const state = (c) => (c.status === 'resolved' ? `🏁 done, <@${c.dm_id}> has to confirm` : c.dm_id ? `<@${c.dm_id}>` : '⏳ nobody has it');
  return view(
    card(COLORS.gold,
      text(`## 💬 Conversations in character${notice ? `\n${notice}` : ''}\n-# Shop requests from players, and letters from DMs. Each has its own private channel.`),
      line(),
      text(chats.map((c) => `**${chatTitle(c)}** · <@${c.player_discord}> · ${state(c)}${c.room_id ? ` · <#${c.room_id}>` : ''}`).join('\n').slice(0, 2400) || '*None right now.*'),
      defaults.length > 0 && line(),
      defaults.length > 0 && text(`**Who takes every request from…**\n${defaults.map((d) => `${defaultText(d)}: <@${d.dm_id}>`).join('\n')}`.slice(0, 900))),
    chats.length && row(new StringSelectMenuBuilder().setCustomId(chatId('pick')).setPlaceholder('Open one…')
      .addOptions(chats.map((c) => ({ label: `${c.player_name}: ${c.title}`.slice(0, 100), value: String(c.id) })))),
    mine.length && row(new StringSelectMenuBuilder().setCustomId(chatId('stop')).setPlaceholder('Stop taking every request from…')
      .addOptions(mine.slice(0, 25).map((d) => ({ label: defaultText(d).slice(0, 100), value: String(d.id) })))),
    row(button(chatId('letter'), '✉️ Write to a player', ButtonStyle.Success), button(cid('admin', 'menu'), '◀ Menu')),
  );
}

export function chatCard(db, id, me, notice = null) {
  const c = getChat(db, id);
  if (c.status === 'closed') return view(card(COLORS.stone, text(`## ${chatTitle(c)}\n${notice ? `${notice}\n` : ''}This conversation is over.`)), row(toStaff()));
  const mine = c.dm_id === me;
  const inside = chatPlayers(db, c.id).filter((p) => p.status !== 'out');
  const shop = c.kind !== 'letter';
  return view(
    card(COLORS.gold, text(`## 🛡️ ${chatTitle(c)}${notice ? `\n${notice}` : ''}\n` +
      `**Asked or written to:** <@${c.player_discord}>, ${ts(c.created_at)}\n**DM:** ${c.dm_id ? `<@${c.dm_id}>` : '*nobody yet*'}\n` +
      `**Channel:** ${c.room_id ? `<#${c.room_id}>` : '*none yet*'}\n**Players:** ${playersText(db, c)}\n\n${c.opening.slice(0, 1500)}`)),
    row(
      !mine && button(chatId('take', c.id, c.dm_id ?? ''), c.dm_id ? '🙋 Take it over' : '🙋 I take it', ButtonStyle.Success),
      c.dm_id && !c.room_id && c.status === 'open' && button(chatId('make', c.id), '🔁 Make the channel', ButtonStyle.Success),
      c.status === 'resolved' && button(chatId('back', c.id), '↩️ Bring the players back', ButtonStyle.Success),
      button(chatId('close', c.id), c.room_id ? '✅ Close and delete' : '❌ Close', ButtonStyle.Danger),
      toStaff(),
    ),
    shop && row(
      c.shop_id && button(chatId('allshop', c.id), '🏪 Take all from this shop'),
      button(chatId('allplayer', c.id), '🧑 Take all from this player')),
    shop && c.room_id && c.status === 'open' && row(
      button(chatId('pk', 'open', 'dealbuy', c.id), '🤝 Deal: they buy', ButtonStyle.Primary),
      button(chatId('pk', 'open', 'dealsell', c.id), '🤝 Deal: they sell', ButtonStyle.Primary)),
    c.room_id && c.status === 'open' && row(new UserSelectMenuBuilder().setCustomId(chatId('add', c.id)).setPlaceholder('Add a player, or bring one back…')),
    c.room_id && c.status === 'open' && inside.length > 0 && row(new StringSelectMenuBuilder().setCustomId(chatId('remove', c.id)).setPlaceholder('Take a player out…')
      .addOptions(inside.slice(0, 25).map((p) => ({ label: p.name.slice(0, 100), value: p.discord_id })))),
    c.dm_id && row(new UserSelectMenuBuilder().setCustomId(chatId('hand', c.id)).setPlaceholder('Hand it to another DM…')),
  );
}

// Deals: pick the items, then one price for all of it.
const dealMode = (side, extra) => ({ ns: 'chat', role: 'dm', noGold: true, verb: '🤝 Set the price',
  title: (id, db) => `🤝 ${side === 'buy' ? 'Sell to' : 'Buy from'} ${getChat(db, id).player_name}`,
  check: (interaction, { db }, id) => { if (requireLive(db, id).status !== 'open') throw new GameError('The players are done with that conversation.'); },
  reason: { title: 'One price for all of it', label: 'How much', required: true, placeholder: '25 gp, or 3 gp 5 sp' },
  back: (id) => button(chatId('mine', id), '◀ Back'),
  finish: async (interaction, ctx, { dest, items, reason }) => {
    const { db } = ctx;
    const c = requireLive(db, dest);
    const d = addDeal(db, interaction.user.id, { chatId: c.id, shopId: c.shop_id, playerId: c.player_id, side, items, price: reason });
    clearPicked(interaction.user.id, `deal${side}`, dest);
    logAction(db, interaction.user.id, 'deal', { target: d.discord_id, details: `${dealText(d).replace(/\*\*/g, '')}${d.shop_name ? ` (${d.shop_name})` : ''}` });
    await interaction.update(chatCard(db, c.id, interaction.user.id, '🤝 Deal sent. They can accept it in the channel or in 🏪 Shop.'));
    if (!await sayInChat(interaction.client, ctx, c.id, dealMessage(db, d.id), [d.discord_id])) await tellUser(interaction.client, d.discord_id, dealMessage(db, d.id));
  }, ...extra });
addMode('dealbuy', dealMode('buy', { color: COLORS.green, unlimited: true, price: true,
  rows: (db, me, id) => { const c = requireLive(db, id); return c.shop_id ? shopStock(db, c.shop_id).map((i) => ({ ...i, have: i.stock })) : []; },
  hint: "The shop's items at today's prices, for one. Next you set one price for the whole list.", empty: 'This shop has nothing for sale right now.' }));
addMode('dealsell', dealMode('sell', { color: COLORS.gold, price: true,
  rows: (db, me, id) => sellable(db, getChat(db, id).player_discord),
  hint: 'What the player has, at what the shops normally pay for one. Next you set one price for the whole list.', empty: 'They have nothing the shops want.' }));

// ---- writing to a player ------------------------------------------------------------------

const drafts = new Map(); // per DM, in memory
const draftOf = (me) => {
  if (!drafts.has(me)) drafts.set(me, { players: [], type: 'letter', dmId: me, title: null, text: null });
  return drafts.get(me);
};

function letterView(me, notice = null) {
  const d = draftOf(me);
  const type = MESSAGE_TYPES.find((t) => t.key === d.type);
  return view(
    card(COLORS.gold, text(`## ✉️ Write to a player${notice ? `\n${notice}` : ''}\n` +
      `**To:** ${d.players.map((p) => `<@${p}>`).join(', ') || '*pick who gets it*'}\n**What arrives:** ${type.icon} ${d.title ?? type.label}\n` +
      `**Who talks with them:** <@${d.dmId}>\n\n${d.text ? d.text.split('\n').map((l) => `> ${l}`).join('\n') : '*Nothing written yet.*'}\n` +
      '-# They get it in a private channel, where you can go on talking in character.')),
    row(new UserSelectMenuBuilder().setCustomId(chatId('lto')).setPlaceholder('Who gets it…').setMinValues(1).setMaxValues(5)),
    row(new StringSelectMenuBuilder().setCustomId(chatId('ltype')).setPlaceholder('What arrives…')
      .addOptions(MESSAGE_TYPES.map((t) => ({ label: t.label, value: t.key, emoji: t.icon, default: t.key === d.type })))),
    row(new UserSelectMenuBuilder().setCustomId(chatId('ldm')).setPlaceholder('Another DM talks with them (optional)…')),
    row(button(chatId('ltext'), d.text ? '✏️ Change the text' : '✏️ Write it', ButtonStyle.Primary),
      button(chatId('lsend'), '📨 Send', ButtonStyle.Success, !d.text || !d.players.length), toStaff()),
  );
}

// ---- after a change ----------------------------------------------------------------------

// Makes the channel if needed, tells whoever has to know, and updates the request post.
// `fresh`: a DM just got it. Returns a note for whoever pressed the button.
async function settle(interaction, ctx, id, { fresh = false } = {}) {
  const { db } = ctx;
  const { made, note: problem } = await syncChat(interaction.client, ctx, id);
  const c = getChat(db, id);
  if (made) {
    for (const p of chatPlayers(db, id).filter((x) => x.status === 'in')) {
      await tellUser(interaction.client, p.discord_id, note(c.kind === 'letter' ? `${chatTitle(c)} has arrived for you: <#${made}>`
        : `💬 The shopkeeper of **${c.shop_name ?? 'the shop'}** has time for you: <#${made}>`, 'chat'));
    }
  }
  if (fresh && c.dm_id !== interaction.user.id) {
    await tellUser(interaction.client, c.dm_id, { content: `🛡️ **${chatTitle(c)}** with <@${c.player_discord}> is yours` +
      `${c.room_id ? `: <#${c.room_id}>` : '. Its channel is missing: open it in /admin → 💬 Conversations'}` });
  }
  await refreshPost(interaction.client, ctx, id);
  return problem ?? (made ? `🔒 The channel: <#${made}>` : null);
}

async function close(interaction, ctx, id, why) {
  const { db } = ctx;
  const c = closeChat(db, id, why);
  logAction(db, interaction.user.id, 'conversation closed', { target: c.player_discord, details: `${c.title}${why ? `: ${why}` : ''}` });
  const problem = await deleteRoom(interaction.client, ctx, id);
  await refreshPost(interaction.client, ctx, id);
  return problem;
}

const memberIsDm = (interaction, id, config) => { const member = interaction.members?.get?.(id); return Boolean(member) && isDm({ member }, config); };

export async function execute(interaction, { db }) {
  await interaction.reply(chatsView(db, interaction.user.id));
}

const PLAYER_ACTIONS = new Set(['open', 'talk', 'ask', 'askform', 'withdraw', 'yes', 'no', 'invite', 'done', 'doneyes', 'deal']);

export async function handleWidget(interaction, ctx) {
  const { db, config } = ctx;
  const [, action, arg, extra] = interaction.customId.split(':');
  const me = interaction.user.id;
  const { client } = interaction;
  const f = (k) => interaction.fields.getTextInputValue(k);
  // buttons on public messages (posts, channels, panels) answer privately; private screens change in place
  const isPrivate = Boolean(interaction.message?.flags?.has?.(64));
  const show = (v) => (isPrivate ? interaction.update(v) : interaction.reply(v));
  const later = (v) => interaction.editReply(v); // the same message, once the channel work is done
  // making or deleting channels can take longer than the 3 seconds Discord waits
  const defer = () => (isPrivate ? interaction.deferUpdate() : interaction.deferReply({ flags: 64 }));
  if (!PLAYER_ACTIONS.has(action)) requireDm(interaction, config);
  const admin = isAdmin(interaction, config);
  const staff = isDm(interaction, config);

  switch (action) {
    // ---- players
    case 'open': return interaction.reply(chatsView(db, me));
    case 'talk': return show(talkView(db, arg ?? interaction.values[0]));
    case 'ask': {
      requirePlayer(db, me);
      openShop(db, extra);
      // what they had picked to buy there is a good start
      const picked = arg === 'haggle' ? pickedItems(me, 'buy', extra).map(([id, qty]) => showQty(db.prepare('SELECT name FROM items WHERE id = ?').get(id), qty)).join(', ') : '';
      return interaction.showModal(form(chatId('askform', arg, extra), arg === 'haggle' ? 'Haggle' : 'Ask for help', [
        ['text', arg === 'haggle' ? 'What do you want, and for how much?' : 'What do you need?', { long: true, max: 1000,
          value: picked && `I'd like ${picked}, but…`.slice(0, 1000), placeholder: arg === 'haggle' ? 'Five Iron Ingots, but 30 gp is all I have…' : 'I found this strange coin…' }]]));
    }
    case 'askform': {
      const c = askShop(db, me, extra, arg, f('text'));
      await defer();
      await postRequest(client, ctx, c.id);
      if (c.dm_id) await settle(interaction, ctx, c.id, { fresh: true });
      const now = getChat(db, c.id);
      return later(chatsView(db, me, now.room_id ? `✅ The shopkeeper is waiting for you: <#${now.room_id}>`
        : '✅ Asked. A DM will take it, and you get a message when the channel is ready.'));
    }
    case 'withdraw': {
      const c = playerDone(db, interaction.values[0], me);
      await interaction.update(chatsView(db, me, `Cancelled **${c.title}**.`));
      return refreshPost(client, ctx, c.id);
    }
    case 'yes': case 'no': {
      const c = answerInvite(db, arg, me, action === 'yes');
      await defer();
      const problem = await settle(interaction, ctx, c.id);
      const said = action === 'yes' ? `👋 <@${me}> joined.` : `<@${me}> doesn't want to join.`;
      if (!problem) await sayInChat(client, ctx, c.id, { content: said }, action === 'yes' ? [me] : []);
      return later(chatsView(db, me, problem ?? (action === 'yes' ? `✅ You're in: <#${c.room_id}>` : 'You said no.')));
    }
    case 'invite': case 'add': {
      const who = interaction.values[0];
      const status = invite(db, arg, me, who, { staff });
      const c = getChat(db, arg);
      await defer();
      let told = true;
      if (status === 'asked') await sayInChat(client, ctx, c.id, askApproval(c, who, me), [c.dm_id]);
      if (status === 'invited') told = await tellUser(client, who, invitation(c));
      if (status === 'in') await settle(interaction, ctx, c.id);
      const text_ = { asked: `✅ A DM has to approve <@${who}> first.`, in: `↩️ <@${who}> is back.`,
        invited: `✉️ Invited <@${who}>. They have to say yes.${told ? '' : " I couldn't DM them: tell them to use /chat."}` }[status];
      return later(action === 'add' ? chatCard(db, arg, me, text_) : view(card(COLORS.green, text(text_))));
    }
    case 'done':
      // a question first: they lose the channel right away
      return interaction.reply(view(card(COLORS.gold, text('## 🏁 Are you done?\nYou stop seeing this channel right away. The DM is told, and can bring you back if something is left to say.')),
        row(button(chatId('doneyes', arg), "🏁 Yes, I'm done", ButtonStyle.Danger))));
    case 'doneyes': {
      const c = playerDone(db, arg, me);
      await interaction.update(view(card(COLORS.green, text('✅ Done. Thanks for playing!'))));
      const problem = await settle(interaction, ctx, c.id);
      if (c.status === 'resolved') {
        await sayInChat(client, ctx, c.id, doneMessage(c), [c.dm_id]);
        await tellUser(client, c.dm_id, { content: `🏁 <@${me}> is done with **${chatTitle(c)}**. Confirm it or bring them back in <#${c.room_id}>.` });
      } else if (c.status === 'open') await sayInChat(client, ctx, c.id, { content: `👋 <@${me}> left the conversation.` });
      return problem ? interaction.followUp(view(card(COLORS.red, text(problem)))) : undefined;
    }
    case 'deal': {
      const yes = extra === 'yes';
      const d = yes ? acceptDeal(db, arg, me) : declineDeal(db, arg, me, { staff });
      const result = yes ? `✅ Deal done with <@${d.discord_id}>: ${dealText(d).replace('You', 'they')}.` : `❌ No deal: ${dealText(d).replace('You', 'they')}.`;
      // the message with the buttons changes, so nobody presses them again
      if (interaction.message?.flags?.has?.(64)) {
        const { shopsView } = await import('./shop.js');
        await interaction.update(shopsView(db, me, yes ? `✅ Deal done: ${dealText(d)}.` : '❌ Deal refused.'));
        if (d.chat_id) await sayInChat(client, ctx, d.chat_id, { content: result });
        return undefined;
      }
      return interaction.update({ content: result.slice(0, 2000), components: [], allowedMentions: { parse: [] } });
    }

    // ---- DMs
    case 'staff': return show(staffView(db, { me, admin }));
    case 'pick': return show(chatCard(db, interaction.values[0], me));
    case 'card': case 'mine': return show(chatCard(db, arg, me));
    case 'pk': return pickerWidget(interaction, ctx);
    case 'take': {
      const before = getChat(db, arg);
      const c = takeChat(db, arg, me, { from: extra });
      await defer();
      const said = await settle(interaction, ctx, c.id, { fresh: true });
      if (before.dm_id) await tellUser(client, before.dm_id, { content: `🛡️ <@${me}> took over **${chatTitle(c)}** with <@${c.player_discord}>.` });
      return later(chatCard(db, c.id, me, `✅ It's yours.${said ? `\n${said}` : ''}`));
    }
    case 'hand': {
      const who = interaction.values[0];
      if (!memberIsDm(interaction, who, config)) throw new GameError(`<@${who}> isn't a DM (the "${config.dmRoleName}" role).`);
      const c = takeChat(db, arg, who, { from: getChat(db, arg).dm_id });
      await defer();
      const said = await settle(interaction, ctx, c.id, { fresh: true });
      return later(chatCard(db, c.id, me, `✅ Now it's <@${who}>'s.${said ? `\n${said}` : ''}`));
    }
    case 'make': {
      await defer();
      const said = await settle(interaction, ctx, arg);
      return later(chatCard(db, arg, me, said));
    }
    case 'allshop': case 'allplayer': {
      const c = getChat(db, arg);
      const taken = takeAll(db, me, action === 'allshop' ? { shopId: c.shop_id } : { playerId: c.player_id });
      const what = action === 'allshop' ? `**${c.shop_name}**` : `<@${c.player_discord}>`;
      logAction(db, me, 'takes requests', { details: action === 'allshop' ? c.shop_name : c.player_name });
      await defer();
      const notes = [];
      for (const t of taken) notes.push(await settle(interaction, ctx, t.id, { fresh: true }));
      return later(staffView(db, { me, admin }, `✅ You take every request from ${what} from now on${taken.length ? `, and the ${taken.length} waiting` : ''}. ` +
        `Stop it below any time.${notes.filter(Boolean).length ? `\n${notes.filter(Boolean).join('\n')}` : ''}`.slice(0, 700)));
    }
    case 'stop': {
      const d = stopDefault(db, interaction.values[0], me, { admin });
      return show(staffView(db, { me, admin }, `✅ <@${d.dm_id}> no longer takes every request from **${d.shop_name ?? d.player_name}**. The ones they have stay theirs.`));
    }
    case 'approve': case 'refuse': {
      const p = approveInvite(db, arg, extra, action === 'approve');
      const c = getChat(db, arg);
      const told = action === 'approve' ? await tellUser(client, p.discord_id, invitation(c)) : true;
      return interaction.update({ components: [], allowedMentions: { parse: [] }, content: action === 'approve'
        ? `✉️ <@${me}> approved <@${p.discord_id}>. They have to say yes.${told ? '' : " I couldn't DM them: tell them to use /chat."}` : `❌ <@${me}> said no to inviting <@${p.discord_id}>.` });
    }
    case 'remove': {
      const p = removePlayer(db, arg, interaction.values[0]);
      await defer();
      const said = await settle(interaction, ctx, arg);
      return later(chatCard(db, arg, me, `✅ <@${p.discord_id}> is out.${said ? `\n${said}` : ''}`));
    }
    case 'back': {
      const c = reopen(db, arg);
      await defer();
      const problem = await settle(interaction, ctx, c.id);
      const players = chatPlayers(db, c.id).filter((p) => p.status === 'in').map((p) => p.discord_id);
      if (!problem) await sayInChat(client, ctx, c.id, { content: `↩️ ${players.map((p) => `<@${p}>`).join(' ')}, there is something left to say.` }, players);
      return later(chatCard(db, c.id, me, problem ?? '↩️ The players are back.'));
    }
    case 'keep':
      requireLive(db, arg);
      markActive(db, arg);
      return interaction.update({ content: `⏳ <@${me}> keeps this open.`, components: [], allowedMentions: { parse: [] } });
    case 'close': {
      const c = requireLive(db, arg);
      if (!c.room_id) {
        return interaction.showModal(form(chatId('closeform', c.id), 'Close it', [['why', 'Why (optional, the player reads it)',
          { required: false, max: 200, placeholder: 'The shop is closed for the holidays' }]]));
      }
      return show(view(card(COLORS.red, text(`## Close ${chatTitle(c)}?\nThis deletes <#${c.room_id}> and everything written in it. It can't be undone.`)),
        row(button(chatId('closeyes', c.id), '✅ Close and delete', ButtonStyle.Danger), button(chatId('card', c.id), '◀ Back'))));
    }
    case 'closeform': {
      const c = requireLive(db, arg);
      await defer();
      await close(interaction, ctx, c.id, f('why').trim() || null);
      await tellUser(client, c.player_discord, note(`💬 **${chatTitle(c)}** was closed.${f('why').trim() ? ` ${f('why').trim()}` : ''}`, 'chat'));
      return later(staffView(db, { me, admin }, `✅ Closed **${c.title}** and told <@${c.player_discord}>.`));
    }
    case 'closeyes': {
      requireLive(db, arg);
      await defer();
      // pressed inside the channel, the answer goes away with it
      const here = getChat(db, arg).room_id === interaction.channelId;
      const problem = await close(interaction, ctx, arg, null);
      return here && !problem ? undefined : later(staffView(db, { me, admin }, problem ?? '✅ Closed, and the channel is gone.'));
    }

    // ---- writing to a player
    case 'letter': drafts.delete(me); return show(letterView(me));
    case 'lto': {
      const bad = interaction.values.filter((id) => !getPlayer(db, id));
      if (bad.length) throw new GameError(`${bad.map((id) => `<@${id}>`).join(', ')} ${bad.length === 1 ? "isn't" : "aren't"} registered with the bot.`);
      draftOf(me).players = [...interaction.values];
      return show(letterView(me));
    }
    case 'ltype': Object.assign(draftOf(me), { type: interaction.values[0], title: null }); return show(letterView(me));
    case 'ldm':
      if (!memberIsDm(interaction, interaction.values[0], config)) throw new GameError(`<@${interaction.values[0]}> isn't a DM (the "${config.dmRoleName}" role).`);
      draftOf(me).dmId = interaction.values[0];
      return show(letterView(me));
    case 'ltext': {
      const d = draftOf(me);
      return interaction.showModal(form(chatId('ltextform'), 'What arrives', [
        ['title', 'What it is (players see this)', { value: d.title ?? MESSAGE_TYPES.find((t) => t.key === d.type).label, max: 80 }],
        ['text', 'What it says', { value: d.text, long: true, max: 1500, placeholder: 'Meet me at the old lighthouse at midnight. Come alone.' }]]));
    }
    case 'ltextform': Object.assign(draftOf(me), { title: f('title').trim(), text: f('text').trim() }); return show(letterView(me));
    case 'lsend': {
      const d = draftOf(me);
      const c = writeLetter(db, { createdBy: me, dmId: d.dmId, players: d.players,
        title: d.title ?? MESSAGE_TYPES.find((t) => t.key === d.type).label, text: d.text });
      drafts.delete(me);
      logAction(db, me, 'letter', { target: c.player_discord, details: `${c.title}: ${c.opening.slice(0, 200)}` });
      await defer();
      const said = await settle(interaction, ctx, c.id, { fresh: true });
      return later(chatCard(db, c.id, me, getChat(db, c.id).room_id ? `📨 Sent. ${said ?? ''}` : `⚠️ Not sent yet. ${said ?? ''} Then press 🔁 Make the channel.`));
    }
    default:
  }
}

