import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { GameError } from '../game/errors.js';

export const PRIVATE = MessageFlags.Ephemeral;

export function isDm(interaction, config) {
  const member = interaction.member;
  if (!member) return false;
  if (member.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  return member.roles?.cache?.some((r) => r.name === config.dmRoleName) ?? false;
}

export function requireDm(interaction, config) {
  if (!isDm(interaction, config)) {
    throw new GameError(`Only DMs (the "${config.dmRoleName}" role) can use this command.`);
  }
}

// Discord messages max out at 2000 characters; cut long lists with a hint.
export function fitMessage(lines, hint = '') {
  const out = [];
  let length = 0;
  for (let i = 0; i < lines.length; i++) {
    if (length + lines[i].length + 1 > 1850) {
      out.push(`…and ${lines.length - i} more lines.${hint ? ' ' + hint : ''}`);
      break;
    }
    out.push(lines[i]);
    length += lines[i].length + 1;
  }
  return out.join('\n');
}
