// The staff log screen: what DMs and admins did, with filters (player, dates, kind) and Undo.
// Admins see everything. DMs see what they did, and what happened to players in their quests.
// Widgets: "admin:lg:<action>:<arg>" (routed here from admin.js).
import {
  ActionRowBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, UserSelectMenuBuilder,
} from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, line, note, row, text, view } from '../ui/kit.js';
import { GameError } from '../game/errors.js';
import { canUndo, getLogEntry, logActions, recentLog, undoEntry } from '../game/staff.js';
import { isAdmin, requireDm } from './util.js';

const lg = (action, arg) => cid('admin', 'lg', action, arg);
const ts = (time, style) => `<t:${Math.floor(Date.parse(time.includes('T') ? time : `${time.replace(' ', 'T')}Z`) / 1000)}:${style}>`;

// Filters per person, kept in memory (a restart clears them).
const filters = new Map();
const state = (userId) => {
  if (!filters.has(userId)) filters.set(userId, { page: 0, target: null, from: null, to: null, action: null });
  return filters.get(userId);
};

export function resetLogFilters(userId, changes = {}) {
  filters.set(userId, { page: 0, target: null, from: null, to: null, action: null, ...changes });
}

function entryLine(e, { me, admin }) {
  const body = `\`#${e.id}\` ${ts(e.at, 'd')} ${ts(e.at, 't')} · <@${e.actor_id}> **${e.action}**` +
    (e.target_id ? ` → <@${e.target_id}>` : '') + (e.details ? `: ${e.details}` : '');
  if (e.undone_at) return `~~${body}~~ *(undone)*`;
  return canUndo(e, { actorId: me, admin }) ? `${body} ↩️` : body;
}

export function logView(db, { me, admin, notice = null }) {
  const f = state(me);
  const r = recentLog(db, { ...f, viewer: admin ? null : me });
  f.page = r.page;
  const shown = [f.target && `player <@${f.target}>`, f.action && `“${f.action}”`,
    (f.from || f.to) && `${f.from ?? '…'} to ${f.to ?? 'today'}`].filter(Boolean);
  const undoable = r.rows.filter((e) => canUndo(e, { actorId: me, admin }));
  const kinds = logActions(db).slice(0, 24);
  return view(
    card(COLORS.stone,
      text('## 📒 Staff log' + (notice ? `\n${notice}` : '') +
        (admin ? '' : '\n-# What you did, and what happened to players in your quests.') +
        (shown.length ? `\n**Showing:** ${shown.join(' · ')}` : '')),
      line(),
      text(r.rows.length ? r.rows.map((e) => entryLine(e, { me, admin })).join('\n') : '*Nothing here.*'),
      text(`-# Newest first · page ${r.page + 1}/${r.pages} · ${r.total} entr${r.total === 1 ? 'y' : 'ies'} · ↩️ = you can undo it`)),
    row(new UserSelectMenuBuilder().setCustomId(lg('player')).setPlaceholder('Filter by player…')),
    kinds.length && row(new StringSelectMenuBuilder().setCustomId(lg('kind')).setPlaceholder('Filter by kind…')
      .addOptions([{ label: 'All kinds', value: '*', default: !f.action },
        ...kinds.map((k) => ({ label: `${k.action} (${k.n})`.slice(0, 100), value: k.action.slice(0, 100), default: f.action === k.action }))])),
    undoable.length && row(new StringSelectMenuBuilder().setCustomId(lg('undo')).setPlaceholder('↩️ Undo an entry…')
      .addOptions(undoable.slice(0, 25).map((e) => ({ label: `#${e.id} ${e.action}`.slice(0, 100),
        description: (e.details ?? '').slice(0, 100) || undefined, value: String(e.id) })))),
    row(
      button(lg('page', r.page - 1), '◀', ButtonStyle.Secondary, r.page <= 0),
      button(lg('page', r.page + 1), '▶', ButtonStyle.Secondary, r.page >= r.pages - 1),
      button(lg('dates'), '📅 Dates', ButtonStyle.Primary),
      shown.length && button(lg('clear'), '✖ Clear filters'),
      button(cid('admin', 'menu'), '◀ Menu'),
    ),
  );
}

