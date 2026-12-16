// Screens for DMs and admins: the player card (inventory, PCs, today's action, give/take, bans),
// the hub fund card (admins add or take), and the staff log.
import {
  ActionRowBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, UserSelectMenuBuilder,
} from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, line, row, table, text, view } from '../ui/kit.js';
import { getStatus, finishCraftNow, resetAction } from '../game/actions.js';
import { dmGive } from '../game/inventory.js';
import { formatCoins } from '../game/money.js';
import { listCharacters, requirePlayer } from '../game/players.js';
import { formatWait } from '../game/time.js';
import {
  banCharacter, banPlayer, deleteCharacter, getCharacter, getContribution, recentContributions, revertContribution, hubGive, hubItems, hubTake, logAction, playerItems,
  recentLog, renamePlayer, showQty, takeFromPlayer, unbanCharacter, unbanPlayer,
} from '../game/staff.js';
import { GameError } from '../game/errors.js';
import { isAdmin, requireAdmin, requireDm } from './util.js';
import { fundProjects } from '../projectWatch.js';

const ts = (sqlTime, style) => `<t:${Math.floor(Date.parse(`${sqlTime.replace(' ', 'T')}Z`) / 1000)}:${style}>`;
const OTHER = 'other';

// A pop-up form. fields: [id, label, { value, placeholder, required, max, long }]
export function form(id, title, fields) {
  return new ModalBuilder().setCustomId(id).setTitle(title.slice(0, 45)).addComponents(fields.map(([key, label, o = {}]) => {
    const t = new TextInputBuilder().setCustomId(key).setLabel(label.slice(0, 45))
      .setStyle(o.long ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(o.required ?? true).setMaxLength(o.max ?? 100);
    if (o.value != null && o.value !== '') t.setValue(String(o.value));
    if (o.placeholder) t.setPlaceholder(o.placeholder);
    return new ActionRowBuilder().addComponents(t);
  }));
}

// ---- the player card -------------------------------------------------------------------

function todayText(s, now) {
  if (s.craft) return `🔨 Crafting **${s.craft.recipe_name}**, ready in ${formatWait(s.craftReadyAt - now)}.`;
  if (s.action) {
    return `✅ Used today's action: ${s.action.kind === 'craft' ? `crafted ${s.action.recipe_name}`
      : s.action.item_name ? `gathered ${s.action.qty ?? 1} ${s.action.item_name}` : 'a secret discovery'}.`;
  }
  return '🟢 Action still free today.';
}

export function playerCard(db, discordId, { admin = false, clock, notice = null }) {
  const now = new Date();
  const player = requirePlayer(db, discordId, 'That player');
  const s = getStatus(db, discordId, { now, ...clock });
  const items = playerItems(db, player.id);
  const coins = items.find((i) => i.name === 'Coins')?.qty ?? 0;
  const goods = items.filter((i) => i.name !== 'Coins');
  const pcs = listCharacters(db, player.id);
  const shown = goods.slice(0, 20);
  const pcLine = (c) => `• ${c.banned_at ? '🚫 ' : ''}**${c.name}**` + (c.sheet_url ? ` · [sheet](<${c.sheet_url}>)` : '') +
    (c.banned_at ? ` · banned${c.ban_reason ? `: ${c.ban_reason}` : ''}` : '');

  const pcMenu = admin && pcs.length ? new StringSelectMenuBuilder().setCustomId(cid('dm', 'pc', discordId))
    .setPlaceholder('Manage a PC (ban, delete)…')
    .addOptions(pcs.slice(0, 25).map((c) => ({ label: `${c.banned_at ? '🚫 ' : ''}${c.name}`.slice(0, 100), value: String(c.id) }))) : null;

  return view(
    card(player.banned_at ? COLORS.red : COLORS.blue,
      text(`## 🧑 ${player.name}\n<@${discordId}>` + (notice ? `\n${notice}` : '') +
        (player.banned_at ? `\n🚫 **Banned** since ${ts(player.banned_at, 'D')}${player.ban_reason ? `: ${player.ban_reason}` : ''}` : '')),
      text(`**Today:** ${todayText(s, now)}`),
      line(),
      text(`**💰 Gold:** ${formatCoins(coins)}\n` + (goods.length
        ? table(shown.map((i) => ({ name: i.name, qty: i.qty })), [{ key: 'name', title: 'Item', max: 26 }, { key: 'qty', title: 'Qty', align: 'right' }]) +
          (goods.length > shown.length ? `-# …and ${goods.length - shown.length} more` : '')
        : '*No items.*')),
      line(),
      text(`**PCs (${pcs.length}):**\n${pcs.length ? pcs.map(pcLine).join('\n') : '*None yet.*'}`)),
    row(
      button(cid('dm', 'give', discordId), '🎁 Give', ButtonStyle.Success),
      button(cid('dm', 'take', discordId), '➖ Take', ButtonStyle.Danger, !items.length),
      button(cid('dm', 'reset', discordId), '↩️ Undo action', ButtonStyle.Secondary, !s.action && !s.craft),
      button(cid('dm', 'finish', discordId), '⏩ Finish craft', ButtonStyle.Secondary, !s.craft),
      button(cid('dm', 'card', discordId), '🔄'),
    ),
    admin && row(
      button(cid('dm', 'rename', discordId), '✏️ Rename'),
      player.banned_at ? button(cid('dm', 'unban', discordId), '✅ Unban player', ButtonStyle.Success)
        : button(cid('dm', 'ban', discordId), '🚫 Ban player', ButtonStyle.Danger),
      button(cid('dm', 'log', discordId, 0), '📒 Log'),
    ),
    pcMenu && row(pcMenu),
  );
}

// Pick what to take: everything they have (Coins first). Over 25 items, the last option lets the DM type it.
function takeView(db, discordId) {
  const player = requirePlayer(db, discordId, 'That player');
  const items = playerItems(db, player.id);
  const options = items.slice(0, items.length > 25 ? 24 : 25).map((i) => ({
    label: i.name === 'Coins' ? 'Gold' : i.name.slice(0, 100), value: String(i.id),
    description: `Has ${i.name === 'Coins' ? formatCoins(i.qty) : i.qty}`.slice(0, 100) }));
  if (items.length > 25) options.push({ label: 'Something else (type it)…', value: OTHER });
  return view(
    card(COLORS.red, text(`## ➖ Take from ${player.name}\nPick the item, then say how many (or "all").`)),
    row(new StringSelectMenuBuilder().setCustomId(cid('dm', 'takepick', discordId)).setPlaceholder('What to take…').addOptions(options)),
    row(button(cid('dm', 'card', discordId), '◀ Back')),
  );
}

function pcView(db, discordId, id, notice = null) {
  const c = getCharacter(db, id);
  return view(
    card(c.banned_at ? COLORS.red : COLORS.blue,
      text(`## 👤 ${c.name}\nPlayed by <@${c.discord_id}>` + (c.sheet_url ? ` · [sheet](<${c.sheet_url}>)` : '') +
        (notice ? `\n${notice}` : '') +
        (c.banned_at ? `\n🚫 **Banned** since ${ts(c.banned_at, 'D')}${c.ban_reason ? `: ${c.ban_reason}` : ''}. ` +
          "They can't sign up for quests and don't count as a PC for voting." : ''))),
    row(
      c.banned_at ? button(cid('dm', 'pcunban', discordId, c.id), '✅ Unban', ButtonStyle.Success)
        : button(cid('dm', 'pcban', discordId, c.id), '🚫 Ban', ButtonStyle.Danger),
      button(cid('dm', 'pcdel', discordId, c.id), '🗑️ Delete', ButtonStyle.Danger),
      button(cid('dm', 'card', discordId), '◀ Back'),
    ),
  );
}

// ---- the log ---------------------------------------------------------------------------

export function logView(db, { page = 0, target = null, back = null }) {
  const r = recentLog(db, { page, target });
  const p = Math.min(page, r.pages - 1);
  const lines = r.rows.map((e) => `${ts(e.at, 'd')} ${ts(e.at, 't')} · <@${e.actor_id}> **${e.action}**` +
    (e.target_id ? ` → <@${e.target_id}>` : '') + (e.details ? `: ${e.details}` : ''));
  const ns = target ? ['dm', 'log', target] : ['admin', 'log'];
  return view(
    card(COLORS.stone, text(`## 📒 Staff log${target ? ` for <@${target}>` : ''}\n` +
      (lines.length ? lines.join('\n') : '*Nothing logged yet.*')),
    text(`-# Newest first · page ${p + 1}/${r.pages} · ${r.total} entries`)),
    row(
      button(cid(...ns, p - 1), '◀', ButtonStyle.Secondary, p <= 0),
      button(cid(...ns, p + 1), '▶', ButtonStyle.Secondary, p >= r.pages - 1),
      back,
    ),
  );
}

// ---- the hub fund (admins) ----------------------------------------------------------------

export function hubAdminView(db, notice = null) {
  const items = hubItems(db);
  const coins = items.find((i) => i.name === 'Coins')?.qty ?? 0;
  const goods = items.filter((i) => i.name !== 'Coins');
  const shown = goods.slice(0, 25);
  return view(
    card(COLORS.gold, text('## 🏦 Hub fund (admin)' + (notice ? `\n${notice}` : '')),
      text(`**💰 Gold:** ${formatCoins(coins)}\n` + (goods.length
        ? table(shown.map((i) => ({ name: i.name, qty: i.qty })), [{ key: 'name', title: 'Item', max: 26 }, { key: 'qty', title: 'Qty', align: 'right' }]) +
          (goods.length > shown.length ? `-# …and ${goods.length - shown.length} more` : '')
        : '*No items.*'))),
    row(
      button(cid('admin', 'hubgive'), '➕ Add to the fund', ButtonStyle.Success),
      button(cid('admin', 'hubtake'), '➖ Take from the fund', ButtonStyle.Danger, !items.length),
      button(cid('admin', 'log', 0), '📒 Log'),
    ),
  );
}

function hubTakeView(db) {
  const items = hubItems(db);
  const options = items.slice(0, items.length > 25 ? 24 : 25).map((i) => ({
    label: i.name === 'Coins' ? 'Gold' : i.name.slice(0, 100), value: String(i.id),
    description: `The fund has ${i.name === 'Coins' ? formatCoins(i.qty) : i.qty}`.slice(0, 100) }));
  if (items.length > 25) options.push({ label: 'Something else (type it)…', value: OTHER });
  return view(
    card(COLORS.red, text('## ➖ Take from the hub fund\nPick the item, then say how many (or "all").')),
    row(new StringSelectMenuBuilder().setCustomId(cid('admin', 'hubpick')).setPlaceholder('What to take…').addOptions(options)),
    row(button(cid('admin', 'hub'), '◀ Back')),
  );
}

// ---- forms ---------------------------------------------------------------------------------

const itemName = (db, id) => db.prepare('SELECT name FROM items WHERE id = ?').get(Number(id))?.name;
const amountHint = { placeholder: 'A number, "3 gp 5 sp" for gold, or "all"', max: 40 };

function amountForm(id, db, itemId, have) {
  if (itemId === OTHER) {
    return form(id, 'Take what?', [['item', 'Item name'], ['amount', 'How many', amountHint]]);
  }
  const name = itemName(db, itemId);
  return form(id, `Take ${name === 'Coins' ? 'gold' : name}`.slice(0, 45),
    [['amount', `How many? (there are ${name === 'Coins' ? formatCoins(have) : have})`, amountHint]]);
}

const giveForm = (id, title) => form(id, title, [
  ['item', 'Item ("gold" for money)', { placeholder: 'Iron Ore, gold…' }],
  ['amount', 'How many', { placeholder: 'A number, or "3 gp 5 sp" for gold', max: 40 }],
]);

// ---- /dm widgets ------------------------------------------------------------------------------

export const PLAYER_ACTIONS = new Set(['card', 'give', 'giveform', 'take', 'takepick', 'takeform', 'reset', 'finish',
  'rename', 'renameform', 'ban', 'banform', 'unban', 'pc', 'pcban', 'pcbanform', 'pcunban', 'pcdel', 'pcdelyes', 'log']);
const ADMIN_ONLY = new Set(['rename', 'renameform', 'ban', 'banform', 'unban', 'pc', 'pcban', 'pcbanform', 'pcunban',
  'pcdel', 'pcdelyes', 'log']);

export async function playerWidget(interaction, { db, config, clock }) {
  const [, action, target, extra] = interaction.customId.split(':');
  requireDm(interaction, config);
  if (ADMIN_ONLY.has(action)) requireAdmin(interaction, config);
  const admin = isAdmin(interaction, config);
  const me = interaction.user.id;
  const f = (k) => interaction.fields.getTextInputValue(k);
  const log = (what, details) => logAction(db, me, what, { target, details });
  const back = (notice) => interaction.update(playerCard(db, target, { admin, clock, notice }));

  switch (action) {
    case 'card': return back();
    case 'give': return interaction.showModal(giveForm(cid('dm', 'giveform', target), 'Give items or gold'));
    case 'giveform': {
      const r = dmGive(db, target, f('item'), f('amount'));
      log('give', showQty(r.item, r.qty));
      return back(`🎁 Gave **${showQty(r.item, r.qty)}**. They now have ${showQty(r.item, r.total)}.`);
    }
    case 'take': return interaction.update(takeView(db, target));
    case 'takepick': {
      const id = interaction.values[0];
      const p = requirePlayer(db, target, 'That player');
      const have = id === OTHER ? 0 : playerItems(db, p.id).find((i) => i.id === Number(id))?.qty ?? 0;
      return interaction.showModal(amountForm(cid('dm', 'takeform', target, id), db, id, have));
    }
    case 'takeform': {
      const name = extra === OTHER ? f('item') : itemName(db, extra);
      if (!name) throw new GameError('That item no longer exists.');
      const r = takeFromPlayer(db, target, name, f('amount'));
      log('take', showQty(r.item, r.qty));
      return back(`➖ Took **${showQty(r.item, r.qty)}**. They have ${showQty(r.item, r.total)} left.`);
    }
    case 'reset': {
      const r = resetAction(db, target, { ...clock });
      const what = r.action.kind === 'craft' ? `craft (${r.action.recipe_name ?? 'recipe'}), ingredients refunded` : 'gather, item taken back';
      log('undo action', what);
      return back(`↩️ Undid their ${what}. Their action is free again.`);
    }
    case 'finish': {
      const r = finishCraftNow(db, target, { ...clock });
      const d = r.delivered[0];
      log('finish craft', `${d.recipe_name} → +${d.output_qty} ${d.output_name}`);
      const user = await interaction.client.users.fetch(target).catch(() => null);
      const sent = await user?.send(`📦 A DM finished your **${d.recipe_name}**: +${d.output_qty} ${d.output_name}. Check 🎒 Inventory.`)
        .then(() => true).catch(() => false);
      return back(`⏩ Finished **${d.recipe_name}**: +${d.output_qty} ${d.output_name}.` +
        (sent ? ' They got a DM about it.' : " I couldn't DM them, so tell them yourself."));
    }
    case 'rename': {
      const p = requirePlayer(db, target, 'That player');
      return interaction.showModal(form(cid('dm', 'renameform', target), 'Rename player', [['name', 'Name', { value: p.name, max: 60 }]]));
    }
    case 'renameform': {
      const r = renamePlayer(db, target, f('name'));
      log('rename player', `${r.old} → ${r.player.name}`);
      return back(`✏️ Renamed from **${r.old}**.`);
    }
    case 'ban': return interaction.showModal(form(cid('dm', 'banform', target), 'Ban this player',
      [['reason', 'Reason (they will see it)', { required: false, max: 200, long: true }]]));
    case 'banform': {
      const p = banPlayer(db, target, f('reason'));
      log('ban player', p.ban_reason);
      return back("🚫 Banned. They can't use the player commands until you unban them.");
    }
    case 'unban':
      unbanPlayer(db, target);
      log('unban player');
      return back('✅ Unbanned.');
    case 'pc': return interaction.update(pcView(db, target, interaction.values[0]));
    case 'pcban': return interaction.showModal(form(cid('dm', 'pcbanform', target, extra), 'Ban this PC',
      [['reason', 'Reason (shown to the player)', { required: false, max: 200, long: true }]]));
    case 'pcbanform': {
      const c = banCharacter(db, extra, f('reason'));
      log('ban PC', c.name + (c.ban_reason ? `: ${c.ban_reason}` : ''));
      return interaction.update(pcView(db, target, extra, '🚫 Banned.'));
    }
    case 'pcunban': {
      const c = unbanCharacter(db, extra);
      log('unban PC', c.name);
      return interaction.update(pcView(db, target, extra, '✅ Unbanned.'));
    }
    case 'pcdel': {
      const c = getCharacter(db, extra);
      return interaction.update(view(
        card(COLORS.red, text(`## 🗑️ Delete ${c.name}?\nThis removes the PC and their quest sign-ups. It can't be undone ` +
          "(a backup is made every day). The player's items and gold are not touched: they belong to the player.")),
        row(button(cid('dm', 'pcdelyes', target, c.id), 'Delete', ButtonStyle.Danger), button(cid('dm', 'card', target), 'Cancel'))));
    }
    case 'pcdelyes': {
      const c = deleteCharacter(db, extra);
      log('delete PC', c.name);
      return back(`🗑️ Deleted **${c.name}**.`);
    }
    case 'log':
      return interaction.update(logView(db, { page: Math.max(0, Number(extra) || 0), target,
        back: button(cid('dm', 'card', target), '◀ Back') }));
    default:
  }
}

// ---- /admin widgets (hub fund, log) ------------------------------------------------------------

export const ADMIN_WIDGETS = new Set(['hub', 'hubgive', 'hubgiveform', 'hubtake', 'hubpick', 'hubtakeform', 'log']);

export async function adminWidget(interaction, ctx) {
  const { db } = ctx;
  const [, action, extra] = interaction.customId.split(':');
  const me = interaction.user.id;
  const f = (k) => interaction.fields.getTextInputValue(k);
  switch (action) {
    case 'hub': return interaction.update(hubAdminView(db));
    case 'hubgive': return interaction.showModal(giveForm(cid('admin', 'hubgiveform'), 'Add to the hub fund'));
    case 'hubgiveform': {
      const r = hubGive(db, f('item'), f('amount'));
      logAction(db, me, 'hub add', { details: showQty(r.item, r.qty) });
      await interaction.update(hubAdminView(db, `➕ Added **${showQty(r.item, r.qty)}**. The fund has ${showQty(r.item, r.total)}.`));
      return fundProjects(ctx); // an approved project may be affordable now
    }
    case 'hubtake': return interaction.update(hubTakeView(db));
    case 'hubpick': {
      const id = interaction.values[0];
      const have = id === OTHER ? 0 : hubItems(db).find((i) => i.id === Number(id))?.qty ?? 0;
      return interaction.showModal(amountForm(cid('admin', 'hubtakeform', id), db, id, have));
    }
    case 'hubtakeform': {
      const name = extra === OTHER ? f('item') : itemName(db, extra);
      if (!name) throw new GameError('That item no longer exists.');
      const r = hubTake(db, name, f('amount'));
      logAction(db, me, 'hub take', { details: showQty(r.item, r.qty) });
      return interaction.update(hubAdminView(db, `➖ Took **${showQty(r.item, r.qty)}**. The fund has ${showQty(r.item, r.total)} left.`));
    }
    case 'log': return interaction.update(logView(db, { page: Math.max(0, Number(extra) || 0), back: button(cid('admin', 'hub'), '🏦 Hub fund') }));
    default:
  }
}

// ---- reverting contributions (DMs) ----------------------------------------------------------

export function contributionsView(db, discordId = null, notice = null) {
  const list = recentContributions(db, { discordId });
  const lines = list.map((c) => `${c.revertible ? '↩️' : '🔒'} ${ts(c.at, 'd')} ${ts(c.at, 't')} · <@${c.discord_id}> gave ` +
    `**${showQty({ name: c.item_name }, c.qty)}**` + (c.revertible ? '' : ` · the hub only has ${showQty({ name: c.item_name }, c.hub_has)} now`));
  const revertible = list.filter((c) => c.revertible);
  const filter = new UserSelectMenuBuilder().setCustomId(cid('dm', 'contribfilter')).setPlaceholder('Filter by player…');
  return view(
    card(COLORS.gold,
      text(`## 🤝 Latest contributions${discordId ? ` by <@${discordId}>` : ''}` + (notice ? `\n${notice}` : '')),
      text(lines.length ? lines.join('\n') : '*No contributions yet.*'),
      text('-# The last 10. ↩️ can be reverted; 🔒 can\'t, because the hub no longer has all of it (probably spent on a project).')),
    revertible.length && row(new StringSelectMenuBuilder().setCustomId(cid('dm', 'contribpick', discordId))
      .setPlaceholder('Revert a contribution…')
      .addOptions(revertible.map((c) => ({ value: String(c.id),
        label: `${c.player_name}: ${showQty({ name: c.item_name }, c.qty)}`.slice(0, 100),
        description: `#${c.id} · ${c.at.slice(0, 16)} UTC` })))),
    row(filter),
    discordId && row(button(cid('dm', 'contribs'), '✖ Show everyone')),
  );
}

export async function contributionWidget(interaction, { db, config }) {
  requireDm(interaction, config);
  const [, action, extra, id] = interaction.customId.split(':');
  const who = extra || null;
  switch (action) {
    case 'contribs': return interaction.update(contributionsView(db, who));
    case 'contribfilter': return interaction.update(contributionsView(db, interaction.values[0]));
    case 'contribpick': {
      const c = getContribution(db, interaction.values[0]);
      return interaction.update(view(
        card(COLORS.red, text(`## ↩️ Revert this contribution?\n<@${c.discord_id}> gave **${showQty({ name: c.item_name }, c.qty)}** ` +
          `on ${ts(c.at, 'f')}.\nIt goes back from the hub fund to their inventory, and off the top contributors list.`)),
        row(button(cid('dm', 'contribyes', who ?? '', c.id), 'Revert it', ButtonStyle.Danger), button(cid('dm', 'contribs', who ?? ''), 'Cancel'))));
    }
    case 'contribyes': {
      const c = revertContribution(db, id);
      logAction(db, interaction.user.id, 'revert contribution', { target: c.discord_id, details: showQty({ name: c.item_name }, c.qty) });
      return interaction.update(contributionsView(db, who,
        `✅ Gave **${showQty({ name: c.item_name }, c.qty)}** back to <@${c.discord_id}>.`));
    }
    default:
  }
}
export const CONTRIB_ACTIONS = new Set(['contribs', 'contribfilter', 'contribpick', 'contribyes']);
