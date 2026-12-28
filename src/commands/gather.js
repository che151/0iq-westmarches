// Gathering: pick an activity (forage, mine…), then a place. With only one place to go, it rolls right away.
import { SlashCommandBuilder } from 'discord.js';
import { gather, getActivity, getArea, listActivities, listAreas } from '../game/gather.js';
import { getStatus, assertCanAct } from '../game/actions.js';
import { getQty } from '../game/inventory.js';
import { effectiveDm } from '../game/world.js';
import { lockedText } from '../game/unlocks.js';
import { ButtonStyle, button, card, cid, COLORS, open, row, text, view } from '../ui/kit.js';

export const data = new SlashCommandBuilder()
  .setName('gather')
  .setDescription("Use today's action to gather resources")
  .addStringOption((o) => o.setName('where').setDescription('What kind of gathering (leave it empty to pick)').setAutocomplete(true));

const RARITY_COLOR = { common: 0x99aab5, uncommon: 0x3ba55d, rare: 0x5865f2, 'very rare': 0x9b59b6, legendary: 0xe67e22 };
const RARITY_ICON = { common: '⚪', uncommon: '🟢', rare: '🔵', 'very rare': '🟣', legendary: '🟠' };

const inRows = (buttons) => {
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push(row(buttons.slice(i, i + 5)));
  return rows;
};

// Activities players can do somewhere right now.
const doable = (db) => listActivities(db).filter((a) => listAreas(db, { activity: a.key }).some((x) => x.state === 'open'));

// One button per activity, plus whatever else goes next to them (the craft button).
export function activityRows(db, ...more) {
  return inRows([...doable(db).map((a) => button(cid('gather', 'do', a.key), `${a.emoji} ${a.verb}`, ButtonStyle.Success)), ...more.filter(Boolean)]);
}

function activitiesView(db) {
  const list = doable(db);
  return view(card(COLORS.green, text('## 🧺 Gather\n' + (list.length ? 'What do you want to do today?' : 'There is nowhere to gather right now.'))),
    activityRows(db), row(open('status')));
}

export function placesView(db, activityKey) {
  const a = getActivity(db, activityKey);
  const areas = listAreas(db, { activity: a.key });
  const lines = areas.map((x) => `**${x.name}**${x.description ? `\n${x.description}` : ''}` +
    (x.state === 'locked' ? `\n${lockedText(x.project)}` : ''));
  return view(
    card(COLORS.green, text(`## ${a.emoji} ${a.name}: where?\n-# Picking a place uses today's action.`),
      text(lines.join('\n\n').slice(0, 3500) || '*Nowhere yet.*')),
    inRows(areas.filter((x) => x.state === 'open').slice(0, 20)
      .map((x) => button(cid('gather', 'at', x.id), x.name.slice(0, 80), ButtonStyle.Success))),
    row(open('status')),
  );
}

// The next screen after picking an activity: the places, or the result if there's only one to go to.
async function activityView(interaction, ctx, activityKey) {
  const { db, clock } = ctx;
  const a = getActivity(db, activityKey);
  assertCanAct(getStatus(db, interaction.user.id, { now: new Date(), ...clock }));
  const areas = listAreas(db, { activity: a.key });
  if (areas.length === 1 && areas[0].state === 'open') return resultView(interaction, ctx, areas[0]);
  return placesView(db, a.key);
}

// Lets the DM who runs that place know (or all DMs, if nobody runs it or their DMs are closed),
// without saying anything about the find itself. It also waits in /admin → ✨ Discoveries.
async function tellDm(interaction, { db, config, announce }, r) {
  const message = `✨ ${interaction.user} rolled a **${r.roll}** (${r.activity.name}, ${r.area.name}). Secret discovery!`;
  const dm = effectiveDm(db, r.area.location_id);
  if (dm) {
    const user = await interaction.client.users.fetch(dm).catch(() => null);
    const sent = await user?.send(`${message}\nOnly you got this message. Say what they found in \`/admin\` → ✨ Discoveries.`)
      .then(() => true).catch(() => false);
    if (sent) return;
  }
  const dmRole = interaction.guild?.roles.cache.find((role) => role.name === config.dmRoleName);
  await announce(interaction.channelId, { content: `${dmRole ?? 'DMs'}: ${message}`, allowedMentions: { roles: dmRole ? [dmRole.id] : [] } }).catch(() => {});
}

// Gathers there and returns the result screen.
async function resultView(interaction, { db, config, clock, announce }, area) {
  const r = gather(db, interaction.user.id, area.activity, { areaId: area.id, now: new Date(), ...clock });
  const title = `## ${r.activity.emoji} ${r.activity.name}: ${r.area.name}`;
  const next = `-# Next action <t:${Math.floor(r.resetAt.getTime() / 1000)}:R>.`;
  const shortcuts = row(open('inventory'), open('recipes'));

  if (r.secret) {
    await tellDm(interaction, { db, config, announce }, r);
    return view(card(COLORS.gold,
      text(`${title}
You rolled a **${r.roll}**… ✨ **Secret discovery!**
A DM will tell you what you found.`), text(next)), shortcuts);
  }
  const icon = RARITY_ICON[r.item.rarity] ?? '';
  return view(card(RARITY_COLOR[r.item.rarity] ?? COLORS.stone,
    text(`${title}
You rolled **${r.roll}** and found **${r.qty} ${r.item.name}** ${icon} *(${r.item.rarity ?? 'unknown'})*` +
      (r.item.description ? `
*${r.item.description}*` : '') + `
You now have **${getQty(db, r.player.id, r.item.id)}**.`),
    text(next)), shortcuts);
}

export async function execute(interaction, ctx) {
  const where = interaction.options.getString('where');
  await interaction.reply(where ? await activityView(interaction, ctx, where) : activitiesView(ctx.db));
}

export async function autocomplete(interaction, { db }) {
  const q = interaction.options.getFocused().toLowerCase();
  await interaction.respond(doable(db).filter((a) => `${a.name} ${a.verb}`.toLowerCase().includes(q))
    .map((a) => ({ name: `${a.emoji} ${a.name}`, value: a.key })));
}

export async function handleWidget(interaction, ctx) {
  const [, action, arg] = interaction.customId.split(':');
  if (action === 'do') return interaction.update(await activityView(interaction, ctx, arg));
  if (action === 'at') return interaction.update(await resultView(interaction, ctx, getArea(ctx.db, arg)));
}
