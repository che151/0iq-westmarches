// One item picker for every "move items" screen: search or browse by type, pick up to 5 items at a time,
// say how many, build a list, then do it all at once. Discord forms can't suggest anything while you type,
// so the picking happens in dropdowns.
//
// Modes:
//   give       DM → a player          (any item from the catalog)
//   take       a player → nowhere     (from that player's inventory)
//   hubadd     admin → the hub fund   (any item)
//   hubtake    the hub fund → nowhere (from the fund)
//   contribute a player → the hub fund (from their own inventory; free, no action used)
//   projcost   a DM sets what a hub project costs (any item; the list replaces the old costs)
// Other screens add their own with addMode(): buying and selling (shop.js), trades (trade.js),
// quest rewards (quest.js) and secret discoveries (discoveries.js).
import {
  ActionRowBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, line, note, open, paginate, row, table, text, view } from '../ui/kit.js';
import { GameError } from '../game/errors.js';
import { addItem, removeItem } from '../game/inventory.js';
import { addToHub, removeFromHub } from '../game/hub.js';
import { formatCoins, parseCoins } from '../game/money.js';
import { requirePlayer } from '../game/players.js';
import { changeNotice, logAction, showQty } from '../game/staff.js';
import { transaction } from '../db/index.js';
import { isAdmin, requireAdmin, requireDm } from './util.js';
import { fundProjects } from '../projectWatch.js';
import { getCosts, getProject, replaceCosts } from '../game/projects.js';

const PAGE = 25; // a dropdown holds 25 options
const PICK = 5; // a form holds 5 fields: one "how many" per picked item

const MODES = {
  give: { ns: 'dm', role: 'dm', source: 'catalog', color: COLORS.green, verb: '🎁 Give',
    title: (d) => `🎁 Give to <@${d}>` },
  take: { ns: 'dm', role: 'dm', source: 'player', color: COLORS.red, verb: '➖ Take',
    title: (d) => `➖ Take from <@${d}>` },
  hubadd: { ns: 'dm', role: 'admin', source: 'catalog', color: COLORS.green, verb: '➕ Add',
    title: () => '➕ Add to the hub fund' },
  hubtake: { ns: 'dm', role: 'admin', source: 'hub', color: COLORS.red, verb: '➖ Take',
    title: () => '➖ Take from the hub fund' },
  contribute: { ns: 'contribute', role: null, source: 'player', mine: true, color: COLORS.gold, verb: '🤝 Contribute',
    title: () => '🤝 Contribute to the hub fund' },
  projcost: { ns: 'dm', role: 'dm', source: 'catalog', color: COLORS.gold, verb: '💾 Save costs', setAmounts: true,
    title: (d, db) => `💰 Costs of ${getProject(db, Number(d))?.name ?? 'a project'}` },
};

// Another screen's mode. On top of the fields above it can have:
//   mine      true: the items are the person's own, whatever `dest` is
//   rows(db, me, dest)      where the items come from, instead of `source`: [{ id, name, category, have, price? }]
//   unlimited true: rows only have a limit if `have` is set (0 = sold out), not the usual "what someone has"
//   extra(dest)             more buttons, next to the ◀ button
//   price     true: rows have a price (copper); the list shows a total
//   noGold    true: gold can't be picked
//   hint      a small line under the title
//   init(db, me, dest)      the list it starts with, as [[item id, how many]]
//   reason    { title, label, placeholder, long }: ask for a text before finishing
//   check(interaction, ctx, dest)   throws if this person may not do it
//   back(dest)              the ◀ button
//   finish(interaction, ctx, { dest, items, reason, total })   does it and answers the interaction
export function addMode(name, mode) {
  MODES[name] = mode;
}

// Forgets a list, e.g. once it was used.
export const clearPicked = (userId, mode, dest) => lists.delete(`${userId}|${mode}|${dest}`);
// What is on someone's list right now: [[item id, how many]].
export const pickedItems = (userId, mode, dest) => [...(lists.get(`${userId}|${mode}|${dest}`)?.items ?? [])];

// The list being built, per person and screen. Kept in memory: a restart just empties it.
const lists = new Map();
function state(userId, mode, dest) {
  const k = `${userId}|${mode}|${dest}`;
  let s = lists.get(k);
  if (!s || s.expires < Date.now()) {
    s = { items: new Map(), search: '', category: '', page: 0 };
    lists.set(k, s);
  }
  s.expires = Date.now() + 60 * 60 * 1000;
  return s;
}

