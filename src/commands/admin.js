import { randomUUID } from 'node:crypto';
import { SlashCommandBuilder } from 'discord.js';
import { manualBackup } from '../db/backup.js';
import { runWrite, tryRead } from '../db/sql.js';
import { GameError } from '../game/errors.js';
import { ButtonStyle, button, card, cid, COLORS, line, row, table, text, view } from '../ui/kit.js';
import { requireAdmin } from './util.js';
import { logAction } from '../game/staff.js';
import { ADMIN_WIDGETS, adminWidget, hubAdminView, logView } from './staff-ui.js';

export const data = new SlashCommandBuilder()
  .setName('admin')
  .setDescription('Admin tools')
  .addSubcommand((s) => s.setName('sql').setDescription('Run SQL on the database. Changes ask for confirmation first')
    .addStringOption((o) => o.setName('query').setDescription('One SQL statement, e.g. SELECT * FROM players')
      .setRequired(true).setMaxLength(4000)))
  .addSubcommand((s) => s.setName('hub').setDescription('The hub fund, with buttons to add or take items and gold'))
  .addSubcommand((s) => s.setName('log').setDescription('What DMs and admins did: give, take, bans, projects…'));

const MAX_CHARS = 3200; // what fits in one card with room to spare
const code = (sql) => '```sql\n' + (sql.length > 900 ? `${sql.slice(0, 900)}…` : sql) + '\n```';

// Changes waiting for their Confirm button, for 5 minutes.
const pending = new Map();

function resultView(sql, { columns, rows }) {
  if (!columns.length) return view(card(COLORS.stone, text('Done. That statement returns nothing.'), text(code(sql))));
  // as many rows as fit
  let shown = rows.length;
  const cols = columns.map((c) => ({ key: c, title: c, max: 24 }));
  const fmt = (n) => table(rows.slice(0, n).map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? 'NULL']))), cols);
  let body = fmt(shown);
  while (body.length > MAX_CHARS && shown > 1) { shown = Math.floor(shown * 0.7); body = fmt(shown); }
  return view(card(COLORS.blue,
    text(code(sql)),
    line(),
    text(rows.length ? body : '*No rows.*'),
    text(`-# ${rows.length} row${rows.length === 1 ? '' : 's'}` + (shown < rows.length ? `, showing the first ${shown}. Add a WHERE or LIMIT to see others.` : ''))));
}

export async function execute(interaction, { db, config }) {
  requireAdmin(interaction, config);
  const sub = interaction.options.getSubcommand();
  if (sub === 'hub') return interaction.reply(hubAdminView(db));
  if (sub === 'log') return interaction.reply(logView(db, {}));
  const sql = interaction.options.getString('query');
  const r = tryRead(config.dbPath, sql);
  if (!r.write) return interaction.reply(resultView(sql, r));

  const token = randomUUID().slice(0, 8);
  pending.set(token, { sql: r.statement, user: interaction.user.id, expires: Date.now() + 5 * 60 * 1000 });
  await interaction.reply(view(
    card(COLORS.red,
      text('## ⚠️ This changes the database'),
      text(code(r.statement)),
      text("-# I'll save a backup first. The change runs as one transaction: all of it or nothing. This button works for 5 minutes.")),
    row(button(cid('admin', 'run', token), 'Run it', ButtonStyle.Danger), button(cid('admin', 'drop', token), 'Cancel')),
  ));
}

export async function handleWidget(interaction, ctx) {
  const { db, config } = ctx;
  requireAdmin(interaction, config);
  const [, action, token] = interaction.customId.split(':');
  if (ADMIN_WIDGETS.has(action)) return adminWidget(interaction, ctx);
  const job = pending.get(token);
  pending.delete(token);
  if (action === 'drop') return interaction.update(view(card(COLORS.stone, text('Cancelled. Nothing changed.'))));
  if (!job || job.expires < Date.now() || job.user !== interaction.user.id) {
    throw new GameError('That confirmation has expired. Run the command again.');
  }
  const backup = manualBackup(db, config.backupDir);
  const r = runWrite(db, job.sql);
  logAction(db, interaction.user.id, 'sql', { details: job.sql.slice(0, 300) });
  await interaction.update(view(card(COLORS.green,
    text(`## ✅ Done: ${r.changes} row${r.changes === 1 ? '' : 's'} changed`),
    text(code(job.sql)),
    text(`-# Backup from just before: \`${backup}\``))));
}
