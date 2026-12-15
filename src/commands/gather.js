import { SlashCommandBuilder } from 'discord.js';
import { gather } from '../game/gather.js';
import { nextReset } from '../game/time.js';

export const data = new SlashCommandBuilder()
  .setName('gather')
  .setDescription("Use today's action to gather resources")
  .addStringOption((o) => o.setName('where').setDescription('What kind of gathering').setRequired(true)
    .addChoices({ name: '🌿 Forage (herbs, plants, monster leftovers)', value: 'forage' },
      { name: '⛏️ Mining (stone, ores, gems, crystals)', value: 'mining' }));

const RARITY_ICON = { common: '⚪', uncommon: '🟢', rare: '🔵', 'very rare': '🟣', legendary: '🟠' };

export async function execute(interaction, { db, config }) {
  const source = interaction.options.getString('where');
  const now = new Date();
  const r = gather(db, interaction.user.id, source, { now, timezone: config.timezone });
  const verb = source === 'forage' ? '🌿 went foraging' : '⛏️ went mining';
  const next = `Next action <t:${Math.floor(nextReset(now, config.timezone).getTime() / 1000)}:R>.`;

  if (r.secret) {
    const dmRole = interaction.guild?.roles.cache.find((role) => role.name === config.dmRoleName);
    await interaction.reply({
      content: `${interaction.user} ${verb} and rolled a **100**… ✨ **Secret discovery!** ` +
        `${dmRole ? `${dmRole}` : 'A DM'} will tell you what you found. ${next}`,
      allowedMentions: { roles: dmRole ? [dmRole.id] : [], users: [] },
    });
    return;
  }
  const icon = RARITY_ICON[r.item.rarity] ?? '';
  await interaction.reply({
    content: `${interaction.user} ${verb} and rolled ${r.roll}: found **${r.item.name}** ` +
      `${icon} *(${r.item.rarity ?? 'unknown'})*. ${next}`,
    allowedMentions: { users: [] },
  });
}