// "2026-12-01", "1/12/2026" or "1/12" (this year) -> "2026-12-01"; empty -> null
export function parseDay(t, now = new Date()) {
  const s = String(t ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  let y; let mo; let d;
  if (m) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/))) [d, mo, y] = [+m[1], +m[2], m[3] ? +m[3] : now.getUTCFullYear()];
  else throw new GameError(`Write dates like 2026-12-01 or 1/12/2026 ("${s}").`);
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) throw new GameError(`"${s}" isn't a real date.`);
  return date.toISOString().slice(0, 10);
}

function datesModal(f) {
  const input = (id, label, value) => {
    const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(false)
      .setMaxLength(10).setPlaceholder('2026-12-01 or 1/12/2026');
    if (value) t.setValue(value);
    return new ActionRowBuilder().addComponents(t);
  };
  return new ModalBuilder().setCustomId(lg('datesform')).setTitle('Dates (empty = no limit)')
    .addComponents(input('from', 'From', f.from), input('to', 'To (included)', f.to));
}

function confirmUndo(e) {
  return view(
    card(COLORS.red, text(`## ↩️ Undo #${e.id}?\n<@${e.actor_id}> **${e.action}**` +
      (e.target_id ? ` → <@${e.target_id}>` : '') + (e.details ? `: ${e.details}` : '') +
      (['give', 'take'].includes(e.action) ? '\n-# The player gets a DM about it.' : ''))),
    row(button(lg('undoyes', e.id), 'Undo it', ButtonStyle.Danger), button(lg('back'), '◀ Back')),
  );
}

export async function logWidget(interaction, ctx) {
  const { db, config } = ctx;
  requireDm(interaction, config);
  const admin = isAdmin(interaction, config);
  const me = interaction.user.id;
  const [, , action, arg] = interaction.customId.split(':');
  const f = state(me);
  const fromPanel = !interaction.message?.flags?.has?.(64);
  const show = (notice = null) => {
    const v = logView(db, { me, admin, notice });
    return fromPanel ? interaction.reply(v) : interaction.update(v);
  };
  switch (action) {
    case 'open': resetLogFilters(me); return show();
    case 'back': return show();
    case 'page': f.page = Math.max(0, Number(arg) || 0); return show();
    case 'player': Object.assign(f, { target: interaction.values[0], page: 0 }); return show();
    case 'kind': Object.assign(f, { action: interaction.values[0] === '*' ? null : interaction.values[0], page: 0 }); return show();
    case 'clear': resetLogFilters(me); return show();
    case 'dates': return interaction.showModal(datesModal(f));
    case 'datesform': {
      const from = parseDay(interaction.fields.getTextInputValue('from'));
      const to = parseDay(interaction.fields.getTextInputValue('to'));
      if (from && to && from > to) throw new GameError('"From" has to be before "To".');
      Object.assign(f, { from, to, page: 0 });
      return show();
    }
    case 'undo': {
      const v = confirmUndo(getLogEntry(db, interaction.values[0]));
      return fromPanel ? interaction.reply(v) : interaction.update(v);
    }
    case 'undoyes': {
      const r = undoEntry(db, arg, { actorId: me, admin });
      const e = r.entry;
      if (['give', 'take'].includes(e.action) && e.target_id) {
        const user = await interaction.client.users.fetch(e.target_id).catch(() => null);
        await user?.send(note(`↩️ <@${me}> undid a DM's ${e.action === 'give' ? 'gift' : 'take'}: ${r.done}.`, 'inventory'))
          .catch(() => {});
      }
      return show(`↩️ Undid #${e.id}: ${r.done}.`);
    }
    default:
  }
}
