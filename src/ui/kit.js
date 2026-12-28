// Building blocks for the nicer replies: cards (Discord "containers"), monospace tables,
// page buttons and pop-up forms. Every widget's customId is "<command>:<action>:<args...>"
// so src/index.js can send the click back to the command that made it.
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, SeparatorBuilder,
  TextDisplayBuilder,
} from 'discord.js';

export const V2 = MessageFlags.IsComponentsV2;
export const COLORS = { gold: 0xd4a017, green: 0x3ba55d, red: 0xed4245, blue: 0x5865f2, stone: 0x99aab5 };

// customIds are limited to 100 characters; free text (a search) always goes last.
export function cid(...parts) {
  return parts.map((p) => String(p ?? '')).join(':').slice(0, 100);
}
export function parseCid(customId, count) {
  const parts = customId.split(':');
  return [...parts.slice(0, count - 1), parts.slice(count - 1).join(':')];
}

export const text = (content) => new TextDisplayBuilder().setContent(content);
export const line = () => new SeparatorBuilder();

// A card: an optional color bar on the left and blocks of content.
export function card(accent, ...blocks) {
  const c = new ContainerBuilder();
  if (accent != null) c.setAccentColor(accent);
  for (const b of blocks.flat().filter(Boolean)) {
    if (b instanceof TextDisplayBuilder) c.addTextDisplayComponents(b);
    else if (b instanceof SeparatorBuilder) c.addSeparatorComponents(b);
    else if (b instanceof ActionRowBuilder) c.addActionRowComponents(b);
    else c.addSectionComponents(b);
  }
  return c;
}

// The message itself: cards plus rows of buttons/dropdowns underneath.
export function view(...components) {
  return { components: components.flat().filter(Boolean), flags: V2 };
}

// A table in a code block. `cols`: [{ key, title, align: 'right', max }].
// Kept narrow on purpose so it doesn't wrap on a phone.
export function table(rows, cols) {
  const cell = (v, c) => {
    const s = String(v ?? '');
    return c.max && s.length > c.max ? `${s.slice(0, c.max - 1)}…` : s;
  };
  const widths = cols.map((c) => Math.max(c.title.length, ...rows.map((r) => cell(r[c.key], c).length)));
  const fmt = (vals) => vals.map((v, i) => (cols[i].align === 'right' ? v.padStart(widths[i]) : v.padEnd(widths[i])))
    .join('  ').trimEnd();
  const out = [fmt(cols.map((c) => c.title)), fmt(widths.map((w) => '─'.repeat(w))),
    ...rows.map((r) => fmt(cols.map((c) => cell(r[c.key], c))))];
  return '```\n' + out.join('\n') + '\n```';
}

// "▰▰▰▱▱▱▱▱▱▱": how much of something is done.
export function progressBar(done, total, width = 10) {
  const filled = total > 0 ? Math.floor(Math.min(1, Math.max(0, done / total)) * width) : 0;
  return '▰'.repeat(filled) + '▱'.repeat(width - filled);
}

export function paginate(items, page, size) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const p = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  return { page: p, pages, items: items.slice(p * size, p * size + size) };
}

export const button = (id, label, style = ButtonStyle.Secondary, disabled = false) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);

export const row = (...items) => new ActionRowBuilder().addComponents(...items.flat().filter(Boolean));

// A shortcut to another command's screen, e.g. "🎒 Inventory" under a gathering result.
// The command answers "<name>:open" with a new private message.
export const SHORTCUTS = {
  inventory: '🎒 Inventory', recipes: '📜 Recipes', projects: '🏛️ Projects', hub: '🏦 Hub', status: '🎲 Actions',
  character: '👤 PCs', contribute: '🤝 Contribute', shop: '🏪 Shop', trade: '🔁 Trade', chat: '💬 Conversations', help: '❓ Help', register: '👋 Join',
};
export const open = (command) => button(cid(command, 'open'), SHORTCUTS[command]);

// A plain private message with shortcut buttons under it, e.g. the bot's DM when a DM gives you items.
// The buttons work in DMs too: they open the screen as a new message there.
export const note = (content, ...shortcuts) => ({ content, components: [row(shortcuts.map(open))] });

export { ButtonStyle };
