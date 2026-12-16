// The "give" picker for DMs and admins: search or browse items, pick several at once, set how many,
// then give the whole list in one go. Used for giving to a player and for adding to the hub fund (admins).
// Discord forms can't suggest anything while you type, so the picking happens in dropdowns.
import {
  ActionRowBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, paginate, row, text, view } from '../ui/kit.js';
import { GameError } from '../game/errors.js';
import { addItem } from '../game/inventory.js';
import { addToHub } from '../game/hub.js';
import { parseCoins } from '../game/money.js';
import { requirePlayer } from '../game/players.js';
import { logAction, showQty } from '../game/staff.js';
import { transaction } from '../db/index.js';
import { requireAdmin, requireDm } from './util.js';
import { fundProjects } from '../projectWatch.js';

const PAGE = 25; // a dropdown holds 25 options
const PICK = 5; // a form holds 5 fields: one "how many" per picked item
const HUB = 'hub';

// The list being built, per DM and destination. Kept in memory: a restart just empties it.
const baskets = new Map();
const keyOf = (dmId, dest) => `${dmId}|${dest}`;
function basket(dmId, dest) {
  const k = keyOf(dmId, dest);
  let b = baskets.get(k);
  if (!b || b.expires < Date.now()) {
    b = { items: new Map(), search: '', category: '', page: 0 };
    baskets.set(k, b);
  }
  b.expires = Date.now() + 60 * 60 * 1000;
  return b;
}

const coins = (db) => db.prepare("SELECT * FROM items WHERE name = 'Coins'").get();
const itemById = (db, id) => db.prepare('SELECT * FROM items WHERE id = ?').get(Number(id));

function results(db, b) {
  const s = `%${b.search.trim()}%`;
  return db.prepare(`SELECT id, name, category FROM items WHERE name <> 'Coins'
    AND (? = '' OR category = ?) AND (name LIKE ? OR category LIKE ?) ORDER BY name`)
    .all(b.category, b.category, s, s);
}

export function giveView(db, dmId, dest, notice = null) {
  const b = basket(dmId, dest);
  const who = dest === HUB ? 'the hub fund' : `<@${dest}>`;
  if (dest !== HUB) requirePlayer(db, dest, 'That player');
  const list = [...b.items].map(([id, qty]) => ({ item: itemById(db, id), qty })).filter((x) => x.item);
  const found = results(db, b);
  const p = paginate(found, b.page, PAGE);
  const categories = db.prepare("SELECT DISTINCT category FROM items WHERE name <> 'Coins' ORDER BY category").all().map((r) => r.category);
  const filters = [b.category && `type: ${b.category}`, b.search && `search: "${b.search}"`].filter(Boolean).join(' · ');

  return view(
    card(COLORS.green,
      text(`## ${dest === HUB ? '➕ Add to the hub fund' : `🎁 Give to ${who}`}` + (notice ? `\n${notice}` : '')),
      text(list.length ? `**To give:**\n${list.map((x) => `• ${showQty(x.item, x.qty)}`).join('\n')}`
        : '*Nothing picked yet.* Search or browse by type, pick up to 5 items at a time, then say how many.'),
      text(`-# ${found.length} item${found.length === 1 ? '' : 's'}${filters ? ` · ${filters}` : ''}` +
        (p.pages > 1 ? ` · page ${p.page + 1}/${p.pages}` : ''))),
    found.length && row(new StringSelectMenuBuilder().setCustomId(cid('dm', 'basketpick', dest))
      .setPlaceholder(`Pick up to ${PICK} items…`).setMinValues(1).setMaxValues(Math.min(PICK, p.items.length))
      .addOptions(p.items.map((i) => ({ label: i.name.slice(0, 100), value: String(i.id), description: i.category })))),
    row(new StringSelectMenuBuilder().setCustomId(cid('dm', 'baskettype', dest)).setPlaceholder('Browse by type…')
      .addOptions([{ label: 'All types', value: '*', default: !b.category },
        ...categories.map((c) => ({ label: c, value: c, default: c === b.category }))])),
    row(
      button(cid('dm', 'basketsearch', dest), '🔍 Search', ButtonStyle.Primary),
      (b.search || b.category) && button(cid('dm', 'basketclearsearch', dest), '✖ Clear search'),
      p.pages > 1 && button(cid('dm', 'basketpage', dest, p.page - 1), '◀', ButtonStyle.Secondary, p.page === 0),
      p.pages > 1 && button(cid('dm', 'basketpage', dest, p.page + 1), '▶', ButtonStyle.Secondary, p.page >= p.pages - 1),
      button(cid('dm', 'basketgold', dest), '💰 Gold'),
    ),
    list.length && row(new StringSelectMenuBuilder().setCustomId(cid('dm', 'basketremove', dest))
      .setPlaceholder('Take something off the list…')
      .addOptions(list.slice(0, 25).map((x) => ({ label: showQty(x.item, x.qty).slice(0, 100), value: String(x.item.id) })))),
    row(
      button(cid('dm', 'basketgo', dest), `✅ Give ${list.length ? `(${list.length})` : ''}`.trim(), ButtonStyle.Success, !list.length),
      list.length && button(cid('dm', 'basketempty', dest), '🗑️ Empty the list'),
      button(cid('dm', dest === HUB ? 'baskethub' : 'card', dest), '◀ Back'),
    ),
  );
}

