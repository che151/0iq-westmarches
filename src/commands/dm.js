import {
  ActionRowBuilder, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { setUnlockedBy } from '../game/catalog.js';
import { ButtonStyle, button, card, cid, COLORS, line, note, open, row, text, view } from '../ui/kit.js';
import { dmGive, isCoins, searchItemNames } from '../game/inventory.js';
import { GameError } from '../game/errors.js';
import { formatCoins } from '../game/money.js';
import { finishCraftNow, resetAction } from '../game/actions.js';
import {
  addProject, dmApprove, dmCancel, dmFinish, editProject, findProject, formatCost, getCosts, getProject, removeProject, STATUS_LABEL,
  saveProjectForm, setCost,
} from '../game/projects.js';
import { isAdmin, requireAdmin, requireDm } from './util.js';
import { nextReset } from '../game/time.js';
import { fundProjects, tellWaiting } from '../projectWatch.js';
import { changeNotice, logAction, showQty, takeFromPlayer } from '../game/staff.js';
import {
  CONTRIB_ACTIONS, contributionsView, contributionWidget, form, levelUpAnswer, pickLevelUp, PLAYER_ACTIONS, playerCard, playerWidget,
} from './staff-ui.js';
import { pickerView, pickerWidget } from './picker.js';
import { listCharacters, requirePlayer } from '../game/players.js';

const target = (o) => o.setName('player').setDescription('Which player').setRequired(true);
const item = (o) => o.setName('item').setDescription('Item name, or "gold"').setRequired(true).setAutocomplete(true);
const optional = (fn) => (o) => fn(o).setRequired(false);
const project = (o) => o.setName('project').setDescription('Which project').setRequired(true).setAutocomplete(true);
const reason = (o) => o.setName('reason').setDescription('Optional: why, e.g. "Drowned Lighthouse loot". The player sees it').setMaxLength(200);
const amount = (o) => o.setName('amount')
  .setDescription('How many. For gold: "3 gp 5 sp", "250 cp" or just "3" for 3 gp').setRequired(true);

export const data = new SlashCommandBuilder()
  .setName('dm')
  .setDescription('DM tools')
  .addSubcommand((s) => s.setName('player').setDescription("A player's card: inventory, PCs, today's action, and buttons to manage them")
    .addUserOption(target))
  .addSubcommand((s) => s.setName('contributions')
    .setDescription('The latest contributions to the hub, to revert one made by mistake')
    .addUserOption((o) => o.setName('player').setDescription('Only this player\'s contributions')))
  .addSubcommand((s) => s.setName('give').setDescription('Give a player items or gold (leave item empty to search and pick several)')
    .addUserOption(target).addStringOption(optional(item)).addStringOption(optional(amount)).addStringOption(reason))
  .addSubcommand((s) => s.setName('take').setDescription('Take items or gold from a player (leave item empty to pick from their inventory)')
    .addUserOption(target).addStringOption(optional(item)).addStringOption(optional(amount)).addStringOption(reason))
  .addSubcommand((s) => s.setName('level-up').setDescription('Level up a PC and tell its player (or set the level on the card)')
    .addUserOption(target))
  .addSubcommand((s) => s.setName('finish-craft')
    .setDescription("Finish a player's running craft right now (for testing or story reasons)")
    .addUserOption(target))
  .addSubcommand((s) => s.setName('reset-action')
    .setDescription("Undo a player's action: a gather takes the item back, a running craft refunds it")
    .addUserOption(target))
  .addSubcommand((s) => s.setName('panel')
    .setDescription('Post the welcome panel with buttons for everything in this channel (then pin it)'))
  .addSubcommandGroup((g) => g.setName('project').setDescription('Manage hub buildings and upgrades')
    .addSubcommand((s) => s.setName('form')
      .setDescription('Create a project, or edit one, in a form with all its fields and costs')
      .addStringOption((o) => o.setName('project').setDescription('Leave empty to create a new one').setAutocomplete(true)))
    .addSubcommand((s) => s.setName('add').setDescription('Add a new building level or upgrade')
      .addStringOption((o) => o.setName('name').setDescription('e.g. "Forge level 3" or "Lighthouse"').setRequired(true))
      .addIntegerOption((o) => o.setName('days').setDescription('Days to build').setMinValue(1).setRequired(true))
      .addStringOption((o) => o.setName('description').setDescription('What it is or does'))
      .addStringOption((o) => o.setName('building').setDescription('For a building level: the building, e.g. "Forge"'))
      .addIntegerOption((o) => o.setName('level').setDescription('For a building level: its level').setMinValue(1)))
    .addSubcommand((s) => s.setName('edit').setDescription("Change a project's description or build days")
      .addStringOption(project)
      .addStringOption((o) => o.setName('description').setDescription('New description'))
      .addIntegerOption((o) => o.setName('days').setDescription('New days to build').setMinValue(1)))
    .addSubcommand((s) => s.setName('cost').setDescription('Set what a project costs. Amount 0 removes that cost')
      .addStringOption(project).addStringOption(item).addStringOption(amount))
    .addSubcommand((s) => s.setName('remove').setDescription('Delete a project that is not voted or built')
      .addStringOption(project))
    .addSubcommand((s) => s.setName('approve').setDescription('Approve a project without (or before the end of) a vote')
      .addStringOption(project))
    .addSubcommand((s) => s.setName('cancel')
      .setDescription('Stop a vote, approval or build. A build gives its costs back to the hub')
      .addStringOption(project))
    .addSubcommand((s) => s.setName('finish').setDescription('Finish a build right now')
      .addStringOption(project)));

const show = (r) => (r.item.name === 'Coins' ? formatCoins(r.qty) : `${r.qty} ${r.item.name}`);
const showTotal = (r) => (r.item.name === 'Coins' ? formatCoins(r.total) : `${r.total} ${r.item.name}`);

export async function execute(interaction, ctx) {
  const { db, config, clock } = ctx;
  requireDm(interaction, config);
  if (interaction.options.getSubcommandGroup() === 'project') {
    await projectCommand(interaction, ctx);
    const sub = interaction.options.getSubcommand(); // logged only once it worked
    if (sub !== 'form') {
      logAction(db, interaction.user.id, `project ${sub}`, { details: interaction.options.getString('project') ?? interaction.options.getString('name') });
    }
    return;
  }
  const sub = interaction.options.getSubcommand();
  if (sub === 'panel') {
    requireAdmin(interaction, config);
    return postPanel(interaction, clock);
  }
  const user = interaction.options.getUser('player');
  if (sub === 'contributions') return interaction.reply(contributionsView(db, user?.id ?? null));
  const admin = isAdmin(interaction, config);
  if (sub === 'player') return interaction.reply(playerCard(db, user.id, { admin, clock }));
  if (sub === 'level-up') {
    const pcs = listCharacters(db, requirePlayer(db, user.id, 'That player').id);
    return interaction.reply(pcs.length === 1 && pcs[0].level ? await levelUpAnswer(interaction, db, pcs[0].id, admin) : pickLevelUp(db, user.id));
  }
  if ((sub === 'give' || sub === 'take') && !interaction.options.getString('item')) {
    // no item: the form to give, or the player's inventory to pick from
    return interaction.reply(pickerView(db, interaction.user.id, sub, user.id));
  }
  if (sub === 'finish-craft') {
    const r = finishCraftNow(db, user.id, { ...clock });
    const d = r.delivered[0];
    logAction(db, interaction.user.id, 'finish craft', { target: user.id, details: `${d.recipe_name} → +${d.output_qty} ${d.output_name}` });
    // tell the player too: the minute check only announces crafts it delivers itself
    const sent = await user.send(note(`📦 A DM finished your **${d.recipe_name}**: +${d.output_qty} ${d.output_name}.`, 'inventory', 'status')).then(() => true).catch(() => false); // they may have DMs closed
    await interaction.reply(`You finished ${user}'s **${d.recipe_name}**: +${d.output_qty} ${d.output_name}.` +
      (sent ? ' They got a DM about it.' : " I couldn't DM them (their DMs may be closed), so tell them yourself."));
    return;
  }
  if (sub === 'reset-action') {
    const r = resetAction(db, user.id, { ...clock });
    logAction(db, interaction.user.id, 'undo action', { target: user.id, details: r.action.kind });
    await interaction.reply(`You gave ${user} back today's action.`);
    return;
  }
  const itemName = interaction.options.getString('item');
  const amt = interaction.options.getString('amount');
  if (!amt) throw new GameError('Say how many too, or leave the item empty to use the form.');
  const r = sub === 'give' ? dmGive(db, user.id, itemName, amt) : takeFromPlayer(db, user.id, itemName, amt);
  const why = interaction.options.getString('reason');
  logAction(db, interaction.user.id, sub, { target: user.id, details: showQty(r.item, r.qty) + (why ? ` (${why})` : ''),
    undo: { type: sub, player: user.id, items: [[r.item.id, r.qty]] } });
  const verb = sub === 'give' ? `gave **${show(r)}** to` : `took **${show(r)}** from`;
  const sent = await user.send(note(changeNotice(sub, interaction.user.id, `**${show(r)}**`, why), 'inventory')).then(() => true).catch(() => false);
  await interaction.reply(`You ${verb} ${user}. They now have ${showTotal(r)}.` +
    (sent ? ' They got a DM about it.' : " I couldn't DM them (their DMs may be closed)."));
}

// Any DM can create, edit and decide on projects; deleting one is for admins.
const ADMIN_PROJECT = new Set(['remove']);

async function projectCommand(interaction, ctx) {
  const { db } = ctx;
  if (ADMIN_PROJECT.has(interaction.options.getSubcommand())) requireAdmin(interaction, ctx.config);
  const sub = interaction.options.getSubcommand();
  const o = interaction.options;
  const name = o.getString('project');
  if (sub === 'form') return interaction.showModal(projectForm(name ? findProject(db, name) : null, db));
  let content;
  if (sub === 'add') {
    const p = addProject(db, {
      name: o.getString('name'), buildDays: o.getInteger('days'), description: o.getString('description'),
      building: o.getString('building'), level: o.getInteger('level'),
    });
    content = `Added the project **${p.name}**. Set its costs with \`/dm project cost\`.`;
  } else if (sub === 'edit') {
    const p = editProject(db, name, { description: o.getString('description'), buildDays: o.getInteger('days') });
    content = `Updated **${p.name}**: ${p.build_days} day${p.build_days === 1 ? '' : 's'} to build.` +
      (p.description ? `\n> ${p.description}` : '');
  } else if (sub === 'cost') {
    const r = setCost(db, name, o.getString('item'), o.getString('amount'));
    content = `Set the cost of **${r.project.name}** to: ${r.costs.length ? r.costs.map(formatCost).join(', ') : 'nothing'}.`;
  } else if (sub === 'remove') {
    content = `Removed the project **${removeProject(db, name).name}**.`;
  } else {
    const r = await decideProject(interaction, ctx, sub, name);
    await interaction.reply({ content: r.content, allowedMentions: { parse: [] } });
    return r.after();
  }
  await interaction.reply({ content, allowedMentions: { parse: [] } });
}

// A DM decides on a project: 'approve' (skip the vote), 'cancel' (a build refunds the hub) or 'finish'.
// Returns the answer for the DM, and `after` to run once answered (public news, paying for the queue).
export async function decideProject(interaction, ctx, sub, name) {
  const { db, announce } = ctx;
  const announceHere = (t) => announce(interaction.channelId, { content: t }).catch(() => {});
  if (sub === 'approve') {
    const p = dmApprove(db, name, { channelId: interaction.channelId });
    if (p.wasVoting) await endPoll(interaction, p.poll_channel_id, p.poll_message_id);
    return {
      content: `You approved **${p.name}**. It'll be paid from the hub fund as soon as there's enough.`,
      after: async () => {
        await announceHere(`✅ The DMs approved **${p.name}**!`);
        await fundProjects(ctx);
        await tellWaiting(ctx, p.id);
      },
    };
  }
  if (sub === 'cancel') {
    const r = dmCancel(db, name);
    if (r.project.status === 'voting') await endPoll(interaction, r.project.poll_channel_id, r.project.poll_message_id);
    if (r.project.cancel_poll_message_id) {
      await endPoll(interaction, r.project.cancel_poll_channel_id, r.project.cancel_poll_message_id);
    }
    const back = r.refunded.length ? ` The hub fund got back ${r.refunded.map(formatCost).join(', ')}.` : '';
    return {
      content: `You cancelled **${r.project.name}**. It can be proposed again.${back}`,
      after: async () => { await announceHere(`🚫 The DMs cancelled **${r.project.name}**.${back}`); await fundProjects(ctx); },
    };
  }
  if (sub === 'finish') {
    const p = dmFinish(db, name);
    return {
      content: `You finished the construction of **${p.name}**.`,
      after: async () => { await announceHere(`🎉 **${p.name}** is built!`); await fundProjects(ctx); },
    };
  }
  throw new Error(`Unknown project decision: ${sub}`);
}

// The welcome panel: a public message whose buttons open each screen privately for whoever presses them.
export function panelView(clock) {
  // A Discord timestamp shows in each reader's own time zone; ":t" shows only the time of day.
  const reset = `<t:${Math.floor(nextReset(new Date(), clock.timezone, clock.resetHour).getTime() / 1000)}:t>`;
  return view(
    card(COLORS.gold,
      text('# ⚔️ West Marches\nYour downtime between adventures. Press a button: only you will see the answer.'),
      line(),
      text('**New here?** Press 👋 **Join**, then add your character under 👤 **PCs**.\n\n' +
        '**Every day** you get one action: 🌿 forage or ⛏️ mine for materials, or 🔨 craft something. ' +
        `Find them under 🎲 **Actions**. Your action resets every day at ${reset} (your time).\n\n` +
        '**The hub** is everyone\'s: 🤝 contribute materials and gold, then 🏛️ propose and vote on what to build next.\n')),
    row(button(cid('register', 'open'), '👋 Join', ButtonStyle.Success)),
    row(button(cid('status', 'open'), '🎲 Actions', ButtonStyle.Primary), open('character'), open('inventory'), open('recipes')),
    row(open('shop'), open('trade'), open('hub'), open('projects'), open('help')),
  );
}

export async function postPanel(interaction, clock, panel = panelView(clock)) {
  const channel = await interaction.client.channels.fetch(interaction.channelId);
  let message;
  try {
    message = await channel.send(panel);
  } catch {
    return interaction.reply("I can't post in this channel. Give me View Channel and Send Messages here.");
  }
  const pinned = await message.pin().then(() => true).catch(() => false);
  await interaction.reply(pinned ? 'Panel posted and pinned. ✅'
    : 'Panel posted. Pin it yourself (I need the Pin Messages permission to do it).');
}

// One form for creating or editing a project, costs included.
export function projectForm(p, db) {
  const input = (id, label, style, { value, placeholder, required = false, max = 100 } = {}) => {
    const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max);
    if (value) t.setValue(String(value));
    if (placeholder) t.setPlaceholder(placeholder);
    return new ActionRowBuilder().addComponents(t);
  };
  return new ModalBuilder().setCustomId(cid('dm', 'projectform', p?.id ?? 'new'))
    .setTitle(p ? `Edit ${p.name}`.slice(0, 45) : 'New hub project')
    .addComponents(
      input('name', 'Name', TextInputStyle.Short, { value: p?.name, placeholder: 'Forge level 3, Lighthouse…', required: true, max: 80 }),
      input('building', 'Building and level (empty for an upgrade)', TextInputStyle.Short,
        { value: p?.building ? `${p.building} ${p.level}` : '', placeholder: 'Forge 3', max: 60 }),
      input('days', 'Days to build', TextInputStyle.Short, { value: p?.build_days ?? 1, required: true, max: 3 }),
      input('description', 'Description', TextInputStyle.Paragraph, { value: p?.description, max: 500 }),
      input('effects', 'Effects once built (what it does)', TextInputStyle.Paragraph,
        { value: p?.effects, placeholder: 'Unlocks steel smelting. +1 ore when mining…', max: 1000 }),
    );
}

