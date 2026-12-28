// The secret discoveries screen (DMs and admins): what players rolled a 100 on, waiting for someone to say
// what it was. Any DM can answer. Widgets: "admin:d:<action>:<arg>" (routed here from admin.js).
import { StringSelectMenuBuilder } from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, line, note, row, text, view } from '../ui/kit.js';
import { getDiscovery, openDiscoveries, requireOpen, resolvedDiscoveries, resolveDiscovery } from '../game/discoveries.js';
import { getItem } from '../game/catalog.js';
import { logAction, showQty } from '../game/staff.js';
import { addMode, clearPicked } from './picker.js';
import { form } from './staff-ui.js';
import { requireDm } from './util.js';

const d = (action, arg) => cid('admin', 'd', action, arg);
const ts = (iso) => `<t:${Math.floor(Date.parse(iso) / 1000)}:R>`;
const where = (x) => x.area_name ?? 'a place that is gone';

export function discoveriesView(db, notice = null) {
  const open = openDiscoveries(db);
  const past = resolvedDiscoveries(db);
  return view(
    card(COLORS.gold,
      text(`## ✨ Secret discoveries${notice ? `\n${notice}` : ''}\n-# A player rolled a 100 while gathering. Any DM can say what they found.`),
      line(),
      text(open.length ? open.map((x) => `\`#${x.id}\` <@${x.discord_id}> · ${where(x)} · ${ts(x.found_at)}${x.dm ? ` · for <@${x.dm}>` : ''}`).join('\n')
        : '*Nothing waiting.*'),
      past.length && line(),
      past.length && text(`**Resolved**\n${past.map((x) => `<@${x.discord_id}> · ${where(x)}: ${x.result.slice(0, 150)} (<@${x.resolved_by}>)`).join('\n')}`.slice(0, 2000))),
    open.length && row(new StringSelectMenuBuilder().setCustomId(d('pick')).setPlaceholder('Say what one was…')
      .addOptions(open.map((x) => ({ label: `#${x.id} ${x.player_name}`.slice(0, 100), value: String(x.id), description: where(x).slice(0, 100) })))),
    row(button(cid('admin', 'menu'), '◀ Menu')),
  );
}

function discoveryCard(db, id) {
  const x = getDiscovery(db, id);
  if (x.resolved_at) return discoveriesView(db, `<@${x.resolved_by}> already resolved that one.`);
  return view(
    card(COLORS.gold, text(`## ✨ What did <@${x.discord_id}> find?\n${x.activity_name ?? 'Gathering'} in **${where(x)}**, ${ts(x.found_at)}.\n` +
      '-# Give items or gold (with a text if you like), or only tell them something. They get a message. ' +
      'For an item that doesn\'t exist yet, create it first: it will be in the list.')),
    row(
      button(cid('dm', 'pk', 'open', 'found', x.id), '🎁 Items or gold', ButtonStyle.Success),
      button(d('tell', x.id), '📝 Only a text', ButtonStyle.Primary),
      button(cid('admin', 'it', 'new'), '➕ New item'),
      button(d('home'), '◀ Discoveries'),
    ),
  );
}

// Saves the answer and sends it to the player.
async function resolve(interaction, { db }, id, items, reason) {
  const what = items.map(([itemId, qty]) => showQty(getItem(db, itemId), qty)).join(', ');
  const x = resolveDiscovery(db, id, interaction.user.id, { items, result: [what, reason].filter(Boolean).join(': ') });
  logAction(db, interaction.user.id, 'discovery', { target: x.discord_id, details: `${where(x)}: ${x.result.slice(0, 300)}`,
    undo: items.length ? { type: 'give', player: x.discord_id, items } : null });
  const user = await interaction.client.users.fetch(x.discord_id).catch(() => null);
  const sent = await user?.send(note(`✨ Your secret discovery in **${where(x)}**${reason ? `\n${reason}` : ''}${what ? `\nYou got **${what}**.` : ''}`, 'inventory'))
    .then(() => true).catch(() => false);
  return interaction.update(discoveriesView(db, `✅ Resolved for <@${x.discord_id}>.` +
    (sent ? ' They got a message.' : " I couldn't DM them (their DMs may be closed), so tell them yourself.")));
}

addMode('found', { ns: 'dm', role: 'dm', source: 'catalog', color: COLORS.gold, verb: '🎁 Give',
  title: (id, db) => `✨ What ${getDiscovery(db, id).player_name} found`,
  check: (interaction, { db }, id) => requireOpen(db, id),
  reason: { title: 'What did they find?', label: 'The story (optional, the player reads it)', long: true,
    placeholder: 'Behind the waterfall, an old chest with a dragon seal…' },
  back: (id) => button(d('open', id), '◀ Back'),
  finish: (interaction, ctx, { dest, items, reason }) => {
    clearPicked(interaction.user.id, 'found', dest);
    return resolve(interaction, ctx, dest, items, reason);
  } });

export async function discoveriesWidget(interaction, ctx) {
  const { db, config } = ctx;
  requireDm(interaction, config);
  const [, , action, arg] = interaction.customId.split(':');
  const fromPanel = !interaction.message?.flags?.has?.(64);
  const show = (v) => (fromPanel ? interaction.reply(v) : interaction.update(v));
  switch (action) {
    case 'home': return show(discoveriesView(db));
    case 'pick': return show(discoveryCard(db, interaction.values[0]));
    case 'open': return show(discoveryCard(db, arg));
    case 'tell':
      requireOpen(db, arg);
      return interaction.showModal(form(d('tellform', arg), 'What did they find?', [['text', 'The player reads this', { long: true, max: 1000,
        placeholder: 'A half-burnt map of a cave under the old lighthouse…' }]]));
    case 'tellform': return resolve(interaction, ctx, arg, [], interaction.fields.getTextInputValue('text').trim());
    default:
  }
}