const itemById = (db, id) => db.prepare('SELECT * FROM items WHERE id = ?').get(Number(id));
const coinsItem = (db) => db.prepare("SELECT * FROM items WHERE name = 'Coins'").get();

// Everything that can be picked from, with how many there are (null = unlimited).
function sourceRows(db, mode, dest, me) {
  const src = MODES[mode].source;
  if (MODES[mode].rows) return MODES[mode].rows(db, me, dest);
  if (src === 'catalog') return db.prepare('SELECT id, name, category, NULL AS have FROM items ORDER BY name').all();
  if (src === 'hub') {
    return db.prepare(`SELECT i.id, i.name, i.category, h.qty AS have FROM hub_inventory h JOIN items i ON i.id = h.item_id
      WHERE h.qty > 0 ORDER BY i.name`).all();
  }
  const player = MODES[mode].mine ? requirePlayer(db, me) : requirePlayer(db, dest, 'That player');
  return db.prepare(`SELECT i.id, i.name, i.category, pi.qty AS have FROM player_inventory pi JOIN items i ON i.id = pi.item_id
    WHERE pi.player_id = ? AND pi.qty > 0 ORDER BY i.name`).all(player.id);
}

const qtyText = (row, qty) => (row.name === 'Coins' ? formatCoins(qty) : String(qty));
const id = (mode, dest, action, extra) => cid(MODES[mode].ns, 'pk', action, mode, dest, extra);

// `fresh`: start from the mode's own list (init) instead of what was left on it.
export function pickerView(db, userId, mode, dest, notice = null, { fresh = false } = {}) {
  const m = MODES[mode];
  if (fresh && m.init) state(userId, mode, dest).items = new Map(m.init(db, userId, dest));
  const s = state(userId, mode, dest);
  const rows = sourceRows(db, mode, dest, userId);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const gold = rows.find((r) => r.name === 'Coins');
  const goods = rows.filter((r) => r.name !== 'Coins');
  const q = s.search.trim().toLowerCase();
  const found = goods.filter((r) => (!s.category || r.category === s.category)
    && (!q || r.name.toLowerCase().includes(q) || r.category.toLowerCase().includes(q)));
  const p = paginate(found, s.page, PAGE);
  const categories = [...new Set(goods.map((r) => r.category))].sort();
  const list = [...s.items].map(([itemId, qty]) => ({ item: byId.get(itemId) ?? itemById(db, itemId), qty })).filter((x) => x.item);
  const filters = [s.category && `type: ${s.category}`, s.search && `search: "${s.search}"`].filter(Boolean).join(' · ');
  const limited = m.source !== 'catalog' && (!m.unlimited || rows.some((r) => r.have != null));
  const options = p.items.filter((r) => r.have !== 0);
  const total = m.price ? list.reduce((n, x) => n + (x.item.price ?? 0) * x.qty, 0) : null;
  s.total = total;
  const canGold = !m.noGold && (m.source === 'catalog' || gold);

  const intro = list.length ? `**The list:**\n${list.map((x) => `• ${showQty(x.item, x.qty)}${m.price ? ` · ${formatCoins((x.item.price ?? 0) * x.qty)}` : ''}`).join('\n').slice(0, 1200)}` +
      (m.price ? `\n**Total: ${formatCoins(total)}**` : '')
    : rows.length ? `*Nothing picked yet.* ${categories.length > 1 ? 'Search or browse by type, then pick' : 'Pick'} ` +
        `up to ${PICK} items at a time and say how many${limited ? ' (or "all")' : ''}.`
      : m.empty ? m.empty : mode === 'contribute' ? "You have nothing to give yet." : 'There is nothing to take.';

  return view(
    card(m.color,
      text(`## ${m.title(dest, db)}` + (notice ? `\n${notice}` : '') +
        (m.setAmounts ? `\n-# Picking an item again changes its amount.${mode === 'projcost' ? ' **Save costs** replaces the old costs with this list.' : ''}` : '') +
        (m.hint ? `\n-# ${m.hint}` : '') +
        (mode === 'contribute' ? '\n-# Free: it doesn\'t use your daily action.' : '')),
      text(intro),
      p.items.length && line(),
      // the same items as in the dropdown below, readable at a glance
      p.items.length && text(table(p.items.map((r) => ({ name: r.name, have: r.have === 0 ? 'sold out' : r.have ?? '∞', type: r.category, price: m.price ? formatCoins(r.price) : null })), [
        { key: 'name', title: 'Item', max: 26 },
        ...(limited ? [{ key: 'have', title: m.unlimited ? 'Left' : 'Qty', align: 'right' }] : []),
        m.price ? { key: 'price', title: 'Price', align: 'right' } : { key: 'type', title: 'Type', max: 14 }])),
      rows.length && text(`-# ${found.length} item${found.length === 1 ? '' : 's'}${filters ? ` · ${filters}` : ''}` +
        (p.pages > 1 ? ` · page ${p.page + 1}/${p.pages}` : '') +
        (gold && limited ? ` · gold: ${formatCoins(gold.have)}` : ''))),
    options.length && row(new StringSelectMenuBuilder().setCustomId(id(mode, dest, 'pick'))
      .setPlaceholder(`Pick up to ${PICK} items…`).setMinValues(1).setMaxValues(Math.min(PICK, options.length))
      .addOptions(options.map((r) => ({ label: r.name.slice(0, 100), value: String(r.id),
        description: [m.unlimited && r.have != null ? `${r.have} left` : r.have, m.price && formatCoins(r.price), r.category].filter((x) => x != null && x !== false).join(' · ').slice(0, 100) })))),
    categories.length > 1 && row(new StringSelectMenuBuilder().setCustomId(id(mode, dest, 'type')).setPlaceholder('Browse by type…')
      .addOptions([{ label: 'All types', value: '*', default: !s.category },
        ...categories.slice(0, 24).map((c) => ({ label: c, value: c, default: c === s.category }))])),
    rows.length && row(
      goods.length > 0 && button(id(mode, dest, 'search'), '🔍 Search', ButtonStyle.Primary),
      (s.search || s.category) && button(id(mode, dest, 'clear'), '✖ Clear search'),
      p.pages > 1 && button(id(mode, dest, 'page', p.page - 1), '◀', ButtonStyle.Secondary, p.page === 0),
      p.pages > 1 && button(id(mode, dest, 'page', p.page + 1), '▶', ButtonStyle.Secondary, p.page >= p.pages - 1),
      canGold && button(id(mode, dest, 'gold'), '💰 Gold'),
    ),
    list.length && row(new StringSelectMenuBuilder().setCustomId(id(mode, dest, 'remove'))
      .setPlaceholder('Take something off the list…')
      .addOptions(list.slice(0, 25).map((x) => ({ label: showQty(x.item, x.qty).slice(0, 100), value: String(x.item.id) })))),
    row(
      button(id(mode, dest, 'go'), `${m.verb}${list.length ? ` (${list.length})` : ''}`, ButtonStyle.Success, !list.length && !m.setAmounts && !m.allowEmpty),
      list.length && button(id(mode, dest, 'empty'), '🗑️ Empty the list'),
      m.extra?.(dest),
      m.back ? m.back(dest) : mode === 'contribute' ? [open('hub'), open('projects')]
        : button(mode.startsWith('hub') ? cid('admin', 'hub') : mode === 'projcost' ? cid('admin', 'menu') : cid('dm', 'card', dest), '◀ Back'),
    ),
  );
}

