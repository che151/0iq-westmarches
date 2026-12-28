// 🎲 Actions: is today's action free, the craft in progress (pause, resume, cancel), the player's
// history, and the evening reminder switch.
import { SlashCommandBuilder } from 'discord.js';
import { actionHistory, getStatus, pauseText } from '../game/actions.js';
import { cancelCraft, cancelPreview, LATE_REFUND_PERCENT, pauseCraft, resumeCraft } from '../game/crafting.js';
import { requirePlayer } from '../game/players.js';
import { activityRows } from './gather.js';
import { setReminder } from '../game/reminders.js';
import { dayText, formatWait } from '../game/time.js';
import { ButtonStyle, button, card, cid, COLORS, line, open, progressBar, row, text, view } from '../ui/kit.js';

export const data = new SlashCommandBuilder()
  .setName('status')
  .setDescription('Your daily action, the craft in progress, your history and the evening reminder');

const ts = (d, style) => `<t:${Math.floor(new Date(d).getTime() / 1000)}:${style}>`;
const days = (n) => `${n} day${n === 1 ? '' : 's'}`;
const hourText = (h) => `${String(h).padStart(2, '0')}:00`;
const listItems = (items) => items.map((i) => `${i.qty} ${i.name}`).join(', ');

// "▰▰▰▱▱▱▱▱▱▱ 1 of 3 days done"
function craftBar(craft) {
  const total = Math.max(craft.total_days ?? 0, craft.days_left);
  const done = total - craft.days_left;
  return `${progressBar(done, total)} ${done} of ${days(total)} done`;
}

export function statusView(db, discordId, { clock, config }, notice = null) {
  const now = new Date();
  const s = getStatus(db, discordId, { now, ...clock });
  const reset = `in ${formatWait(s.resetAt - now)} (${ts(s.resetAt, 't')})`;
  let body;
  let color;
  const free = s.allowed - s.used;
  if (s.craft) {
    body = `🔨 You're crafting **${s.craft.recipe_name}**.\n${craftBar(s.craft)}\nIt's ready in ${formatWait(s.craftReadyAt - now)} ` +
      `(${ts(s.craftReadyAt, 'f')}), and you can act again then.\n-# Pausing gives you today's action back, but today won't count towards the craft.` +
      (s.canAct ? '\n🎉 You have an extra action today: you can gather while you craft.' : '');
    color = COLORS.blue;
  } else if (s.pause && !s.action) {
    body = `⏸️ ${pauseText(s.pause)}`;
    color = COLORS.stone;
  } else if (s.action && !s.canAct) {
    const what = s.action.kind === 'craft' ? `crafted ${s.action.recipe_name}`
      : s.action.item_name ? `gathered ${s.action.qty} ${s.action.item_name}` : 'made a secret discovery';
    body = `✅ You've used ${s.used > 1 ? `your ${s.used} actions today (last: ${what})` : `today's action (${what})`}.\nNext action ${reset}.`;
    color = COLORS.stone;
  } else {
    body = `${s.action ? `🎉 **You have ${free} more action${free === 1 ? '' : 's'} today.**` : '🟢 **Your action is free today.**'}\n` + (s.paused ? 'Gather something, or resume your craft.' : 'Gather something, or craft from your recipes.') +
      `\n-# The day ends ${reset}.`;
    color = COLORS.green;
  }
  // extra actions, and why
  if (!s.pause && s.extras.length) {
    body += `\n🎉 ${s.allowed} actions a day right now${s.extras.map((e) => e.reason).filter(Boolean).map((r) => ` · *${r}*`).join('')}`;
  }
  const pausedText = s.paused && `⏸️ **${s.paused.recipe_name}** is paused.\n${craftBar(s.paused)}` +
    (s.canAct ? "\n-# Resuming uses today's action." : '\n-# You can resume it when your action is free again.');
  const craft = s.craft ?? s.paused;
  const delivered = s.delivered.map((d) => `📦 Your **${d.recipe_name}** finished: +${d.output_qty} ${d.output_name}.`);
  return view(
    card(color, text(`## 🎲 Actions${notice ? `\n${notice}` : ''}`), delivered.length && text(delivered.join('\n')), text(body),
      pausedText && line(), pausedText && text(pausedText)),
    craft && row(
      s.craft ? button(cid('status', 'pause', craft.id), '⏸️ Pause craft', ButtonStyle.Primary)
        : button(cid('status', 'resume', craft.id), '▶️ Resume craft', ButtonStyle.Success, !s.canAct),
      button(cid('status', 'cancel', craft.id), '🚫 Cancel craft', ButtonStyle.Danger),
    ),
    s.canAct && activityRows(db, !s.paused && !s.craft && button(cid('craft', 'open'), '🔨 Craft', ButtonStyle.Success)),
    row(open('inventory'), open('recipes'), button(cid('status', 'history', 0), '📖 History'),
      s.player.remind ? button(cid('status', 'remind', 'off'), '🔕 Stop reminder')
        : button(cid('status', 'remind', 'on'), `🔔 Remind me at ${hourText(config.reminderHour)}`)),
  );
}

