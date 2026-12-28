// /settings (admins): change the bot's settings from Discord, no restart. Also behind ⚙️ Settings in /admin.
import {
  ActionRowBuilder, ChannelSelectMenuBuilder, ChannelType, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder,
  TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, line, row, text, view } from '../ui/kit.js';
import { changedKeys, getSettingDef, isChannel, setSetting, SETTINGS, showSetting } from '../game/settings.js';
import { logAction } from '../game/staff.js';
import { requireAdmin } from './util.js';

export const data = new SlashCommandBuilder()
  .setName('settings')
  .setDescription('Admins: change the bot settings (channels, reset hour, votes, roles…)');

export function settingsView(db, config, notice = null) {
  const changed = changedKeys(db);
  const groups = [...new Set(SETTINGS.map((s) => s.group))];
  const body = groups.map((g) => `**${g}**\n` + SETTINGS.filter((s) => s.group === g).map((s) =>
    `${s.label}: **${showSetting(s, config[s.key])}**${changed.has(s.key) ? ' ✏️' : ''}`).join('\n')).join('\n\n');
  return view(
    card(COLORS.blue,
      text('## ⚙️ Settings' + (notice ? `\n${notice}` : '')),
      line(),
      text(body),
      text('-# ✏️ = changed here; the rest come from the .env file. Changes apply right away, no restart.')),
    row(new StringSelectMenuBuilder().setCustomId(cid('settings', 'pick')).setPlaceholder('Change a setting…')
      .addOptions(SETTINGS.map((s) => ({ label: s.label.slice(0, 100), value: s.key, description: s.group })))),
    row(button(cid('admin', 'menu'), '◀ Menu')),
  );
}

function channelView(db, config, def) {
  const select = new ChannelSelectMenuBuilder().setCustomId(cid('settings', 'chan', def.key))
    .setPlaceholder(def.type === 'category' ? 'Pick a category…' : 'Pick a channel…')
    .setChannelTypes(def.type === 'category' ? [ChannelType.GuildCategory] : def.type === 'voice' ? [ChannelType.GuildVoice, ChannelType.GuildStageVoice]
      : [ChannelType.GuildText, ChannelType.GuildAnnouncement]);
  return view(
    card(COLORS.blue, text(`## ⚙️ ${def.label}\nNow: **${showSetting(def, config[def.key])}**`)),
    row(select),
    row(
      button(cid('settings', 'clear', def.key), def.type === 'category' ? 'Let the bot make it' : 'No channel'),
      button(cid('settings', 'env', def.key), 'Use the .env value'),
      button(cid('settings', 'open'), '◀ Back'),
    ),
  );
}

function textModal(config, def) {
  const now = config[def.key];
  const t = new TextInputBuilder().setCustomId('v').setLabel(def.label.slice(0, 45)).setStyle(TextInputStyle.Short)
    .setRequired(false).setMaxLength(100).setPlaceholder(`${def.hint ? `${def.hint} · ` : ''}empty = use the .env value`.slice(0, 100));
  if (now != null) t.setValue(def.type === 'fraction' ? `${Math.round(now * 100)}%` : String(now));
  return new ModalBuilder().setCustomId(cid('settings', 'form', def.key)).setTitle('Change a setting')
    .addComponents(new ActionRowBuilder().addComponents(t));
}

export async function execute(interaction, { db, config }) {
  requireAdmin(interaction, config);
  await interaction.reply(settingsView(db, config));
}

export async function handleWidget(interaction, { db, config, clock }) {
  requireAdmin(interaction, config);
  const [, action, key] = interaction.customId.split(':');
  const fromPanel = !interaction.message?.flags?.has?.(64);
  const show = (v) => (fromPanel ? interaction.reply(v) : interaction.update(v));
  const save = (raw) => {
    const r = setSetting(db, config, clock, key, raw);
    logAction(db, interaction.user.id, 'setting', {
      details: `${r.def.label}: ${showSetting(r.def, r.old)} → ${showSetting(r.def, r.value)}${r.fromEnv ? ' (.env value)' : ''}`,
    });
    return show(settingsView(db, config, `✅ **${r.def.label}** is now ${showSetting(r.def, r.value)}.`));
  };
  switch (action) {
    case 'open': return show(settingsView(db, config));
    case 'pick': {
      const def = getSettingDef(interaction.values[0]);
      if (isChannel(def)) return show(channelView(db, config, def));
      return interaction.showModal(textModal(config, def));
    }
    case 'chan': return save(interaction.values[0]);
    case 'clear': return save('');
    case 'env': return save(null);
    case 'form': {
      const v = interaction.fields.getTextInputValue('v').trim();
      return save(v === '' ? null : v);
    }
    default:
  }
}