function input(key, label, { value = '', placeholder = '', max = 40 } = {}) {
  const t = new TextInputBuilder().setCustomId(key).setLabel(label.slice(0, 45)).setStyle(TextInputStyle.Short)
    .setRequired(true).setMaxLength(max);
  if (value) t.setValue(value);
  if (placeholder) t.setPlaceholder(placeholder);
  return new ActionRowBuilder().addComponents(t);
}

// "5", or "all" when there's a limit; gold also takes "3 gp 5 sp".
function readQty(text, row) {
  const t = String(text).trim().toLowerCase();
  if (t === 'all' && row.have != null) return row.have;
  if (row.name === 'Coins') return parseCoins(t);
  const n = Number(t);
  if (!Number.isInteger(n) || n <= 0) {
    throw new GameError(`"${text}" for ${row.name}: write a whole number above 0${row.have != null ? ', or "all"' : ''}.`);
  }
  return n;
}

function addToList(s, row, qty, replace = false) {
  const total = (replace ? 0 : s.items.get(row.id) ?? 0) + qty;
  if (row.have != null && total > row.have) {
    throw new GameError(`There ${row.have === 1 ? 'is' : 'are'} only ${qtyText(row, row.have)}` +
      `${row.name === 'Coins' ? '' : ` ${row.name}`} (${qtyText(row, total)} on the list).`);
  }
  s.items.set(row.id, total);
}

