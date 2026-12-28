import {
  ActionRowBuilder, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
  UserSelectMenuBuilder,
} from 'discord.js';
import {
  allow, attendees, cancelQuest, canManage, checkCap, clearSession, coDms, createDraft, deleteDraft, deny, finishQuest, formatRange,
  getQuest, getRewards, levelWarning, lootPlan, markPosted, QUEST_TYPES, questList, requireManage, rewardText, setAttendance, setLevelUp,
  setCoDm, setOpen, setOutcome, setRewards, setQuestLocation, setSessionPart, signUp, signupState, signups, TIME_ZONES, updateQuest, updateQuestDetails, withdraw,
} from '../game/quests.js';
import { wallClock, offsetAt } from '../game/time.js';
import { GameError } from '../game/errors.js';
import { logAction } from '../game/staff.js';
import { syncQuestEvent } from '../questEvents.js';
import { notifyOverCap } from '../questWatch.js';
import { archiveRoom, sayInRoom, syncRoom } from '../questRooms.js';
import { buildText } from '../game/classes.js';
import { addMode, clearPicked, pickerView, pickerWidget } from './picker.js';
import { form as inputForm, tellLevelUp } from './staff-ui.js';
import { ButtonStyle, button, card, cid, COLORS, line, note, open, row, text, view } from '../ui/kit.js';
import { isAdmin, isDm, requireDm } from './util.js';
import { listLocations, placesIn } from '../game/world.js';

export const data = new SlashCommandBuilder()
  .setName('quest')
  .setDescription('The quest board (DMs)')
  .addSubcommand((s) => s.setName('new').setDescription('Write a new quest and post it'))
  .addSubcommand((s) => s.setName('mine').setDescription('The quests you run: drafts, posted and finished'))
  .addSubcommand((s) => s.setName('list').setDescription('Every quest that is on right now'));

const ts = (iso, style) => `<t:${Math.floor(Date.parse(iso) / 1000)}:${style}>`;

// ---- What the quest looks like (the public post, and the preview in the wizard) ----------

function questCard(db, q) {
  const list = signups(db, q.id).filter((s) => s.status === 'in');
  const facts = [
    q.type && `**Type:** ${q.type}`,
    q.continent && `**Where:** ${q.continent}`,
    formatRange(q.min_players, q.max_players) && `**Players:** ${formatRange(q.min_players, q.max_players)}`,
    formatRange(q.min_level, q.max_level) && `**Level:** ${formatRange(q.min_level, q.max_level)}`,
    q.session_at && `**When:** ${ts(q.session_at, 'F')} (${ts(q.session_at, 'R')})`,
    q.reward && `**Reward:** ${q.reward}`,
  ].filter(Boolean);
  const max = q.max_players;
  const helpers = coDms(db, q.id);
  const count = max ? `${list.length}/${max}` : `${list.length}`;
  return card(q.status === 'closed' ? COLORS.stone : COLORS.gold,
    text(`# 📜 ${q.title ?? '(untitled quest)'}` + (q.giver ? `\n*Posted by ${q.giver}*` : '') +
      `\n-# Run by <@${q.dm_discord_id}>${helpers.length ? ` with ${helpers.map((d) => `<@${d}>`).join(', ')}` : ''}`),
    facts.length && text(facts.join('\n')),
    q.description && line(),
    q.description && text(q.description),
    line(),
    ...(q.ended ? endText(db, q) : [text(`**Signed up (${count}):** ${list.length ? list.map((s) => s.character_name ?? s.player_name).join(', ') : 'nobody yet'}` +
      (q.status === 'closed' ? '\n🔒 **Sign-ups are closed.**' : ''))]),
  );
}

// What the quest says once it's over: who played, what happened and what they got.
function endText(db, q) {
  if (q.ended === 'cancelled') return [text(`🚫 **Cancelled**${q.cancel_reason ? `: ${q.cancel_reason}` : '.'}`)];
  const came = attendees(db, q.id);
  const all = getRewards(db, q.id);
  const extra = came.map((s) => [s, getRewards(db, q.id, s.player_id)]).filter(([, r]) => r.length);
  const loot = [all.length && `everyone got ${rewardText(all)}`,
    ...extra.map(([s, r]) => `${s.character_name ?? s.player_name} got ${rewardText(r)}`)].filter(Boolean).join('; ');
  return [text(`🏁 **Played ${ts(q.ended_at, 'D')}** by ${came.map((s) => s.character_name ?? s.player_name).join(', ') || 'nobody'}` +
    (loot ? `\n**Loot:** ${loot}`.slice(0, 700) : '')),
  q.outcome && text(`**What happened**\n${q.outcome}`)].filter(Boolean);
}

export function publicView(db, q) {
  return view(questCard(db, q), row(
    !q.ended && button(cid('quest', 'signup', q.id), '✋ Sign up / change', ButtonStyle.Success, q.status !== 'open'),
    button(cid('quest', 'dm', q.id), '🛡️ Sign-ups (DMs)'),
  ));
}

