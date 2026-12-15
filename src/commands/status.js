import { SlashCommandBuilder } from 'discord.js';
import { getStatus } from '../game/actions.js';
import { formatWait } from '../game/time.js';
import { PRIVATE } from './util.js';

export const data = new SlashCommandBuilder()
  .setName('status')
  .setDescription('Can you act today, or what are you crafting?');

export async function execute(interaction, { db, clock }) {
  const now = new Date();
  const s = getStatus(db, interaction.user.id, { now, ...clock });
  const reset = `in ${formatWait(s.resetAt - now)} (<t:${Math.floor(s.resetAt.getTime() / 1000)}:t>)`;
  let content;
  if (s.craft) {
    const ts = Math.floor(s.craftReadyAt.getTime() / 1000);
    content = `🔨 You're crafting **${s.craft.recipe_name}**. It's ready in ${formatWait(s.craftReadyAt - now)} ` +
      `(<t:${ts}:f>), and you can act again then.`;
  } else if (s.action) {
    const what = s.action.kind === 'craft' ? `crafted ${s.action.recipe_name}`
      : s.action.item_name ? `gathered ${s.action.item_name}` : 'made a secret discovery';
    content = `✅ You've used today's action (${what}). Next action ${reset}.`;
  } else {
    content = '🟢 Your action is free today. Use `/gather` or `/craft`.';
  }
  if (s.delivered.length) {
    content = s.delivered.map((d) => `📦 Your **${d.recipe_name}** finished: +${d.output_qty} ${d.output_name}.`)
      .join('\n') + '\n' + content;
  }
  await interaction.reply({ content, flags: PRIVATE });
}