// Moves everything on the list. Returns the lines for the message.
function commit(db, userId, mode, dest, s) {
  return transaction(db, () => {
    const player = ['give', 'take'].includes(mode) ? requirePlayer(db, dest, 'That player')
      : mode === 'contribute' ? requirePlayer(db, userId) : null;
    return [...s.items].map(([itemId, qty]) => {
      const item = itemById(db, itemId);
      if (mode === 'give') addItem(db, player.id, item.id, qty);
      else if (mode === 'take') removeItem(db, player.id, item.id, qty);
      else if (mode === 'hubadd') addToHub(db, item.id, qty);
      else if (mode === 'hubtake') removeFromHub(db, item.id, qty);
      else {
        removeItem(db, player.id, item.id, qty);
        addToHub(db, item.id, qty);
        db.prepare('INSERT INTO contributions (player_id, item_id, qty) VALUES (?, ?, ?)').run(player.id, item.id, qty);
      }
      return showQty(item, qty);
    });
  });
}

export async function pickerWidget(interaction, ctx) {
  const { db, config, clock } = ctx;
  // customId: <ns>:pk:<action>:<mode>:<dest>:<extra>
  const [, , action, mode, rawDest, extra] = interaction.customId.split(':');
  const m = MODES[mode];
  if (!m) return;
  if (m.role === 'dm') requireDm(interaction, config);
  if (m.role === 'admin') requireAdmin(interaction, config);
  const me = interaction.user.id;
  const dest = mode === 'contribute' ? me : rawDest; // players only ever contribute their own things
  m.check?.(interaction, ctx, dest);
  const s = state(me, mode, dest);
  const show = (notice) => interaction.update(pickerView(db, me, mode, dest, notice));
  const f = (k) => interaction.fields.getTextInputValue(k);
  const rowOf = (itemId) => sourceRows(db, mode, dest, me).find((r) => r.id === Number(itemId))
    ?? (m.source === 'catalog' ? itemById(db, itemId) : null);

  switch (action) {
    case 'open':
      if (mode === 'projcost') { // start from the current costs
        s.items = new Map(getCosts(db, Number(dest)).map((c) => [c.item_id, c.qty]));
      }
      if (m.init) s.items = new Map(m.init(db, me, dest));
      return show();
    case 'pick': {
      const picked = interaction.values.map(rowOf).filter(Boolean);
      return interaction.showModal(new ModalBuilder().setCustomId(id(mode, dest, 'qty', picked.map((r) => r.id).join(',')))
        .setTitle('How many?').addComponents(picked.map((r) => input(`q${r.id}`,
          r.have != null ? `${r.name} (there are ${r.have})` : r.name,
          { value: r.have != null ? '' : m.setAmounts ? qtyText(r, s.items.get(r.id) ?? 1) : '1',
            placeholder: r.have != null ? 'A number, or all' : '', max: 8 }))));
    }
    case 'qty': {
      const ids = String(extra).split(',').filter(Boolean);
      for (const itemId of ids) {
        const r = rowOf(itemId);
        if (!r) throw new GameError('One of those items is no longer there.');
        addToList(s, { ...r, have: r.have ?? null }, readQty(f(`q${itemId}`), { ...r, have: r.have ?? null }), m.setAmounts);
      }
      return show(`Added ${ids.length} item${ids.length === 1 ? '' : 's'} to the list.`);
    }
    case 'type':
      Object.assign(s, { category: interaction.values[0] === '*' ? '' : interaction.values[0], search: '', page: 0 });
      return show();
    case 'search':
      return interaction.showModal(new ModalBuilder().setCustomId(id(mode, dest, 'searchform')).setTitle('Search items')
        .addComponents(input('q', 'Part of the name, or a type', { value: s.search, placeholder: 'iron, gem, herb…', max: 50 })));
    case 'searchform':
      Object.assign(s, { search: f('q').trim(), category: '', page: 0 });
      return show();
    case 'clear':
      Object.assign(s, { search: '', category: '', page: 0 });
      return show();
    case 'page':
      s.page = Math.max(0, Number(extra) || 0);
      return show();
    case 'gold': {
      const gold = sourceRows(db, mode, dest, me).find((r) => r.name === 'Coins');
      return interaction.showModal(new ModalBuilder().setCustomId(id(mode, dest, 'goldform')).setTitle('Gold')
        .addComponents(input('amount', m.source === 'catalog' ? 'How much' : `How much (there is ${formatCoins(gold?.have ?? 0)})`,
          { placeholder: `3 gp 5 sp, 250 cp, or 3 for 3 gp${m.source === 'catalog' ? '' : ', or all'}` })));
    }
    case 'goldform': {
      const gold = m.source === 'catalog' ? { ...coinsItem(db), have: null } : sourceRows(db, mode, dest, me).find((r) => r.name === 'Coins');
      if (!gold) throw new GameError('There is no gold to take.');
      addToList(s, gold, readQty(f('amount'), gold), m.setAmounts);
      return show();
    }
    case 'remove':
      s.items.delete(Number(interaction.values[0]));
      return show();
    case 'empty':
      s.items.clear();
      return show();
    case 'go': {
      if (m.reason) {
        const t = new TextInputBuilder().setCustomId('reason').setLabel(m.reason.label).setRequired(m.reason.required ?? false)
          .setStyle(m.reason.long ? TextInputStyle.Paragraph : TextInputStyle.Short).setMaxLength(m.reason.long ? 1000 : 200);
        if (m.reason.placeholder) t.setPlaceholder(m.reason.placeholder);
        return interaction.showModal(new ModalBuilder().setCustomId(id(mode, dest, 'goform')).setTitle(m.reason.title)
          .addComponents(new ActionRowBuilder().addComponents(t)));
      }
      if (!s.items.size && !m.setAmounts && !m.allowEmpty) throw new GameError('The list is empty.');
      if (['give', 'take'].includes(mode)) {
        // ask for an optional reason first; the player sees it in their message
        return interaction.showModal(new ModalBuilder().setCustomId(id(mode, dest, 'goform')).setTitle(`${mode === 'give' ? 'Give' : 'Take'}: reason`)
          .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason')
            .setLabel('Reason (optional, the player sees it)').setStyle(TextInputStyle.Short).setRequired(false)
            .setMaxLength(200).setPlaceholder('The Drowned Lighthouse loot'))));
      }
    } // falls through: contributing and the hub fund don't ask for a reason
    case 'goform': {
      if (m.finish) {
        return m.finish(interaction, ctx, { dest, items: [...s.items], total: s.total,
          reason: action === 'goform' ? f('reason').trim() || null : null });
      }
      if (mode === 'projcost') {
        const r = replaceCosts(db, Number(dest), [...s.items].map(([itemId, qty]) => ({ item_id: itemId, qty })));
        s.items.clear();
        logAction(db, me, 'project costs', { details: `${r.project.name}: ${r.costs.map((c) => showQty({ name: c.name }, c.qty)).join(', ') || 'nothing'}` });
        await interaction.update(view(card(COLORS.green, text(`## 💰 Costs of ${r.project.name} saved
` +
          (r.costs.length ? r.costs.map((c) => `• ${showQty({ name: c.name }, c.qty)}`).join('\n') : 'It costs nothing now.'))),
        row(button(id(mode, dest, 'open'), '💰 Change again'), button(cid('admin', 'menu'), '◀ Menu'))));
        return fundProjects(ctx); // a queued project may be affordable now
      }
      if (!s.items.size) throw new GameError('The list is empty.');
      const why = action === 'goform' ? f('reason').trim() || null : null;
      const undoItems = [...s.items];
      const moved = commit(db, me, mode, dest, s);
      s.items.clear();
      const what = moved.map((g) => `**${g}**`).join(', ');
      if (mode !== 'contribute') {
        logAction(db, me, { give: 'give', take: 'take', hubadd: 'hub add', hubtake: 'hub take' }[mode],
          { target: ['give', 'take'].includes(mode) ? dest : null, details: moved.join(', ') + (why ? ` (${why})` : ''),
            undo: { type: mode, player: ['give', 'take'].includes(mode) ? dest : undefined, items: undoItems } });
      }
      let told = '';
      if (['give', 'take'].includes(mode)) {
        const user = await interaction.client.users.fetch(dest).catch(() => null);
        const sent = await user?.send(note(changeNotice(mode, me, what, why), 'inventory')).then(() => true).catch(() => false);
        told = sent ? ' They got a DM about it.' : " I couldn't DM them (their DMs may be closed).";
      }
      if (mode === 'contribute') {
        await show(`✅ You gave ${what} to the hub. Thank you!`);
        return fundProjects(ctx); // this may have been the last thing an approved project needed
      }
      if (mode.startsWith('hub')) {
        const { hubAdminView } = await import('./staff-ui.js');
        await interaction.update(hubAdminView(db, `${mode === 'hubadd' ? '➕ Added' : '➖ Took'} ${what}.`));
        if (mode === 'hubadd') await fundProjects(ctx);
        return;
      }
      const { playerCard } = await import('./staff-ui.js');
      return interaction.update(playerCard(db, dest, { admin: isAdmin(interaction, config), clock,
        notice: `${mode === 'give' ? '🎁 Gave' : '➖ Took'} ${what}.${told}` }));
    }
    default:
  }
}
