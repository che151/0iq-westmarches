// The staff menu: every DM and admin tool behind buttons. Each button goes
// pick (a player, a project) → form (if it needs one) → confirm (if it changes something) → result.
//
// Two ways in, same screen:
//   /admin          a private copy for whoever uses it (DMs see their tools, admins see everything)
//   the staff panel a public message, pinned in a DM channel; every button checks the role when pressed
//
// Its widgets are "admin:menu" and "admin:m:<action>:<arg>" (routed here from admin.js).
// The menu only calls the same game functions as the slash commands: no rules live here.
import {
  ActionRowBuilder, MessageFlags, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, UserSelectMenuBuilder,
} from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, line, row, text, view } from '../ui/kit.js';
import { GameError } from '../game/errors.js';
import { getProject, STATUS_LABEL } from '../game/projects.js';
import { createDraft } from '../game/quests.js';
import { logAction } from '../game/staff.js';
import { requirePlayer } from '../game/players.js';
import { isAdmin, requireAdmin, requireDm } from './util.js';
import { contributionsView, hubAdminView, playerCard } from './staff-ui.js';
import { logView, resetLogFilters } from './log.js';
import { settingsView } from './settings.js';
import { backupToTemp } from '../db/backup.js';
import { pickerView } from './picker.js';
import { questsView, wizardView } from './quest.js';
import { decideProject, postPanel, projectCard, projectForm } from './dm.js';
import { describe } from './projects.js';
import { sqlAnswer } from './admin.js';

const m = (action, arg) => cid('admin', 'm', action, arg);
const toMenu = () => button(cid('admin', 'menu'), '◀ Menu');
const UPLOAD_LIMIT = 10 * 1024 * 1024; // what any server can receive as a file

// What each project decision can be used on.
const DECISIONS = {
  approve: { label: '✅ Approve', statuses: ['available', 'voting'], verb: 'Approve',
    help: 'Skips the vote (or ends it early). It goes into the queue and gets paid as soon as the fund has enough.' },
  cancel: { label: '🚫 Cancel', statuses: ['voting', 'waiting_funds', 'building'], verb: 'Cancel',
    help: 'Stops the vote or takes it out of the queue. A build under construction refunds the hub fund.' },
  finish: { label: '⏩ Finish build', statuses: ['building'], verb: 'Finish',
    help: 'The construction finishes right now.' },
};

export function menuView({ admin = false, panel = false } = {}) {
  const showAdmin = admin || panel;
  return view(
    card(COLORS.blue,
      text(`## 🛡️ Hearthkeeper: staff menu\n` + (panel
        ? 'For DMs and admins. Press a button: only you will see the answer. 👑 buttons are for admins.'
        : 'Pick what you want to do. Everything here only shows to you.')),
      line(),
      text('**🧑 Players**'),
      row(
        button(m('pick', 'player'), '🧑 Player card', ButtonStyle.Primary),
        button(m('pick', 'give'), '🎁 Give', ButtonStyle.Success),
        button(m('pick', 'take'), '➖ Take', ButtonStyle.Danger),
        button(cid('trade', 'dmhome'), '🤝 Trade'),
        button(m('pick', 'contribs'), '↩️ Hub contributions'),
      ),
      text('**📜 Quests, discoveries, conversations and the log**'),
      row(
        button(m('questnew'), '➕ New quest', ButtonStyle.Success),
        button(m('quests'), '📜 Quests', ButtonStyle.Primary),
        button(cid('admin', 'd', 'home'), '✨ Discoveries'),
        button(cid('chat', 'staff'), '💬 Conversations'),
        button(m('log'), '📒 Staff log'),
      ),
      text('**🏛️ Hub projects**'),
      row(
        button(m('projnew'), '➕ New project', ButtonStyle.Success),
        button(m('projedit'), '✏️ Edit'),
        Object.entries(DECISIONS).map(([k, d]) => button(m('proj', k), d.label)),
      ),
      text('**📦 Catalog and world**'),
      row(
        button(cid('admin', 'it', 'home'), '📦 Items'),
        button(cid('admin', 's', 'home'), '🏪 Shops'),
        button(cid('admin', 'g', 'home'), '🌿 Gathering'),
        button(cid('admin', 'w', 'home'), '🗺️ World'),
      ),
      showAdmin && text('**👑 Admin**'),
      showAdmin && row(
        button(m('hub'), '🏦 Hub fund'),
        button(cid('admin', 'x', 'home'), '🌍 Game-wide'),
        button(m('settings'), '⚙️ Settings'),
        button(m('sql'), '🛠️ SQL', ButtonStyle.Danger),
      ),
      showAdmin && row(
        button(m('backup'), '💾 Send me a backup'),
        button(m('panel'), '📌 Post player panel here'),
        button(m('staffpanel'), '📌 Post staff panel here'),
      )),
  );
}

const PICK_TITLE = {
  player: '🧑 Whose card?', give: '🎁 Give to whom?', take: '➖ Take from whom?', contribs: "↩️ Whose contributions?",
};

function pickPlayerView(what) {
  return view(
    card(COLORS.blue, text(`## ${PICK_TITLE[what]}`)),
    row(new UserSelectMenuBuilder().setCustomId(m('user', what)).setPlaceholder('Pick a player…')),
    row(what === 'contribs' && button(m('contribsall'), 'Everyone'), toMenu()),
  );
}