// Keep the public post in sync after any change.
async function refreshPost(interaction, db, id) {
  const q = getQuest(db, id);
  if (!q.message_id) return;
  try {
    const channel = await interaction.client.channels.fetch(q.channel_id);
    const message = await channel.messages.fetch(q.message_id);
    await message.edit(publicView(db, q));
  } catch (err) {
    console.error(`Couldn't update the post of quest ${q.id}:`, err.message);
  }
}

// After sign-ups or the max change: update the post, and tell the DM if the quest just went over its max.
async function afterSignupChange(interaction, { db, config }, id) {
  await refreshPost(interaction, db, id);
  await syncRoom(interaction.client, { db, config }, id);
  const over = checkCap(db, id);
  if (over) await notifyOverCap(interaction.client, config, over);
}

// ---- The DM wizard ------------------------------------------------------------------

export function wizardView(db, q, notice = null) {
  const draft = q.status === 'draft';
  const select = (action, placeholder, options, current) => new StringSelectMenuBuilder()
    .setCustomId(cid('quest', action, q.id)).setPlaceholder(placeholder)
    .addOptions(options.map((o) => ({ label: o, value: o, default: o === current })));
  return view(
    card(COLORS.blue, text(`## ${draft ? '📝 Quest draft' : '✏️ Editing a posted quest'}` +
      (notice ? `\n${notice}` : '') +
      (draft ? '\n-# Fill in what you like: every field is optional except the title. The preview is below.'
        : '\n-# Changes show up on the public post right away.') + staffNotes(db, q))),
    questCard(db, q),
    row(select('type', 'Type of quest…', QUEST_TYPES, q.type)),
    whereRows(db, q),
    row(
      button(cid('quest', 'basics', q.id), '✏️ Title, giver, description', ButtonStyle.Primary),
      button(cid('quest', 'when', q.id), '📅 Date & time', ButtonStyle.Primary),
      button(cid('quest', 'details', q.id), '📋 Players, level, reward', ButtonStyle.Primary),
    ),
    row(draft
      ? [button(cid('quest', 'post', q.id), '📣 Post it', ButtonStyle.Success, !q.title),
        button(cid('quest', 'rewards', q.id), '🎁 Planned rewards'),
        button(cid('quest', 'codms', q.id), '🤝 Co-DMs'),
        button(cid('quest', 'discard', q.id), '🗑️ Discard', ButtonStyle.Danger),
        toList()]
      : [button(cid('quest', 'dm', q.id), '🛡️ Sign-ups'),
        q.status === 'open' ? button(cid('quest', 'close', q.id), '🔒 Close sign-ups')
          : button(cid('quest', 'reopen', q.id), '🔓 Reopen sign-ups'),
        button(cid('quest', 'rewards', q.id), '🎁 Planned rewards'),
        button(cid('quest', 'codms', q.id), '🤝 Co-DMs')]),
    !draft && row(button(cid('quest', 'played', q.id), '🏁 It was played', ButtonStyle.Success),
      button(cid('quest', 'cancel', q.id), '🚫 Cancel quest', ButtonStyle.Danger), toList()),
  );
}

const toList = () => button(cid('quest', 'list', 'active'), '◀ Quests');

// Only on the staff screens: what players shouldn't see yet, and the quest's channel.
function staffNotes(db, q) {
  const rewards = q.ended ? [] : getRewards(db, q.id);
  return (rewards.length ? `\n🎁 **Planned rewards for each player:** ${rewardText(rewards)}`.slice(0, 500) : '') +
    (q.room_id ? `\n🔒 Quest channel: <#${q.room_id}>` : '');
}

// The quest as this DM sees it: the editor if they run it, otherwise just a look.
function staffView(db, q, who, notice = null) {
  if (canManage(db, q, who) && !q.ended) return wizardView(db, q, notice);
  const manage = canManage(db, q, who);
  return view(
    card(COLORS.blue, text((q.ended ? '## 📜 This quest is over' : `## 👀 A quest by <@${q.dm_discord_id}>`) + (notice ? `\n${notice}` : '') +
      (manage ? staffNotes(db, q) : "\n-# Only its DM, its co-DMs and admins can change it."))),
    questCard(db, q),
    row(button(cid('quest', 'dm', q.id), '🛡️ Sign-ups', ButtonStyle.Secondary, q.status === 'draft'),
      manage && q.ended === 'played' && button(cid('quest', 'outcome', q.id, 'over'), '📝 What happened', ButtonStyle.Primary), toList()),
  );
}

// ---- Co-DMs ----------------------------------------------------------------------------