export async function handleWidget(interaction, ctx) {
  const { db, config } = ctx;
  const [, action, id] = interaction.customId.split(':');
  if (PLAYER_ACTIONS.has(action)) return playerWidget(interaction, ctx);
  if (CONTRIB_ACTIONS.has(action)) return contributionWidget(interaction, ctx);
  if (action === 'pk') return pickerWidget(interaction, ctx);
  requireDm(interaction, config);
  if (action === 'projunlock') {
    const v = interaction.values[0];
    setUnlockedBy(db, 'hub_projects', id, v === '0' ? null : Number(v));
    logAction(db, interaction.user.id, 'project unlock', { details: `${getProject(db, id).name} ← ${v === '0' ? 'nothing' : getProject(db, v).name}` });
    return interaction.update(projectCard(db, Number(id), '🔓 Saved'));
  }
  if (action === 'projedit') return interaction.showModal(projectForm(getProject(db, Number(id)), db));
  if (action !== 'projectform') return;
  const f = (k) => interaction.fields.getTextInputValue(k);
  const r = saveProjectForm(db, id === 'new' ? null : Number(id), {
    name: f('name'), buildingLevel: f('building'), days: f('days'), description: f('description'), effects: f('effects'),
  });
  const p = r.project;
  logAction(db, interaction.user.id, id === 'new' ? 'project create' : 'project edit', { details: p.name });
  const v = projectCard(db, p.id, id === 'new' ? '✅ Created' : '✏️ Saved');
  // edited from its card: the card changes in place; from a menu: a new private message
  await (id !== 'new' && interaction.isFromMessage?.() && interaction.message?.flags?.has?.(64) ? interaction.update(v) : interaction.reply(v));
}