function projectsFor(db, statuses, limit = 25) {
  return db.prepare(`SELECT * FROM hub_projects WHERE status IN (${statuses.map(() => '?').join(',')})
    ORDER BY CASE status WHEN 'voting' THEN 0 WHEN 'waiting_funds' THEN 1 WHEN 'building' THEN 2 ELSE 3 END,
      building IS NULL, building, level, name LIMIT ?`).all(...statuses, limit);
}

function pickProjectView(db, title, action, statuses, note = null) {
  const list = projectsFor(db, statuses);
  return view(
    card(COLORS.gold, text(`## ${title}` + (note ? `\n-# ${note}` : '') +
      (list.length ? '' : '\n\nNo projects can be picked for this right now.'))),
    list.length && row(new StringSelectMenuBuilder().setCustomId(action).setPlaceholder('Pick a project…')
      .addOptions(list.map((p) => ({ label: p.name.slice(0, 100), value: String(p.id),
        description: STATUS_LABEL[p.status].slice(0, 100) })))),
    row(toMenu()),
  );
}

function confirmView(p, sub, clock) {
  const d = DECISIONS[sub];
  return view(
    card(COLORS.red, text(`## ${d.verb} ${p.name}?\n${d.help}`), line(),
      text(describe({ ...p, costs: [], blockedBy: null }, clock))),
    row(button(m('projyes', `${sub}:${p.id}`), d.verb, ButtonStyle.Danger), button(m('proj', sub), '◀ Back')),
  );
}

const sqlModal = () => new ModalBuilder().setCustomId(m('sqlform')).setTitle('Run SQL').addComponents(
  new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('sql').setLabel('One SQL statement')
    .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000)
    .setPlaceholder('SELECT * FROM players')));

const ADMIN_ACTIONS = new Set(['hub', 'settings', 'backup', 'sql', 'sqlform', 'panel', 'staffpanel']);

export async function menuWidget(interaction, ctx) {
  const { db, config, clock } = ctx;
  const [, kind, action, ...rest] = interaction.customId.split(':');
  const arg = rest.join(':');
  requireDm(interaction, config);
  if (ADMIN_ACTIONS.has(action)) requireAdmin(interaction, config);
  const admin = isAdmin(interaction, config);
  const me = interaction.user.id;
  // On the public staff panel every answer is a new private message; inside one, it changes in place.
  const fromPanel = !interaction.message?.flags?.has?.(64);
  const show = (v) => (fromPanel ? interaction.reply(v) : interaction.update(v));

  if (kind === 'menu') return show(menuView({ admin }));

  switch (action) {
    // players
    case 'pick': return show(pickPlayerView(arg));
    case 'user': {
      const target = interaction.values[0];
      if (arg === 'player') return show(playerCard(db, target, { admin, clock }));
      if (arg === 'give' || arg === 'take') {
        requirePlayer(db, target, 'That player');
        return show(pickerView(db, me, arg, target));
      }
      if (arg === 'contribs') return show(contributionsView(db, target));
      return undefined;
    }
    case 'contribsall': return show(contributionsView(db));

    // quests
    case 'questnew': return show(wizardView(db, createDraft(db, me)));
    case 'quests': case 'questmine': return show(questsView(db, me));

    // project decisions (any DM)
    case 'proj': {
      const d = DECISIONS[arg];
      return show(pickProjectView(db, `${d.label}: which project?`, m('projpick', arg), d.statuses));
    }
    case 'projpick': return show(confirmView(getProject(db, Number(interaction.values[0])), arg, clock));
    case 'projyes': {
      const [sub, id] = arg.split(':');
      const p = getProject(db, Number(id));
      if (!p) throw new GameError('That project no longer exists.');
      const r = await decideProject(interaction, ctx, sub, p.name);
      logAction(db, me, `project ${sub}`, { details: p.name });
      await show(view(card(COLORS.green, text(r.content)), row(toMenu())));
      return r.after();
    }

    // admin
    case 'projnew': return interaction.showModal(projectForm(null, db));
    case 'projedit':
      return show(pickProjectView(db, '✏️ Edit which project?', m('projeditpick'),
        ['available', 'voting', 'waiting_funds', 'building', 'built'],
        'Shows the first 25. For others, use /dm project form.'));
    case 'projeditpick': {
      // pick → the project's card (effects, costs, unlocked by) with an Edit button for the form
      return show(projectCard(db, Number(interaction.values[0])));
    }
    case 'hub': return show(hubAdminView(db));
    case 'log':
      resetLogFilters(me);
      return show(logView(db, { me, admin }));
    case 'settings': return show(settingsView(db, config));
    case 'backup': {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral }); // copying and uploading can take a moment
      const b = backupToTemp(db);
      try {
        if (b.size > UPLOAD_LIMIT) {
          return interaction.editReply(`The database is ${(b.size / 1048576).toFixed(1)} MB, too big to send here. ` +
            `Daily backups are in \`${config.backupDir}\` on the server.`);
        }
        await interaction.editReply({ content: `💾 A fresh copy of the database (${(b.size / 1024).toFixed(0)} KB). ` +
          'Open it with DB Browser for SQLite. Keep it private: it has every player in it.', files: [b.file] });
        logAction(db, me, 'backup download');
      } finally {
        b.cleanup();
      }
      return undefined;
    }
    case 'sql': return interaction.showModal(sqlModal());
    case 'sqlform': return sqlAnswer(interaction, ctx, interaction.fields.getTextInputValue('sql'));
    case 'panel': return postPanel(interaction, clock);
    case 'staffpanel': return postPanel(interaction, clock, menuView({ panel: true }));
    default:
  }
}

