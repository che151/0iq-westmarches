import { SlashCommandBuilder } from 'discord.js';
import { getStatus } from '../game/gather.js';
import { nextReset } from '../game/time.js';
import { PRIVATE } from './util.js';

export const data = new SlashCommandBuilder()
  .setName('status')
  .setDescription('Can you act today, or what are you crafting?');

export async function execute(interaction, { db, config }) {
  const now = new Date();
  const s = getStatus(db, interaction.user.id, { now, timezone: config.timezone });
  const reset = `<t:${Math.floor(nextReset(now, config.timezone).getTime() / 1000)}:R>`;
  let content;
  if (s.craft) {
    content = `🔨 You're crafting **${s.craft.recipe_name}**, ready on ${s.craft.finishes_on}.`;
  } else if (s.action) {
    const what = s.action.item_name ? `found ${s.action.item_name}` : 'made a secret discovery';
    content = `✅ You've used today's action (${s.action.kind}, ${what}). Next action ${reset}.`;
  } else {
    content = '🟢 Your action is free today. Use `/gather` to use it.';
  }
  await interaction.reply({ content, flags: PRIVATE });
}