// A project as staff see it after saving: everything about it, and buttons to set costs and what unlocks it.
export function projectCard(db, projectId, notice = null) {
  const p = getProject(db, projectId);
  const costs = getCosts(db, p.id);
  const unlock = p.unlocked_by ? getProject(db, p.unlocked_by) : null;
  const others = db.prepare('SELECT id, name FROM hub_projects WHERE id != ? ORDER BY building IS NULL, building, level, name LIMIT 24')
    .all(p.id);
  return view(card(COLORS.green,
    text(`## ${notice ? `${notice}: ` : ''}${p.name}\n` +
      (p.building ? `${p.building}, level ${p.level}` : 'One-off upgrade') + ` · ${p.build_days} day${p.build_days === 1 ? '' : 's'} to build` +
      ` · ${STATUS_LABEL[p.status]}`),
    p.description && text(`*${p.description}*`),
    text(`**Effects:** ${p.effects ?? '*not written yet*'}`),
    line(),
    text(`**Cost:** ${costs.length ? costs.map(formatCost).join(' · ') : 'nothing yet'}\n` +
      `**Unlocked by:** ${unlock ? `${unlock.name} (hidden until it starts building)` : 'nothing, it can be proposed any time'}`)),
  row(new StringSelectMenuBuilder().setCustomId(cid('dm', 'projunlock', p.id)).setPlaceholder('Unlocked by…')
    .addOptions([{ label: 'Nothing (always available)', value: '0', default: !unlock },
      ...others.map((o) => ({ label: o.name.slice(0, 100), value: String(o.id), default: o.id === p.unlocked_by }))])),
  row(
    button(cid('dm', 'projedit', p.id), '✏️ Edit', ButtonStyle.Primary),
    button(cid('dm', 'pk', 'open', 'projcost', p.id), '💰 Set costs', ButtonStyle.Primary, ['building', 'built'].includes(p.status)),
    button(cid('admin', 'menu'), '◀ Menu'),
  ));
}

// Close the Discord poll of a project the DM decided on.
async function endPoll(interaction, channelId, messageId) {
  try {
    const channel = await interaction.client.channels.fetch(channelId);
    const message = await channel.messages.fetch(messageId);
    await message.poll?.end();
  } catch { /* already over or deleted */ }
}

export async function autocomplete(interaction, { db }) {
  const focused = interaction.options.getFocused(true);
  if (focused.name === 'project') {
    const rows = db.prepare('SELECT name FROM hub_projects WHERE name LIKE ? ORDER BY name LIMIT 25')
      .all(`%${focused.value.trim()}%`);
    return interaction.respond(rows.map((r) => ({ name: r.name, value: r.name })));
  }
  const typed = focused.value;
  const names = isCoins(typed) ? ['Coins'] : searchItemNames(db, typed);
  await interaction.respond(names.map((n) => ({ name: n === 'Coins' ? 'Coins (gold)' : n, value: n })));
}
