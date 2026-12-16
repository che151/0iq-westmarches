import { SlashCommandBuilder } from 'discord.js';
import { isDm } from './util.js';

export const data = new SlashCommandBuilder()
  .setName('help')
  .setDescription('What the bot does and its commands');

const PLAYER = [
  ['Getting started', [
    ['/register', 'join the game'],
    ['/character add', 'add a character (you need one to propose and vote)'],
  ]],
  ['Your daily action (resets at {reset})', [
    ['/gather', 'forage or mine: roll a d100 and keep what you find'],
    ['/craft', 'start a recipe; you are busy until it is finished'],
    ['/status', 'is your action free, and when is the next one'],
  ]],
  ['Your stuff', [
    ['/inventory', 'your items and gold (search by name or type)'],
    ['/recipes', 'what you can make with what you have'],
  ]],
  ['The hub', [
    ['/hub', "the common fund and its top contributors"],
    ['/contribute', 'give items or gold to the fund (free, no action used)'],
    ['/projects', 'buildings and upgrades, their cost and status'],
    ['/propose', 'start a vote to build a project'],
    ['/vote-cancel', 'start a vote to cancel the project waiting in the queue'],
  ]],
];

const DM = [
  ['/dm give · take', 'items or gold, e.g. session loot'],
  ['/dm reset-action · finish-craft', "undo a player's action, or finish their craft now"],
  ['/dm project add · edit · cost · remove', 'manage the list of projects'],
  ['/dm project approve · cancel · finish', 'skip a vote, stop a project (a build refunds the hub), finish a build now'],
];

export async function execute(interaction, { config }) {
  const reset = `${String(config.resetHour ?? 7).padStart(2, '0')}:00`;
  const lines = ['**West Marches bot**: one downtime action a day, your own inventory, and a shared hub you build together.'];
  for (const [title, cmds] of PLAYER) {
    lines.push('', `**${title.replace('{reset}', reset)}**`, ...cmds.map(([c, d]) => `\`${c}\` ${d}`));
  }
  if (isDm(interaction, config)) lines.push('', '**DM tools**', ...DM.map(([c, d]) => `\`${c}\` ${d}`));
  await interaction.reply(lines.join('\n'));
}