function input(id, label, { value = '', placeholder = '', max = 40 } = {}) {
  const t = new TextInputBuilder().setCustomId(id).setLabel(label.slice(0, 45)).setStyle(TextInputStyle.Short)
    .setRequired(true).setMaxLength(max);
  if (value) t.setValue(value);
  if (placeholder) t.setPlaceholder(placeholder);
  return new ActionRowBuilder().addComponents(t);
}

function wholeNumber(text, name) {
  const n = Number(String(text).trim());
  if (!Number.isInteger(n) || n <= 0) throw new GameError(`"${text}" for ${name}: write a whole number above 0.`);
  return n;
}

export const BASKET_ACTIONS = new Set(['basketpick', 'basketqty', 'baskettype', 'basketsearch', 'basketsearchform',
  'basketclearsearch', 'basketpage', 'basketgold', 'basketgoldform', 'basketremove', 'basketgo', 'basketempty', 'baskethub', 'basketopen']);

export async function basketWidget(interaction, ctx) {
  const { db, config } = ctx;
  const [, action, dest, extra] = interaction.customId.split(':');
  requireDm(interaction, config);
  if (dest === HUB) requireAdmin(interaction, config);
  const me = interaction.user.id;
  const b = basket(me, dest);
  const show = (notice) => interaction.update(giveView(db, me, dest, notice));
  const f = (k) => interaction.fields.getTextInputValue(k);

  switch (action) {
    case 'basketopen': return show();
    case 'basketpick': {
      const picked = interaction.values.map((id) => itemById(db, id)).filter(Boolean);
      return interaction.showModal(new ModalBuilder().setCustomId(cid('dm', 'basketqty', dest, picked.map((i) => i.id).join(',')))
        .setTitle('How many?').addComponents(picked.map((i) => input(`q${i.id}`, i.name, { value: '1', max: 6 }))));
    }
    case 'basketqty': {
      const ids = String(extra).split(',').filter(Boolean);
      for (const id of ids) {
        const item = itemById(db, id);
        const qty = wholeNumber(f(`q${id}`), item.name);
        b.items.set(item.id, (b.items.get(item.id) ?? 0) + qty);
      }
      return show(`Added ${ids.length} item${ids.length === 1 ? '' : 's'} to the list.`);
    }
    case 'baskettype':
      b.category = interaction.values[0] === '*' ? '' : interaction.values[0];
      b.search = '';
      b.page = 0;
      return show();
    case 'basketsearch':
      return interaction.showModal(new ModalBuilder().setCustomId(cid('dm', 'basketsearchform', dest)).setTitle('Search items')
        .addComponents(input('q', 'Part of the name, or a type', { value: b.search, placeholder: 'iron, gem, herb…', max: 50 })));
    case 'basketsearchform':
      b.search = f('q').trim();
      b.category = '';
      b.page = 0;
      return show();
    case 'basketclearsearch':
      Object.assign(b, { search: '', category: '', page: 0 });
      return show();
    case 'basketpage':
      b.page = Math.max(0, Number(extra) || 0);
      return show();
    case 'basketgold':
      return interaction.showModal(new ModalBuilder().setCustomId(cid('dm', 'basketgoldform', dest)).setTitle('Gold')
        .addComponents(input('amount', 'How much', { placeholder: '3 gp 5 sp, 250 cp, or 3 for 3 gp' })));
    case 'basketgoldform': {
      const c = coins(db);
      b.items.set(c.id, (b.items.get(c.id) ?? 0) + parseCoins(f('amount')));
      return show();
    }
    case 'basketremove':
      b.items.delete(Number(interaction.values[0]));
      return show();
    case 'basketempty':
      b.items.clear();
      return show();
    case 'baskethub': {
      const { hubAdminView } = await import('./staff-ui.js');
      return interaction.update(hubAdminView(db));
    }
    case 'basketgo': {
      if (!b.items.size) throw new GameError('The list is empty.');
      const given = transaction(db, () => {
        const player = dest === HUB ? null : requirePlayer(db, dest, 'That player');
        return [...b.items].map(([id, qty]) => {
          const item = itemById(db, id);
          if (player) addItem(db, player.id, item.id, qty);
          else addToHub(db, item.id, qty);
          return showQty(item, qty);
        });
      });
      b.items.clear();
      logAction(db, me, dest === HUB ? 'hub add' : 'give', { target: dest === HUB ? null : dest, details: given.join(', ') });
      const notice = `✅ Gave ${given.map((g) => `**${g}**`).join(', ')}.`;
      if (dest === HUB) {
        const { hubAdminView } = await import('./staff-ui.js');
        await interaction.update(hubAdminView(db, notice));
        return fundProjects(ctx); // an approved project may be affordable now
      }
      const { playerCard } = await import('./staff-ui.js');
      const { isAdmin } = await import('./util.js');
      return interaction.update(playerCard(db, dest, { admin: isAdmin(interaction, config), clock: ctx.clock, notice }));
    }
    default:
  }
}
