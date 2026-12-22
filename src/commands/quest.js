import {
  ActionRowBuilder, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import {
  allow, checkCap, clearSession, createDraft, deleteDraft, deny, formatRange, getQuest, markPosted, QUEST_TYPES, questsOf,
  setOpen, setQuestLocation, setSessionPart, signUp, signupState, signups, TIME_ZONES, updateQuest, updateQuestDetails, withdraw,
} from '../game/quests.js';
import { wallClock, offsetAt } from '../game/time.js';
import { GameError } from '../game/errors.js';
import { logAction } from '../game/staff.js';
import { syncQuestEvent } from '../questEvents.js';
import { notifyOverCap } from '../questWatch.js';
import { ButtonStyle, button, card, cid, COLORS, line, open, row, text, view } from '../ui/kit.js';
import { requireDm } from './util.js';
import { listLocations, placesIn } from '../game/world.js';

export const data = new SlashCommandBuilder()
  .setName('quest')
  .setDescription('The quest board (DMs)')
  .addSubcommand((s) => s.setName('new').setDescription('Write a new quest and post it'))
  .addSubcommand((s) => s.setName('mine').setDescription('Your drafts and posted quests'));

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
  const count = max ? `${list.length}/${max}` : `${list.length}`;
  return card(q.status === 'closed' ? COLORS.stone : COLORS.gold,
    text(`# 📜 ${q.title ?? '(untitled quest)'}` + (q.giver ? `\n*Posted by ${q.giver}*` : '') +
      `\n-# Run by <@${q.dm_discord_id}>`),
    facts.length && text(facts.join('\n')),
    q.description && line(),
    q.description && text(q.description),
    line(),
    text(`**Signed up (${count}):** ${list.length ? list.map((s) => s.character_name ?? s.player_name).join(', ') : 'nobody yet'}` +
      (q.status === 'closed' ? '\n🔒 **Sign-ups are closed.**' : '')),
  );
}

export function publicView(db, q) {
  return view(questCard(db, q), row(
    button(cid('quest', 'signup', q.id), '✋ Sign up / change', ButtonStyle.Success, q.status !== 'open'),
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
        : '\n-# Changes show up on the public post right away.'))),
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
        button(cid('quest', 'discard', q.id), '🗑️ Discard', ButtonStyle.Danger)]
      : [button(cid('quest', 'dm', q.id), '🛡️ Sign-ups'),
        q.status === 'open' ? button(cid('quest', 'close', q.id), '🔒 Close sign-ups')
          : button(cid('quest', 'reopen', q.id), '🔓 Reopen sign-ups')]),
  );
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

export function mineView(db, discordId) {
  const quests = questsOf(db, discordId);
  const icon = { draft: '📝', open: '📣', closed: '🔒' };
  return view(
    card(COLORS.blue, text('## 📜 Your quests\n' + (quests.length
      ? quests.map((q) => `${icon[q.status]} **${q.title ?? '(untitled)'}** · ${q.status}`).join('\n')
      : 'None yet.'))),
    quests.length && row(new StringSelectMenuBuilder().setCustomId(cid('quest', 'edit')).setPlaceholder('Open one…')
      .addOptions(quests.map((q) => ({ label: `${q.title ?? '(untitled)'}`.slice(0, 100), value: String(q.id),
        description: q.status, emoji: icon[q.status] })))),
    row(button(cid('quest', 'new'), '➕ New quest', ButtonStyle.Success)),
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
      default: signup?.character_id === c.id })));
  return view(
    card(signup ? COLORS.green : COLORS.gold, text(`## ${quest.title ?? 'Quest'}\n` + (notice ? `${notice}\n` : '') +
      (signup ? `You're signed up as **${signup.character_name ?? '(a removed PC)'}**.` : 'Which PC are you bringing?'))),
    row(picker),
    signup && row(button(cid('quest', 'withdraw', quest.id), 'Withdraw', ButtonStyle.Danger)),
  );
}

