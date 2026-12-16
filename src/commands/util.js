import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { GameError } from '../game/errors.js';

export const PRIVATE = MessageFlags.Ephemeral;

// Two levels of power. Admins (the original DMs, or server admins) can do everything.
// DMs (e.g. players who started running sessions) get the day-to-day tools only.
const hasRole = (member, name) => member?.roles?.cache?.some((r) => r.name === name) ?? false;

export function isAdmin(interaction, config) {
  const member = interaction.member;
  if (!member) return false;
  return Boolean(member.permissions?.has?.(PermissionFlagsBits.Administrator)) || hasRole(member, config.adminRoleName);
}

export function isDm(interaction, config) {
  return isAdmin(interaction, config) || hasRole(interaction.member, config.dmRoleName);
}

export function requireDm(interaction, config) {
  if (!isDm(interaction, config)) {
    throw new GameError(`Only DMs (the "${config.dmRoleName}" role) can use this command.`);
  }
}

export function requireAdmin(interaction, config) {
  if (!isAdmin(interaction, config)) {
    throw new GameError(`Only admins (the "${config.adminRoleName}" role) can do that.`);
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
