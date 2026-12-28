// The game-wide screen (admins): an extra action for everyone, today or for some days, a pause of the daily
// action, and shortcuts to price events. Starting or ending one is announced to the players.
// Widgets: "admin:x:<action>" (routed here from admin.js).
import { StringSelectMenuBuilder } from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, line, row, text, view } from '../ui/kit.js';
import { addEvent, currentEvents, endEvent } from '../game/events.js';
import { activeChanges } from '../game/shop.js';
import { dayText, gameDate } from '../game/time.js';
import { logAction } from '../game/staff.js';
import { changeLines } from './shop.js';
import { form } from './staff-ui.js';
import { requireAdmin } from './util.js';

const x = (action) => cid('admin', 'x', action);

const what = (e) => (e.kind === 'pause' ? '⏸️ Daily actions paused' : `🎉 ${e.amount} extra action${e.amount === 1 ? '' : 's'} a day`);
const when = (e, today) => (e.to_day === today && e.from_day === today ? 'today only' : e.to_day ? `until the end of ${dayText(e.to_day)}` : 'until an admin ends it');
const describe = (e, today) => `${what(e)}, ${when(e, today)}${e.reason ? ` · *${e.reason}*` : ''}`;

export function eventsView(db, today, notice = null) {
  const events = currentEvents(db, today);
  const prices = activeChanges(db);
  return view(
    card(COLORS.gold,
      text(`## 🌍 Game-wide controls${notice ? `\n${notice}` : ''}\n-# For every player at once. Starting or ending one is announced in the announcements channel.`),
      line(),
      text(`**Actions**\n${events.map((e) => describe(e, today)).join('\n').slice(0, 2000) || '*Normal: one action a day.*'}`),
      text(`**Shop prices**\n${changeLines(prices).slice(0, 1200) || '*Normal.*'}`)),
    events.length && row(new StringSelectMenuBuilder().setCustomId(x('end')).setPlaceholder('End one now…')
      .addOptions(events.slice(0, 25).map((e) => ({ label: what(e).slice(0, 100), value: String(e.id), description: `${when(e, today)}${e.reason ? ` · ${e.reason}` : ''}`.slice(0, 100) })))),
    row(
      button(x('now'), '⚡ Extra action today', ButtonStyle.Success),
      button(x('daily'), '📅 Extra action every day', ButtonStyle.Success),
      button(x('pause'), '⏸️ Pause daily actions', ButtonStyle.Danger, events.some((e) => e.kind === 'pause')),
    ),
    row(button(cid('admin', 's', 'change'), '📈 Change shop prices', ButtonStyle.Primary), button(cid('admin', 's', 'home'), '🏪 Shops'),
      button(cid('admin', 'menu'), '◀ Menu')),
  );
}

const reason = ['reason', 'Why (optional, players see it)', { required: false, max: 200, placeholder: 'The Harvest Festival' }];
const FORMS = {
  now: ['An extra action today, for everyone', [reason]],
  daily: ['Extra actions every day', [
    ['amount', 'How many extra actions a day', { value: '1', max: 1 }],
    ['days', 'Days, from today (empty = no end)', { value: '7', required: false, max: 2 }], reason]],
  pause: ['Pause daily actions', [['days', 'Days, from today (empty = no end)', { required: false, max: 2 }], reason]],
};

export async function eventsWidget(interaction, ctx) {
  const { db, config, clock, announce } = ctx;
  requireAdmin(interaction, config);
  const [, , action] = interaction.customId.split(':');
  const today = gameDate(new Date(), clock.timezone, clock.resetHour);
  const fromPanel = !interaction.message?.flags?.has?.(64);
  const show = (v) => (fromPanel ? interaction.reply(v) : interaction.update(v));
  // the change is made even if the announcement can't be posted; then the admin sees why
  const tell = (content) => announce(interaction.channelId, { content });

  if (action === 'home') return show(eventsView(db, today));
  if (FORMS[action]) return interaction.showModal(form(x(`${action}form`), ...FORMS[action]));
  if (action === 'end') {
    const e = endEvent(db, interaction.values[0]);
    logAction(db, interaction.user.id, 'game event end', { details: describe(e, today) });
    await show(eventsView(db, today, `✅ Ended: ${what(e)}.`));
    return tell(e.kind === 'pause' ? '▶️ **Daily actions are back!**' : `The extra action${e.amount === 1 ? '' : 's'} ended. Back to normal.`);
  }
  const f = (k) => interaction.fields.getTextInputValue(k);
  const event = {
    nowform: () => ['extra', { days: 1, reason: f('reason') }],
    dailyform: () => ['extra', { amount: f('amount'), days: f('days'), reason: f('reason') }],
    pauseform: () => ['pause', { days: f('days'), reason: f('reason') }],
  }[action]?.();
  if (!event) return undefined;
  const e = addEvent(db, interaction.user.id, ...event, today);
  logAction(db, interaction.user.id, 'game event', { details: describe(e, today) });
  await show(eventsView(db, today, `✅ ${describe(e, today)}.`));
  return tell(e.kind === 'pause' ? `⏸️ **Daily actions are paused**, ${when(e, today)}.${e.reason ? ` ${e.reason}` : ''} Running crafts go on.`
    : `🎉 **${e.amount === 1 ? 'An extra action' : `${e.amount} extra actions`} ${when(e, today) === 'today only' ? 'today' : 'every day'} for everyone**` +
      `${when(e, today) === 'today only' ? '' : `, ${when(e, today)}`}!${e.reason ? ` ${e.reason}` : ''} Use it in 🎲 Actions.`);
}
