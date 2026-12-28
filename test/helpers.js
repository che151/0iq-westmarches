import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildDb } from '../scripts/build-db.js';
import { openDb } from '../src/db/index.js';

// A fresh, fully loaded database in a temp folder, deleted after the test.
export function freshDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-test-'));
  const file = path.join(dir, 'test.db');
  buildDb(file);
  const db = openDb(file);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}

// Presses a button, picks from a dropdown or sends a form, like Discord would, and returns what the bot
// answered: { text (everything written on the screen), ids (its buttons and dropdowns), modal, sent (DMs) }.
// Building the JSON also checks Discord's own limits.
export async function press(command, ctx, customId, { user = 'dm', values = [], fields = {}, selects = {}, role = null, publicMessage = false, guild = null, client = null, members = null, channelId = 'here' } = {}) {
  const r = { text: '', ids: [], modal: null, sent: [], kind: null };
  const answer = (kind) => async (v) => {
    r.kind = kind;
    if (typeof v === 'string') { r.text = v; return; }
    const list = (v.components ?? []).map((c) => c.toJSON());
    let count = 0;
    const walk = (c) => {
      count++;
      if (c.content) r.text += `${c.content}\n`;
      if (c.custom_id && !c.disabled) r.ids.push(c.custom_id);
      for (const x of c.components ?? []) walk(x);
      if (c.accessory) walk(c.accessory);
    };
    list.forEach(walk);
    if (v.content) r.text += v.content;
    if (count > 40) throw new Error(`${customId}: ${count} components, Discord allows 40`);
    if (r.text.length > 4000) throw new Error(`${customId}: ${r.text.length} characters, Discord allows 4000`);
  };
  const interaction = {
    customId, values, channelId, guild, members,
    user: { id: user, toString: () => `<@${user}>` },
    member: { permissions: { has: () => false }, roles: { cache: { some: (fn) => (role ? fn({ name: role }) : false) } } },
    client: client ?? { user: { id: 'bot' }, users: { fetch: async (id) => ({ send: async (m) => { r.sent.push([id, m.content ?? m]); } }) },
      channels: { fetch: async () => { throw new Error('no channels here'); } } },
    message: { flags: { has: () => !publicMessage } },
    isStringSelectMenu: () => values.length > 0,
    isFromMessage: () => true,
    fields: { getTextInputValue: (k) => fields[k] ?? '', getStringSelectValues: (k) => selects[k] ?? [] },
    reply: answer('reply'), update: answer('update'), editReply: answer('edit'), followUp: answer('followUp'),
    deferUpdate: async () => {}, deferReply: async () => {},
    showModal: async (m) => { r.kind = 'modal'; r.modal = m.toJSON(); },
  };
  await command.handleWidget(interaction, ctx);
  return r;
}

// What commands get next to the interaction. `posts` collects the public messages.
export function context(db) {
  const posts = [];
  return { db, posts, clock: { timezone: 'Europe/Madrid', resetHour: 7 },
    config: { adminRoleName: 'Admin', dmRoleName: 'DM', reminderHour: 20, questSessionHours: 4, questRoomDays: 10 },
    announce: async (_, m) => { posts.push(m); return { id: `m${posts.length}`, channelId: 'board', url: 'https://discord.com/x' }; },
    report: async (what, err) => { throw err; } };
}