function cancelView(db, discordId, id, clock) {
  const p = cancelPreview(db, discordId, id, { now: new Date(), ...clock });
  return view(
    card(COLORS.red,
      text(`## 🚫 Cancel ${p.craft.recipe_name}?\nYou get back **${listItems(p.refund)}**.\n` + (p.full
        ? `That's everything you used. The full refund lasts until ${ts(p.fullUntil, 't')} (${ts(p.fullUntil, 'R')}).`
        : `That's ${LATE_REFUND_PERCENT}% of each ingredient, rounded up (you used ${listItems(p.refund.map((i) => ({ ...i, qty: i.used })))}).`)),
      text(`-# The progress is lost.${p.craft.paused_on ? '' : " Today's action becomes free again."} To keep the progress, pause it instead.`)),
    row(button(cid('status', 'cancelyes', p.craft.id, p.full ? 1 : 0), 'Cancel the craft', ButtonStyle.Danger),
      button(cid('status', 'home'), '◀ Back')),
  );
}

function historyLine(a) {
  const day = dayText;
  const date = `\`${day(a.started_on ?? a.game_date)}\``;
  if (a.kind === 'gather') {
    return `${date} ${a.activity_name ? `${a.activity_emoji} ${a.activity_name}` : '🧺 Gathering'}${a.area_name ? ` (${a.area_name})` : ''}: ${a.item_name ? `${a.qty} ${a.item_name}` : '✨ a secret discovery'}`;
  }
  const state = a.cancelled_on ? `🚫 cancelled ${day(a.cancelled_on)}`
    : a.done ? `✅ done ${day(a.finishes_on)}, +${a.output_qty} ${a.output_name}`
      : a.paused_on ? `⏸️ paused, ${days(a.days_left)} left` : `ready ${day(a.finishes_on)}`;
  return `${date} 🔨 ${a.recipe_name}: ${state}`;
}

// A player's past actions. DMs open the same list from the player card, with their own page buttons.
export function historyView(db, discordId, page, { pageId, back, title = '📖 Your actions' }) {
  const player = requirePlayer(db, discordId);
  const h = actionHistory(db, player.id, { page });
  return view(
    card(COLORS.blue, text(`## ${title}`), line(),
      text(h.rows.length ? h.rows.map(historyLine).join('\n') : '*Nothing yet.*'),
      text(`-# ${h.total} action${h.total === 1 ? '' : 's'}${h.pages > 1 ? ` · page ${h.page + 1}/${h.pages}` : ''}`)),
    row(
      h.pages > 1 && button(pageId(h.page - 1), '◀', ButtonStyle.Secondary, h.page === 0),
      h.pages > 1 && button(pageId(h.page + 1), '▶', ButtonStyle.Secondary, h.page >= h.pages - 1),
      back,
    ),
  );
}

export async function execute(interaction, ctx) {
  await interaction.reply(statusView(ctx.db, interaction.user.id, ctx));
}

export async function handleWidget(interaction, ctx) {
  const { db, clock, config } = ctx;
  const [, action, arg, extra] = interaction.customId.split(':');
  const me = interaction.user.id;
  const home = (notice) => interaction.update(statusView(db, me, ctx, notice));
  const time = { now: new Date(), ...clock };
  switch (action) {
    case 'open': return interaction.reply(statusView(db, me, ctx));
    case 'home': return home();
    case 'pause': pauseCraft(db, me, arg, time); return home('⏸️ Craft paused.');
    case 'resume': resumeCraft(db, me, arg, time); return home('▶️ Back to work.');
    case 'cancel': return interaction.update(cancelView(db, me, arg, clock));
    case 'cancelyes': {
      const r = cancelCraft(db, me, arg, { ...time, expectFull: extra === '1' });
      return home(`🚫 **${r.craft.recipe_name}** cancelled. You got back ${listItems(r.refund)}.`);
    }
    case 'history':
      return interaction.update(historyView(db, me, arg, {
        pageId: (p) => cid('status', 'history', p), back: button(cid('status', 'home'), '◀ Back') }));
    case 'remind':
      setReminder(db, me, arg === 'on', { ...time, reminderHour: config.reminderHour });
      return home(arg === 'on'
        ? `🔔 I'll send you a DM at ${hourText(config.reminderHour)} (${clock.timezone}) on days you haven't acted. Your DMs need to be open for this server.`
        : '🔕 Evening reminder turned off.');
    default:
  }
}
