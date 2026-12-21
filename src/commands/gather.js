import { SlashCommandBuilder } from 'discord.js';
import { gather, SOURCES } from '../game/gather.js';
import { getQty } from '../game/inventory.js';
import { card, COLORS, open, row, text, view } from '../ui/kit.js';


export const data = new SlashCommandBuilder()
  .setName('gather')
  .setDescription("Use today's action to gather resources")
  .addStringOption((o) => o.setName('where').setDescription('What kind of gathering').setRequired(true)
    .addChoices({ name: '🌿 Forage (herbs, plants, monster leftovers)', value: 'forage' },
      { name: '⛏️ Mining (stone, ores, gems, crystals)', value: 'mining' }));

const RARITY_COLOR = { common: 0x99aab5, uncommon: 0x3ba55d, rare: 0x5865f2, 'very rare': 0x9b59b6, legendary: 0xe67e22 };
const RARITY_ICON = { common: '⚪', uncommon: '🟢', rare: '🔵', 'very rare': '🟣', legendary: '🟠' };

export async function execute(interaction, ctx) {
  await interaction.reply(await gatherView(interaction, ctx, interaction.options.getString('where')));
}

// Gathers and returns the result screen. Also used by the buttons in /status.
export async function gatherView(interaction, { db, config, clock, announce }, source) {
  const now = new Date();
  const r = gather(db, interaction.user.id, source, { now, ...clock });
  const title = source === 'forage' ? '## 🌿 Foraging' : '## ⛏️ Mining';
  const next = `-# Next action <t:${Math.floor(r.resetAt.getTime() / 1000)}:R>.`;
  const shortcuts = row(open('inventory'), open('recipes'));

  if (r.secret) {
    const dmRole = interaction.guild?.roles.cache.find((role) => role.name === config.dmRoleName);
    // Let the DMs know, without saying anything about the find itself.
    await announce(interaction.channelId, {
      content: `✨ ${dmRole ?? 'DMs'}: ${interaction.user} rolled a **100** while ${source === 'forage' ? 'foraging' : 'mining'}. Secret discovery!`,
      allowedMentions: { roles: dmRole ? [dmRole.id] : [] },
    }).catch(() => {});
    return view(card(COLORS.gold,
      text(`${title}
You rolled a **100**… ✨ **Secret discovery!**
A DM will tell you what you found.`), text(next)), shortcuts);
  }
  const icon = RARITY_ICON[r.item.rarity] ?? '';
  return view(card(RARITY_COLOR[r.item.rarity] ?? COLORS.stone,
    text(`${title}
You rolled **${r.roll}** and found **${r.item.name}** ${icon} *(${r.item.rarity ?? 'unknown'})*` +
      (r.item.description ? `
*${r.item.description}*` : '') + `
You now have **${getQty(db, r.player.id, r.item.id)}**.`),
    text(next)), shortcuts);
}

export async function handleWidget(interaction, ctx) {
  const [, action, source] = interaction.customId.split(':');
  if (action === 'do' && SOURCES.includes(source)) await interaction.update(await gatherView(interaction, ctx, source));
}