function dmListView(db, questId, notice = null) {
  const q = getQuest(db, questId);
  const all = signups(db, q.id);
  const inList = all.filter((s) => s.status === 'in');
  const denied = all.filter((s) => s.status === 'denied');
  const entry = (s) => `• <@${s.discord_id}> as **${s.character_name ?? '(removed PC)'}**` +
    (s.left_at ? ' · ⚠️ left the server' : '') +
    (s.sheet_url ? ` · [sheet](${s.sheet_url})` : ' · no sheet link');
  return view(
    card(COLORS.blue,
      text(`## 🛡️ Sign-ups: ${q.title ?? '(untitled)'}` + (notice ? `\n${notice}` : '')),
      text(inList.length ? inList.map(entry).join('\n') : 'Nobody has signed up yet.'),
      denied.length && text(`**Declined:** ${denied.map((s) => `<@${s.discord_id}>`).join(', ')}`)),
    inList.length && row(new StringSelectMenuBuilder().setCustomId(cid('quest', 'deny', q.id)).setPlaceholder('Decline a player…')
      .addOptions(inList.slice(0, 25).map((s) => ({ label: `${s.player_name} (${s.character_name ?? '?'})`.slice(0, 100), value: String(s.player_id) })))),
    denied.length && row(new StringSelectMenuBuilder().setCustomId(cid('quest', 'allow', q.id)).setPlaceholder('Let a declined player back in…')
      .addOptions(denied.slice(0, 25).map((s) => ({ label: s.player_name.slice(0, 100), value: String(s.player_id) })))),
    row(q.status === 'open' ? button(cid('quest', 'close', q.id), '🔒 Close sign-ups')
      : button(cid('quest', 'reopen', q.id), '🔓 Reopen sign-ups', ButtonStyle.Secondary, q.status === 'draft'),
    button(cid('quest', 'edit', q.id), '✏️ Edit quest')),
  );
}

// ---- Handlers ---------------------------------------------------------------------------

export async function execute(interaction, { db, config }) {
  requireDm(interaction, config);
  const sub = interaction.options.getSubcommand();
  if (sub === 'new') return interaction.reply(wizardView(db, createDraft(db, interaction.user.id)));
  return interaction.reply(mineView(db, interaction.user.id));
}

const DM_ACTIONS = new Set(['new', 'edit', 'type', 'continent', 'where', 'place', 'basics', 'basicsform', 'details', 'detailsform',
  'when', 'tz', 'day', 'day2', 'hour', 'minute', 'whenclear',
  'post', 'discard', 'dm', 'deny', 'allow', 'close', 'reopen']);

export async function handleWidget(interaction, ctx) {
  const { db, config, clock, announce } = ctx;
  const [, action, idText] = interaction.customId.split(':');
  const me = interaction.user.id;
  if (DM_ACTIONS.has(action)) requireDm(interaction, config);
  const id = action === 'edit' && interaction.isStringSelectMenu?.() ? Number(interaction.values[0]) : Number(idText);
  const fields = (k) => interaction.fields.getTextInputValue(k);
  const fromPublicPost = !interaction.message?.flags?.has?.(64); // pressed on the public quest post

  switch (action) {
    // the wizard
    case 'new': return interaction.update(wizardView(db, createDraft(db, me)));
    case 'edit': {
      const v = wizardView(db, getQuest(db, id));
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
      const note = await syncQuestEvent(interaction, db, config, id);
      if (note) await interaction.editReply(whenView(db, getQuest(db, id), clock, note)).catch(() => {});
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
      const message = await announce(interaction.channelId, publicView(db, { ...q, status: 'open' }));
      markPosted(db, id, { channelId: message.channelId, messageId: message.id });
      const note = await syncQuestEvent(interaction, db, config, id);
      return interaction.editReply(wizardView(db, getQuest(db, id), `✅ Posted: ${message.url}` + (note ? `\n${note}` : '')));
    }
    case 'discard':
      deleteDraft(db, id);
      return interaction.update(view(card(COLORS.stone, text('Draft discarded.'))));

    // DM sign-up list
    case 'dm': {
      const v = dmListView(db, id);
      return fromPublicPost ? interaction.reply(v) : interaction.update(v);
    }
    case 'deny': {
      const r = deny(db, id, interaction.values[0]);
      logAction(db, me, 'quest decline', { target: r.signup.discord_id, details: r.quest.title });
      const user = await interaction.client.users.fetch(r.signup.discord_id).catch(() => null);
      const sent = await user?.send(`Your sign-up for the quest **${r.quest.title}** was declined by a DM. ` +
        `If you still want to join, talk to <@${me}> directly.`).then(() => true).catch(() => false);
      await interaction.update(dmListView(db, id, `Declined <@${r.signup.discord_id}>.` +
        (sent ? ' They got a DM about it.' : " I couldn't DM them (their DMs may be closed), so tell them yourself.")));
      return afterSignupChange(interaction, ctx, id);
    }
    case 'allow':
      allow(db, id, interaction.values[0]);
      await interaction.update(dmListView(db, id, 'They are back on the list.'));
      return afterSignupChange(interaction, ctx, id);
    case 'close': case 'reopen':
      setOpen(db, id, action === 'reopen');
      await interaction.update(dmListView(db, id, action === 'close' ? '🔒 Sign-ups closed.' : '🔓 Sign-ups open again.'));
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
