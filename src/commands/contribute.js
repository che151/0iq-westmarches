import { SlashCommandBuilder } from 'discord.js';
import { contribute } from '../game/hub.js';
import { formatCoins } from '../game/money.js';
import { getPlayer } from '../game/players.js';
import { fundProjects } from '../projectWatch.js';

export const data = new SlashCommandBuilder()
  .setName('contribute')
  .setDescription('Give items or gold to the hub fund (free, does not use your action)')
  .addStringOption((o) => o.setName('item').setDescription('An item you have, or "gold"').setRequired(true).setAutocomplete(true))
  .addStringOption((o) => o.setName('amount')
    .setDescription('How many, or "all". For gold: "3 gp 5 sp", "250 cp" or "3" for 3 gp').setRequired(true));

export async function execute(interaction, ctx) {
  const { db } = ctx;
  const r = contribute(db, interaction.user.id, interaction.options.getString('item'), interaction.options.getString('amount'));
  const gold = r.item.name === 'Coins';
  const gave = gold ? formatCoins(r.qty) : `${r.qty} ${r.item.name}`;
  const total = gold ? formatCoins(r.hubTotal) : `${r.hubTotal} ${r.item.name}`;
  await interaction.reply({
    content: `🏛️ You contributed **${gave}** to the hub. The fund now has ${total}.`,
  });
  await fundProjects(ctx); // this may have been the last thing an approved project needed
}

// Suggest only what the player actually has.
export async function autocomplete(interaction, { db }) {
  const typed = interaction.options.getFocused().toLowerCase();
  const player = getPlayer(db, interaction.user.id);
  if (!player) return interaction.respond([]);
  const rows = db.prepare(`SELECT i.name, pi.qty FROM player_inventory pi JOIN items i ON i.id = pi.item_id
    WHERE pi.player_id = ? AND pi.qty > 0 ORDER BY i.name = 'Coins' DESC, i.name`).all(player.id);
  await interaction.respond(rows
    .filter((r) => r.name.toLowerCase().includes(typed) || (r.name === 'Coins' && 'gold'.includes(typed)))
    .slice(0, 25)
    .map((r) => (r.name === 'Coins'
      ? { name: `Gold (you have ${formatCoins(r.qty)})`, value: 'gold' }
      : { name: `${r.name} (you have ${r.qty})`, value: r.name })));
}
