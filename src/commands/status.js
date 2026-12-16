import { SlashCommandBuilder } from 'discord.js';
import { getStatus } from '../game/actions.js';
import { formatWait } from '../game/time.js';
import { ButtonStyle, button, card, cid, COLORS, open, row, text, view } from '../ui/kit.js';

export const data = new SlashCommandBuilder()
  .setName('status')
  .setDescription('Can you act today, or what are you crafting?');

export function statusView(db, discordId, clock) {
  const now = new Date();
  const s = getStatus(db, discordId, { now, ...clock });
  const reset = `in ${formatWait(s.resetAt - now)} (<t:${Math.floor(s.resetAt.getTime() / 1000)}:t>)`;
  let body;
  let color;
  if (s.craft) {
    const ts = Math.floor(s.craftReadyAt.getTime() / 1000);
    body = `🔨 You're crafting **${s.craft.recipe_name}**.\nIt's ready in ${formatWait(s.craftReadyAt - now)} ` +
      `(<t:${ts}:f>), and you can act again then.`;
    color = COLORS.blue;
  } else if (s.action) {
    const what = s.action.kind === 'craft' ? `crafted ${s.action.recipe_name}`
      : s.action.item_name ? `gathered ${s.action.item_name}` : 'made a secret discovery';
    body = `✅ You've used today's action (${what}).\nNext action ${reset}.`;
    color = COLORS.stone;
  } else {
    body = '🟢 **Your action is free today.**\nGather something, or craft from your recipes.';
    color = COLORS.green;
  }
  const delivered = s.delivered.map((d) => `📦 Your **${d.recipe_name}** finished: +${d.output_qty} ${d.output_name}.`);
  return view(
    card(color, text('## 🎲 Actions'), delivered.length && text(delivered.join('\n')), text(body)),
    s.canAct ? row(button(cid('gather', 'do', 'forage'), '🌿 Forage', ButtonStyle.Success),
      button(cid('gather', 'do', 'mining'), '⛏️ Mine', ButtonStyle.Success),
      button(cid('craft', 'open'), '🔨 Craft', ButtonStyle.Success), open('recipes'), open('inventory'))
      : row(open('inventory'), open('recipes')),
  );
}

export async function execute(interaction, { db, clock }) {
  await interaction.reply(statusView(db, interaction.user.id, clock));
}

export async function handleWidget(interaction, { db, clock }) {
  if (interaction.customId === 'status:open') await interaction.reply(statusView(db, interaction.user.id, clock));
}
