import { SlashCommandBuilder } from 'discord.js';
import { gather } from '../game/gather.js';


export const data = new SlashCommandBuilder()
  .setName('gather')
  .setDescription("Use today's action to gather resources")
  .addStringOption((o) => o.setName('where').setDescription('What kind of gathering').setRequired(true)
    .addChoices({ name: '🌿 Forage (herbs, plants, monster leftovers)', value: 'forage' },
      { name: '⛏️ Mining (stone, ores, gems, crystals)', value: 'mining' }));

const RARITY_ICON = { common: '⚪', uncommon: '🟢', rare: '🔵', 'very rare': '🟣', legendary: '🟠' };

export async function execute(interaction, { db, config, clock, announce }) {
  const source = interaction.options.getString('where');
  const now = new Date();
  const r = gather(db, interaction.user.id, source, { now, ...clock });
  const verb = source === 'forage' ? '🌿 went foraging' : '⛏️ went mining';
  const next = `Next action <t:${Math.floor(r.resetAt.getTime() / 1000)}:R>.`;

  if (r.secret) {
    const dmRole = interaction.guild?.roles.cache.find((role) => role.name === config.dmRoleName);
    await interaction.reply(`You ${verb.slice(3)} and rolled a **100**… ✨ **Secret discovery!** ` +
      `A DM will tell you what you found. ${next}`);
    // Let the DMs know, without saying anything about the find itself.
    await announce(interaction.channelId, {
      content: `✨ ${dmRole ?? 'DMs'}: ${interaction.user} rolled a **100** while ${source === 'forage' ? 'foraging' : 'mining'}. Secret discovery!`,
      allowedMentions: { roles: dmRole ? [dmRole.id] : [] },
    }).catch(() => {});
    return;
  }
  const icon = RARITY_ICON[r.item.rarity] ?? '';
  await interaction.reply({
    content: `You ${verb.slice(3)} and rolled ${r.roll}: found **${r.item.name}** ` +
      `${icon} *(${r.item.rarity ?? 'unknown'})*. ${next}`,
  });
}
