import { randomUUID } from 'node:crypto';
import { SlashCommandBuilder } from 'discord.js';
import { manualBackup } from '../db/backup.js';
import { runWrite, tryRead } from '../db/sql.js';
import { GameError } from '../game/errors.js';
import { ButtonStyle, button, card, cid, COLORS, line, row, table, text, view } from '../ui/kit.js';
import { isAdmin, requireAdmin, requireDm } from './util.js';
import { logAction } from '../game/staff.js';
import { ADMIN_WIDGETS, adminWidget } from './staff-ui.js';
import { menuView, menuWidget } from './menu.js';
import { itemsWidget } from './items.js';
import { worldWidget } from './world.js';
import { logWidget } from './log.js';
import { areasWidget } from './areas.js';
import { classesWidget } from './classes.js';
import { discoveriesWidget } from './discoveries.js';
import { eventsWidget } from './events.js';
import { shopsWidget } from './shops-admin.js';

// /admin opens the staff menu (DMs see their tools, admins see everything). The same menu can be
// posted as a pinned message in a DM channel ("Post staff panel"); its buttons check roles when pressed.
export const data = new SlashCommandBuilder()
  .setName('admin')
  .setDescription('The DM and admin menu: players, quests, projects, log, settings, backups, SQL');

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

export async function execute(interaction, { config }) {
  requireDm(interaction, config);
  await interaction.reply(menuView({ admin: isAdmin(interaction, config) }));
}

// Runs one SQL statement: a read shows the rows, a change asks for confirmation first.
export async function sqlAnswer(interaction, { config }, sql) {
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
  const [, action, token] = interaction.customId.split(':');
  if (action === 'menu' || action === 'm') return menuWidget(interaction, ctx);
  if (action === 'lg') return logWidget(interaction, ctx);
  if (action === 'it') return itemsWidget(interaction, ctx);
  if (action === 'g') return areasWidget(interaction, ctx);
  if (action === 'd') return discoveriesWidget(interaction, ctx);
  if (action === 'c') return classesWidget(interaction, ctx);
  if (action === 'x') return eventsWidget(interaction, ctx);
  if (action === 's') return shopsWidget(interaction, ctx);
  if (action === 'w') return worldWidget(interaction, ctx);
  requireAdmin(interaction, config);
  if (ADMIN_WIDGETS.has(action)) return adminWidget(interaction, ctx);
  const job = pending.get(token);
  pending.delete(token);
  if (action === 'drop') return interaction.update(view(card(COLORS.stone, text('Cancelled. Nothing changed.'))));
  if (!job || job.expires < Date.now() || job.user !== interaction.user.id) {
    throw new GameError('That confirmation has expired. Run the SQL again from the menu.');
  }
  const backup = manualBackup(db, config.backupDir);
  const r = runWrite(db, job.sql);
  logAction(db, interaction.user.id, 'sql', { details: job.sql.slice(0, 300) });
  await interaction.update(view(card(COLORS.green,
    text(`## ✅ Done: ${r.changes} row${r.changes === 1 ? '' : 's'} changed`),
    text(code(job.sql)),
    text(`-# Backup from just before: \`${backup}\``))));
}