function coDmView(db, q, notice = null) {
  const list = coDms(db, q.id);
  return view(
    card(COLORS.blue, text(`## 🤝 Co-DMs of ${q.title ?? 'this quest'}${notice ? `\n${notice}` : ''}\n` +
      (list.length ? list.map((d) => `• <@${d}>`).join('\n') : '*None.*') +
      `\n-# They can do everything you can with this quest, and see its channel. Only <@${q.dm_discord_id}> and admins choose them.`)),
    row(new UserSelectMenuBuilder().setCustomId(cid('quest', 'codmadd', q.id)).setPlaceholder('Add a co-DM…')),
    list.length && row(list.map((d, i) => button(cid('quest', 'codmdel', q.id, d), `✖ Remove ${list.length > 1 ? `#${i + 1}` : ''}`.trim()))),
    row(button(cid('quest', 'edit', q.id), '◀ Back')),
  );
}

// ---- Rewards and the "it was played" screen -----------------------------------------------

// The picker's destination: "<quest>-<player, or 0 for everyone>-<p: back to the played screen, w: to the editor>"
const lootDest = (dest) => {
  const [quest, player, from] = dest.split('-');
  return { quest: Number(quest), player: Number(player) || null, from };
};
const whoIs = (interaction, config) => ({ me: interaction.user.id, admin: isAdmin(interaction, config) });

addMode('loot', { ns: 'quest', role: 'dm', source: 'catalog', setAmounts: true, color: COLORS.gold, verb: '💾 Save',
  title: (d, db) => {
    const { quest, player } = lootDest(d);
    const s = player && signups(db, quest).find((x) => x.player_id === player);
    return s ? `🎁 Extra for ${s.character_name ?? s.player_name}` : '🎁 What each player gets';
  },
  hint: 'Nothing is given yet: that happens when you finish the quest.',
  init: (db, me, d) => { const { quest, player } = lootDest(d); return getRewards(db, quest, player).map((i) => [i.id, i.qty]); },
  check: (interaction, { db, config }, d) => requireManage(db, lootDest(d).quest, whoIs(interaction, config)),
  back: (d) => { const { quest, from } = lootDest(d); return button(cid('quest', from === 'p' ? 'played' : 'edit', quest), '◀ Back'); },
  finish: (interaction, { db }, { dest, items }) => {
    const { quest, player, from } = lootDest(dest);
    const q = setRewards(db, quest, player, items);
    clearPicked(interaction.user.id, 'loot', dest);
    return interaction.update(from === 'p' ? playedView(db, q, '🎁 Saved.') : wizardView(db, q, '🎁 Planned rewards saved.'));
  } });

function openLoot(db, me, questId, playerId, from) {
  const dest = `${questId}-${playerId ?? 0}-${from}`;
  return pickerView(db, me, 'loot', dest, null, { fresh: true });
}

function playedView(db, q, notice = null) {
  const all = signups(db, q.id).filter((s) => s.status === 'in');
  const plan = lootPlan(db, q.id);
  const name = (s) => `${s.character_name ?? '(removed PC)'} (${s.player_name})`.slice(0, 100);
  return view(
    card(COLORS.gold,
      text(`## 🏁 ${q.title}: how did it go?${notice ? `\n${notice}` : ''}\n` +
        '-# 1. Who came · 2. What they got · 3. What happened · 4. Finish. The loot goes to the players, not to their PCs.'),
      line(),
      text(`**Loot**\n${plan.map((p) => `• **${p.character_name ?? p.player_name}** <@${p.discord_id}>: ${rewardText(p.items) || '*nothing*'}`)
        .join('\n').slice(0, 2000) || '*Nobody came.*'}`),
      q.level_up && text(`**⬆️ Level up**\nEveryone who came goes up a level: ${plan.map((p) => `**${p.character_name ?? p.player_name}**`).join(', ') || '*nobody*'}`.slice(0, 600)),
      text(`**What happened**\n${q.outcome ?? '*Not written yet (optional). It goes on the quest board.*'}`)),
    all.length && row(new StringSelectMenuBuilder().setCustomId(cid('quest', 'came', q.id)).setPlaceholder('Who came?')
      .setMinValues(0).setMaxValues(Math.min(25, all.length))
      .addOptions(all.slice(0, 25).map((s) => ({ label: name(s), value: String(s.player_id), default: s.attended !== 0 })))),
    plan.length && row(new StringSelectMenuBuilder().setCustomId(cid('quest', 'extra', q.id)).setPlaceholder('Give one player something extra…')
      .addOptions(plan.slice(0, 25).map((s) => ({ label: name(s), value: String(s.player_id) })))),
    row(button(cid('quest', 'rewards', q.id, 'p'), '🎁 What each player gets', ButtonStyle.Primary),
      button(cid('quest', 'outcome', q.id, 'p'), '📝 What happened', ButtonStyle.Primary),
      button(cid('quest', 'levelup', q.id, q.level_up ? 0 : 1), q.level_up ? '⬆️ Level up: yes' : '⬆️ Level up: no', q.level_up ? ButtonStyle.Success : ButtonStyle.Secondary)),
    row(button(cid('quest', 'finish', q.id), '✅ Finish and give the loot', ButtonStyle.Success), button(cid('quest', 'edit', q.id), '◀ Back')),
  );
}

// Who went up, and who came but couldn't (no level set, already 20, or the PC is gone).
function leveledText(db, q, leveled) {
  if (!q.level_up) return '';
  const missed = attendees(db, q.id).filter((s) => !leveled.some((c) => c.id === s.character_id));
  return (leveled.length ? `\n⬆️ ${leveled.map((c) => `**${c.name}** is level ${c.level}`).join(', ')}.` : '') +
    (missed.length ? `\n⚠️ No level up for ${missed.map((s) => `**${s.character_name ?? s.player_name}**`).join(', ')}: no level set, already 20, or no PC.` : '');
}

// Tells people about the end of a quest: in its channel if there is one, else one by one by DM.
async function tellPlayers(interaction, ctx, id, players, content, ...shortcuts) {
  const ids = players.map((p) => p.discord_id);
  if (await sayInRoom(interaction.client, ctx, id, `${ids.map((x) => `<@${x}>`).join(' ')} ${content}`, ids)) return;
  for (const x of ids) {
    const user = await interaction.client.users.fetch(x).catch(() => null);
    await user?.send(shortcuts.length ? note(content, ...shortcuts) : content).catch(() => {}); // they may have DMs closed
  }
}

// Where: a continent first, then (if it has any) a place inside it.
function whereRows(db, q) {
  const all = listLocations(db);
  const here = all.find((l) => l.id === q.location_id);
  const tops = all.filter((l) => l.depth === 0).slice(0, 24);
  const rows = [row(new StringSelectMenuBuilder().setCustomId(cid('quest', 'where', q.id)).setPlaceholder('Where… (continent)')
    .addOptions([...tops.map((l) => ({ label: l.name.slice(0, 100), value: String(l.id), default: here?.continent_id === l.id })),
      { label: 'Several places', value: 'none', default: q.continent === 'Several places' }]))];
  const inside = here ? placesIn(db, here.continent_id).slice(0, 24) : [];
  if (inside.length) {
    rows.push(row(new StringSelectMenuBuilder().setCustomId(cid('quest', 'place', q.id)).setPlaceholder('Where exactly…')
      .addOptions([{ label: `Anywhere in ${here.continent}`.slice(0, 100), value: String(here.continent_id), default: here.depth === 0 },
        ...inside.map((l) => ({ label: `${'  '.repeat(l.depth - 1)}${l.name}`.slice(0, 100), value: String(l.id),
          description: l.type.slice(0, 100), default: l.id === here.id }))])));
  }
  return rows;
}

function form(id, title, fields) {
  return new ModalBuilder().setCustomId(id).setTitle(title).addComponents(fields.map(([key, label, style, value, placeholder, max]) => {
    const t = new TextInputBuilder().setCustomId(key).setLabel(label).setStyle(style).setRequired(false).setMaxLength(max);
    if (value) t.setValue(String(value));
    if (placeholder) t.setPlaceholder(placeholder);
    return new ActionRowBuilder().addComponents(t);
  }));
}

function basicsForm(q) {
  return form(cid('quest', 'basicsform', q.id), 'Title, giver, description', [
    ['title', 'Title', TextInputStyle.Short, q.title, 'The Drowned Lighthouse', 100],
    ['giver', 'Quest giver', TextInputStyle.Short, q.giver, 'Harbormaster Elsa', 100],
    ['description', 'Description', TextInputStyle.Paragraph, q.description, 'What the notice on the board says…', 2000],
  ]);
}

function detailsForm(q) {
  return form(cid('quest', 'detailsform', q.id), 'Players, level, reward', [
    ['players', 'Number of players', TextInputStyle.Short, formatRange(q.min_players, q.max_players), '3-5', 10],
    ['level', 'Suggested party level', TextInputStyle.Short, formatRange(q.min_level, q.max_level), '3-4', 10],
    ['reward', 'Reward', TextInputStyle.Short, q.reward, '200 gp each and a favour', 200],
  ]);
}

// ---- The date picker: dropdowns for the day, hour, minutes and the DM's time zone ----------

const pad = (n) => String(n).padStart(2, '0');
const utcOffset = (tz) => {
  const min = Math.round(offsetAt(Date.now(), tz) / 60000);
  const sign = min < 0 ? '−' : '+';
  const a = Math.abs(min);
  return `UTC${sign}${Math.floor(a / 60)}${a % 60 ? `:${pad(a % 60)}` : ''}`;
};

function whenView(db, q, clock, notice = null) {
  const tz = q.timezone ?? clock.timezone;
  const cur = q.session_at ? wallClock(q.session_at, tz) : null;
  const today = wallClock(new Date().toISOString(), tz);
  const select = (action, placeholder, options) => new StringSelectMenuBuilder()
    .setCustomId(cid('quest', action, q.id)).setPlaceholder(placeholder).addOptions(options);

  // the next 30 days, in two dropdowns (Discord allows 25 options each), plus the chosen day if it's outside them
  const dayLabel = (y, m, d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
    .format(new Date(Date.UTC(y, m - 1, d)));
  const days = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    const [y, m, dd] = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
    return { value: `${y}-${pad(m)}-${pad(dd)}`, label: (i === 0 ? 'Today · ' : i === 1 ? 'Tomorrow · ' : '') + dayLabel(y, m, dd) };
  });
  const curDay = cur && `${cur.year}-${pad(cur.month)}-${pad(cur.day)}`;
  const soon = days.slice(0, 15);
  const later = days.slice(15);
  if (curDay && !days.some((d) => d.value === curDay)) later.push({ value: curDay, label: dayLabel(cur.year, cur.month, cur.day) });
  const hours = Array.from({ length: 24 }, (_, h) => ({ value: String(h),
    label: `${pad(h)}:00  (${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'})` }));
  const minutes = [0, 15, 30, 45];
  if (cur && !minutes.includes(cur.minute)) minutes.push(cur.minute);
  const zoneLabel = TIME_ZONES.find(([z]) => z === tz)?.[1] ?? tz;

  return view(
    card(COLORS.blue, text('## 📅 When is the session?\n' +
      'Pick the day and time in **your own** time zone. Everyone else sees it converted to theirs.' +
      (notice ? `\n${notice}` : '') + '\n\n' +
      (cur ? `**Set to:** ${ts(q.session_at, 'F')} (${ts(q.session_at, 'R')})\n-# You picked ${pad(cur.day)}/${pad(cur.month)}/${cur.year} ` +
        `${pad(cur.hour)}:${pad(cur.minute)} in ${zoneLabel} (${utcOffset(tz)}). The line above is already in your Discord time.`
        : '**Not set yet.** Pick a day: the time starts at 19:00 and you can change it.'))),
    row(select('tz', 'Your time zone…', TIME_ZONES.map(([z, label]) => ({ value: z, label: `${label} (${utcOffset(z)})`, default: z === tz })))),
    row(select('day', `Day: the next 2 weeks (to ${soon.at(-1).label.replace(/^\w+ · /, '')})…`,
      soon.map((d) => ({ ...d, default: d.value === curDay })))),
    row(select('day2', 'Day: further ahead…', later.map((d) => ({ ...d, default: d.value === curDay })))),
    row(select('hour', 'Hour…', hours.map((h) => ({ ...h, default: cur?.hour === Number(h.value) })))),
    row(select('minute', 'Minutes…', minutes.map((m) => ({ value: String(m), label: `:${pad(m)}`, default: cur?.minute === m })))),
    row(
      button(cid('quest', 'edit', q.id), '✅ Done', ButtonStyle.Success),
      button(cid('quest', 'whenclear', q.id), '🗑️ No date', ButtonStyle.Secondary, !q.session_at),
    ),
  );
}

// The staff quest list: which = 'active' (everyone's), 'mine' or 'past'.
export function questsView(db, me, which = 'active', notice = null) {
  const quests = questList(db, me, which);
  const icon = (q) => (q.ended === 'played' ? '🏁' : q.ended ? '🚫' : { draft: '📝', open: '📣', closed: '🔒' }[q.status]);
  const state = (q) => q.ended ?? { draft: 'draft', open: 'sign-ups open', closed: 'sign-ups closed' }[q.status];
  const runs = (q) => q.dm_discord_id === me || coDms(db, q.id).includes(me);
  const titles = { active: '📜 Quests on now', mine: '📜 Your quests', past: '📜 Finished quests' };
  const lines = quests.map((q) => `${icon(q)} **${q.title ?? '(untitled)'}** · ${state(q)}` +
    (q.session_at && !q.ended ? ` · ${ts(q.session_at, 'f')}` : '') + (which === 'mine' ? '' : ` · <@${q.dm_discord_id}>`) +
    (which === 'active' && runs(q) ? ' · **yours**' : ''));
  return view(
    card(COLORS.blue, text(`## ${titles[which]}${notice ? `\n${notice}` : ''}`), text(lines.join('\n').slice(0, 3400) || '*None.*')),
    quests.length && row(new StringSelectMenuBuilder().setCustomId(cid('quest', 'edit')).setPlaceholder('Open one…')
      .addOptions(quests.map((q) => ({ label: `${q.title ?? '(untitled)'}`.slice(0, 100), value: String(q.id),
        description: state(q), emoji: icon(q) })))),
    row(
      ['active', 'mine', 'past'].filter((w) => w !== which).map((w) => button(cid('quest', 'list', w), { active: '📣 On now', mine: '📜 Mine', past: '🏁 Finished' }[w])),
      button(cid('quest', 'new'), '➕ New quest', ButtonStyle.Success),
      button(cid('admin', 'menu'), '◀ Menu'),
    ),
  );
}

// ---- Sign-ups -------------------------------------------------------------------------

function signupView(db, questId, discordId, notice = null) {
  const { quest, characters, signup } = signupState(db, questId, discordId);
  if (signup?.status === 'denied') {
    throw new GameError('A DM declined your sign-up for this quest. Talk to them directly if you still want to join.');
  }
  if (!characters.length) {
    return view(card(COLORS.stone, text("You need a PC to sign up. Add one first, then press ✋ again.")), row(open('character')));
  }
  const picker = new StringSelectMenuBuilder().setCustomId(cid('quest', 'pick', quest.id))
    .setPlaceholder(signup ? 'Switch to another PC…' : 'Sign up as…')
    .addOptions(characters.slice(0, 25).map((c) => ({ label: c.name.slice(0, 100), value: String(c.id),
      description: [buildText(c), levelWarning(quest, c.level) && '⚠️ outside the quest level'].filter(Boolean).join(' · ').slice(0, 100) || undefined,
      default: signup?.character_id === c.id })));
  const mine = signup && characters.find((c) => c.id === signup.character_id);
  const warning = mine && levelWarning(quest, mine.level);
  return view(
    card(signup ? COLORS.green : COLORS.gold, text(`## ${quest.title ?? 'Quest'}\n` + (notice ? `${notice}\n` : '') +
      (signup ? `You're signed up as **${signup.character_name ?? '(a removed PC)'}**.` : 'Which PC are you bringing?') +
      (warning ? `\n⚠️ **${mine.name}** has ${warning}. You can still come; the DM sees this too.${mine.level == null ? ' Set the level in 👤 PCs.' : ''}` : '') +
      (signup && quest.room_id ? `\n🔒 Talk with the group in <#${quest.room_id}>.` : ''))),
    row(picker),
    signup && row(button(cid('quest', 'withdraw', quest.id), 'Withdraw', ButtonStyle.Danger)),
  );
}

function dmListView(db, questId, who, notice = null) {
  const q = getQuest(db, questId);
  const manage = canManage(db, q, who) && !q.ended;
  const all = signups(db, q.id);
  const inList = all.filter((s) => s.status === 'in');
  const denied = all.filter((s) => s.status === 'denied');
  const entry = (s) => `• <@${s.discord_id}> as **${s.character_name ?? '(removed PC)'}**${buildText(s) ? `, ${buildText(s)}` : ''}` +
    (!q.ended && levelWarning(q, s.level) ? ' · ⚠️ level' : '') + (q.ended === 'played' && !s.attended ? " · didn't come" : '') +
    (s.left_at ? ' · ⚠️ left the server' : '') +
    (s.sheet_url ? ` · [sheet](${s.sheet_url})` : ' · no sheet link');
  return view(
    card(COLORS.blue,
      text(`## 🛡️ Sign-ups: ${q.title ?? '(untitled)'}` + (notice ? `\n${notice}` : '')),
      text(inList.length ? inList.map(entry).join('\n').slice(0, 3000) : 'Nobody has signed up yet.'),
      denied.length && text(`**Declined:** ${denied.map((s) => `<@${s.discord_id}>`).join(', ')}`)),
    manage && inList.length && row(new StringSelectMenuBuilder().setCustomId(cid('quest', 'deny', q.id)).setPlaceholder('Decline a player…')
      .addOptions(inList.slice(0, 25).map((s) => ({ label: `${s.player_name} (${s.character_name ?? '?'})`.slice(0, 100), value: String(s.player_id) })))),
    manage && denied.length && row(new StringSelectMenuBuilder().setCustomId(cid('quest', 'allow', q.id)).setPlaceholder('Let a declined player back in…')
      .addOptions(denied.slice(0, 25).map((s) => ({ label: s.player_name.slice(0, 100), value: String(s.player_id) })))),
    row(manage && (q.status === 'open' ? button(cid('quest', 'close', q.id), '🔒 Close sign-ups')
      : button(cid('quest', 'reopen', q.id), '🔓 Reopen sign-ups', ButtonStyle.Secondary, q.status === 'draft')),
    button(cid('quest', 'edit', q.id), manage ? '✏️ Edit quest' : '📜 The quest')),
  );
}

// ---- Handlers ---------------------------------------------------------------------------

export async function execute(interaction, { db, config }) {
  requireDm(interaction, config);
  const sub = interaction.options.getSubcommand();
  if (sub === 'new') return interaction.reply(wizardView(db, createDraft(db, interaction.user.id)));
  return interaction.reply(questsView(db, interaction.user.id, sub === 'mine' ? 'mine' : 'active'));
}

// What any DM can do; everything else staff can do with a quest is for the people who run it.
const LOOK = new Set(['new', 'list', 'edit', 'dm']);
const PLAYER_ACTIONS = new Set(['signup', 'pick', 'withdraw']);

export async function handleWidget(interaction, ctx) {
  const { db, config, clock, announce } = ctx;
  const [, action, idText, extra] = interaction.customId.split(':');
  if (action === 'pk') return pickerWidget(interaction, ctx);
  const me = interaction.user.id;
  const who = whoIs(interaction, config);
  const id = action === 'edit' && interaction.isStringSelectMenu?.() ? Number(interaction.values[0]) : Number(idText);
  if (!PLAYER_ACTIONS.has(action)) {
    requireDm(interaction, config);
    if (!LOOK.has(action)) requireManage(db, id, who);
  }
  const fields = (k) => interaction.fields.getTextInputValue(k);
  const fromPublicPost = !interaction.message?.flags?.has?.(64); // pressed on the public quest post

  switch (action) {
    // the wizard
    case 'new': return interaction.update(wizardView(db, createDraft(db, me)));
    case 'list': return fromPublicPost ? interaction.reply(questsView(db, me, idText)) : interaction.update(questsView(db, me, idText));
    case 'edit': {
      const v = staffView(db, getQuest(db, id), who);
      return fromPublicPost ? interaction.reply(v) : interaction.update(v);
    }
    case 'type': case 'continent': case 'where': case 'place':
      if (action === 'where' || action === 'place') {
        setQuestLocation(db, id, interaction.values[0] === 'none' ? null : Number(interaction.values[0]));
      } else updateQuest(db, id, { [action]: interaction.values[0] });
      await interaction.update(wizardView(db, getQuest(db, id)));
      await refreshPost(interaction, db, id);
      return syncQuestEvent(interaction, db, config, id);
    case 'basics': return interaction.showModal(basicsForm(getQuest(db, id)));
    case 'details': return interaction.showModal(detailsForm(getQuest(db, id)));
    case 'when': return interaction.update(whenView(db, getQuest(db, id), clock));
    case 'tz': case 'day': case 'day2': case 'hour': case 'minute': case 'whenclear': {
      if (action === 'whenclear') clearSession(db, id);
      else setSessionPart(db, id, { tz: 'timezone', day: 'date', day2: 'date' }[action] ?? action, interaction.values[0], clock.timezone);
      await interaction.update(whenView(db, getQuest(db, id), clock));
      await refreshPost(interaction, db, id);
      const eventNote = await syncQuestEvent(interaction, db, config, id);
      if (eventNote) await interaction.editReply(whenView(db, getQuest(db, id), clock, eventNote)).catch(() => {});
      return;
    }
    case 'basicsform':
      updateQuest(db, id, { title: fields('title'), giver: fields('giver'), description: fields('description') });
      await interaction.update(wizardView(db, getQuest(db, id)));
      await refreshPost(interaction, db, id);
      return syncQuestEvent(interaction, db, config, id);
    case 'detailsform':
      updateQuestDetails(db, id, { players: fields('players'), level: fields('level'), reward: fields('reward') });
      await interaction.update(wizardView(db, getQuest(db, id)));
      await afterSignupChange(interaction, ctx, id);
      return syncQuestEvent(interaction, db, config, id);
    case 'post': {
      const q = getQuest(db, id);
      if (!q.title) throw new GameError('Give the quest a title first (✏️ Title, giver, description).');
      await interaction.deferUpdate();
      const message = await announce(interaction.channelId, publicView(db, { ...q, status: 'open' }), { board: true });
      markPosted(db, id, { channelId: message.channelId, messageId: message.id });
      const notes = [`✅ Posted: ${message.url}`, await syncQuestEvent(interaction, db, config, id), await syncRoom(interaction.client, ctx, id)];
      return interaction.editReply(wizardView(db, getQuest(db, id), notes.filter(Boolean).join('\n')));
    }
    case 'discard':
      deleteDraft(db, id);
      return interaction.update(view(card(COLORS.stone, text('Draft discarded.'))));

    // co-DMs
    case 'codms': return interaction.update(coDmView(db, getQuest(db, id)));
    case 'codmadd': {
      const them = interaction.values[0];
      const member = interaction.members?.get?.(them);
      if (member && !isDm({ member }, config)) throw new GameError(`<@${them}> doesn't have the "${config.dmRoleName}" role yet.`);
      const q = setCoDm(db, id, them, true, who);
      logAction(db, me, 'quest co-DM', { details: `${q.title ?? '(untitled)'}: + <@${them}>` });
      await interaction.update(coDmView(db, q, `✅ Added <@${them}>.`));
      return afterSignupChange(interaction, ctx, id);
    }
    case 'codmdel': {
      const q = setCoDm(db, id, extra, false, who);
      logAction(db, me, 'quest co-DM', { details: `${q.title ?? '(untitled)'}: - <@${extra}>` });
      // a co-DM who removed themselves can't manage it any more
      await interaction.update(canManage(db, q, who) ? coDmView(db, q, `Removed <@${extra}>.`) : staffView(db, q, who));
      return afterSignupChange(interaction, ctx, id);
    }

    // rewards, and the end of the quest
    case 'rewards': return interaction.update(openLoot(db, me, id, null, extra === 'p' ? 'p' : 'w'));
    case 'extra': return interaction.update(openLoot(db, me, id, Number(interaction.values[0]), 'p'));
    case 'played': return interaction.update(playedView(db, getQuest(db, id)));
    case 'came': return interaction.update(playedView(db, setAttendance(db, id, interaction.values)));
    case 'levelup': return interaction.update(playedView(db, setLevelUp(db, id, extra === '1')));
    case 'outcome': {
      const q = getQuest(db, id);
      return interaction.showModal(inputForm(cid('quest', 'outcomeform', id, extra), 'What happened', [
        ['outcome', 'For the quest board', { value: q.outcome, long: true, required: false, max: 1000,
          placeholder: 'The party lit the lighthouse again. Its keeper moves into the hub.' }]]));
    }
    case 'outcomeform': {
      const q = setOutcome(db, id, fields('outcome'));
      await interaction.update(q.ended ? staffView(db, q, who, '📝 Saved.') : playedView(db, q, '📝 Saved.'));
      return q.ended ? refreshPost(interaction, db, id) : undefined;
    }
    case 'finish': {
      await interaction.deferUpdate();
      const { quest: q, loot, leveled } = finishQuest(db, id, me);
      await interaction.editReply(staffView(db, q, who, '🏁 Done. The loot was given; you can undo a gift from the staff log.' + leveledText(db, q, leveled)));
      await refreshPost(interaction, db, id);
      await syncQuestEvent(interaction, db, config, id);
      if (q.outcome) {
        await announce(interaction.channelId, { content: `🏁 **${q.title}** was played!\n${q.outcome}`.slice(0, 1990) }, { board: true }).catch(() => {});
      }
      const lines = loot.map((l) => `<@${l.discord_id}>: ${rewardText(l.items) || 'nothing this time'}`).join('\n');
      if (loot.length && !await sayInRoom(interaction.client, ctx, id, `🏁 **${q.title}** is done, thanks for playing! The loot is in your 🎒 inventory:\n${lines}`, loot.map((l) => l.discord_id))) {
        for (const l of loot) await tellPlayers(interaction, ctx, id, [l], `🏁 **${q.title}** is done, thanks for playing!${l.items.length ? ` You got **${rewardText(l.items)}**.` : ''}`, 'inventory');
      }
      for (const c of leveled) await tellLevelUp(interaction.client, c, q.title);
      return archiveRoom(interaction.client, ctx, id);
    }
    case 'cancel':
      return interaction.showModal(inputForm(cid('quest', 'cancelform', id), 'Cancel this quest?', [
        ['reason', 'Reason (the players see it)', { required: false, max: 300, placeholder: "Not enough players this week. I'll post it again." }]]));
    case 'cancelform': {
      await interaction.deferUpdate();
      const { quest: q, players } = cancelQuest(db, id, me, fields('reason'));
      await interaction.editReply(staffView(db, q, who, '🚫 Cancelled. The players were told.'));
      await refreshPost(interaction, db, id);
      await syncQuestEvent(interaction, db, config, id);
      if (players.length) await tellPlayers(interaction, ctx, id, players, `🚫 The quest **${q.title}** was cancelled${q.cancel_reason ? `: ${q.cancel_reason}` : '.'}`);
      return archiveRoom(interaction.client, ctx, id);
    }

    // DM sign-up list
    case 'dm': {
      const v = dmListView(db, id, who);
      return fromPublicPost ? interaction.reply(v) : interaction.update(v);
    }
    case 'deny': {
      const r = deny(db, id, interaction.values[0]);
      logAction(db, me, 'quest decline', { target: r.signup.discord_id, details: r.quest.title });
      const user = await interaction.client.users.fetch(r.signup.discord_id).catch(() => null);
      const sent = await user?.send(`Your sign-up for the quest **${r.quest.title}** was declined by a DM. ` +
        `If you still want to join, talk to <@${me}> directly.`).then(() => true).catch(() => false);
      await interaction.update(dmListView(db, id, who, `Declined <@${r.signup.discord_id}>.` +
        (sent ? ' They got a DM about it.' : " I couldn't DM them (their DMs may be closed), so tell them yourself.")));
      return afterSignupChange(interaction, ctx, id);
    }
    case 'allow':
      allow(db, id, interaction.values[0]);
      await interaction.update(dmListView(db, id, who, 'They are back on the list.'));
      return afterSignupChange(interaction, ctx, id);
    case 'close': case 'reopen':
      setOpen(db, id, action === 'reopen');
      await interaction.update(dmListView(db, id, who, action === 'close' ? '🔒 Sign-ups closed.' : '🔓 Sign-ups open again.'));
      return afterSignupChange(interaction, ctx, id);

    // players
    case 'signup': return interaction.reply(signupView(db, id, me));
    case 'pick': {
      const r = signUp(db, id, me, interaction.values[0]);
      await interaction.update(signupView(db, id, me, r.changed ? `✅ Switched to **${r.character.name}**.` : '✅ You\'re in!'));
      return afterSignupChange(interaction, ctx, id);
    }
    case 'withdraw':
      withdraw(db, id, me);
      await interaction.update(view(card(COLORS.stone, text("You've withdrawn from this quest. Press ✋ on the quest to sign up again."))));
      return afterSignupChange(interaction, ctx, id);
    default:
  }
}
