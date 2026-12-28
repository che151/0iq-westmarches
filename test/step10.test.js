// Game-wide controls: extra actions, the pause, and how they mix with crafts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { context, freshDb, press } from './helpers.js';
import { registerPlayer } from '../src/game/players.js';
import { dmGive } from '../src/game/inventory.js';
import { getStatus, resetAction } from '../src/game/actions.js';
import { pauseCraft, resumeCraft, startCraft } from '../src/game/crafting.js';
import { actionsAllowed, addEvent, currentEvents, endEvent } from '../src/game/events.js';
import { gather } from '../src/game/gather.js';
import { dueReminders } from '../src/game/reminders.js';
import * as admin from '../src/commands/admin.js';
import * as status from '../src/commands/status.js';

const at = (n, hour = 12) => ({ now: new Date(Date.UTC(2027, 0, n, hour)), timezone: 'Europe/Madrid', resetHour: 7 });
const day = (n) => `2027-01-${String(n).padStart(2, '0')}`;
function setup(t) {
  const db = freshDb(t);
  registerPlayer(db, { discordId: '1', name: 'Ana' });
  dmGive(db, '1', 'Iron Ore', '20');
  return db;
}

test('extra actions add up, for the days they last', (t) => {
  const db = setup(t);
  addEvent(db, 'boss', 'extra', { amount: 1, days: 2 }, day(5));
  addEvent(db, 'boss', 'extra', { days: 1 }, day(5));
  assert.deepEqual([4, 5, 6, 7].map((n) => actionsAllowed(db, day(n)).allowed), [1, 3, 2, 1]);
  for (let i = 0; i < 3; i++) gather(db, '1', 'forage', at(5));
  assert.throws(() => gather(db, '1', 'forage', at(5)), /used your 3 actions today/);
  gather(db, '1', 'forage', at(7));
  assert.throws(() => gather(db, '1', 'forage', at(7)), /already used today's action/);
  assert.throws(() => addEvent(db, 'boss', 'extra', { amount: 9 }, day(5)), /from 1 to 5/);
});

test('with an extra action you can gather while a craft runs, but not start a second craft', (t) => {
  const db = setup(t);
  startCraft(db, '1', 'Smelt Iron Ore', at(4));
  assert.throws(() => gather(db, '1', 'forage', at(4)), /busy crafting/);
  addEvent(db, 'boss', 'extra', {}, day(4));
  assert.throws(() => startCraft(db, '1', 'Smelt Iron Ore', at(4)), /already crafting \*\*Smelt Iron Ore/);
  gather(db, '1', 'forage', { ...at(4), roll: () => 1 });
  assert.equal(getStatus(db, '1', at(4)).canAct, false);
  // undo takes back the last thing first
  assert.equal(resetAction(db, '1', at(4)).action.kind, 'gather');
  assert.equal(resetAction(db, '1', at(4)).action.kind, 'craft');
  assert.equal(getStatus(db, '1', at(4)).used, 0);
});

test('a long craft still fills its own action on the days after it started', (t) => {
  const db = setup(t);
  db.prepare("UPDATE recipes SET days = 3 WHERE name = 'Smelt Iron Ore'").run();
  startCraft(db, '1', 'Smelt Iron Ore', at(4));
  assert.throws(() => gather(db, '1', 'forage', at(5)), /busy crafting/);
  addEvent(db, 'boss', 'extra', { days: 1 }, day(5));
  gather(db, '1', 'forage', at(5));
  assert.throws(() => gather(db, '1', 'forage', at(5)), /busy crafting/);
  const s = pauseCraft(db, '1', getStatus(db, '1', at(5)).craft.id, at(5)); // pausing frees one action
  assert.deepEqual([s.used, s.canAct], [1, true]);
  resumeCraft(db, '1', s.paused.id, at(5));
  assert.equal(getStatus(db, '1', at(5)).canAct, false);
});

test('the pause stops new actions, not running crafts, and nobody is reminded', (t) => {
  const db = setup(t);
  startCraft(db, '1', 'Smelt Iron Ore', at(4));
  const p = addEvent(db, 'boss', 'pause', { days: 3, reason: 'Holidays' }, day(4));
  assert.throws(() => addEvent(db, 'boss', 'pause', {}, day(4)), /already paused/);
  addEvent(db, 'boss', 'extra', {}, day(5));
  assert.throws(() => gather(db, '1', 'forage', at(5)), /paused until 7 Jan: Holidays/);
  assert.equal(getStatus(db, '1', at(5)).craft, null); // delivered on time
  db.prepare('UPDATE players SET remind = 1').run();
  assert.equal(dueReminders(db, { ...at(6, 21), reminderHour: 20 }).length, 0);
  endEvent(db, p.id);
  gather(db, '1', 'forage', at(6));
  assert.throws(() => endEvent(db, p.id), /already ended/);
});

test('the screen is for admins, and the players hear about it', async (t) => {
  const db = setup(t);
  const ctx = context(db);
  await assert.rejects(press(admin, ctx, 'admin:x:home', { role: 'DM' }), /Only admins/);
  const boss = { user: 'boss', role: 'Admin' };
  await press(admin, ctx, 'admin:x:home', boss);
  for (const f of ['now', 'daily', 'pause']) assert.equal((await press(admin, ctx, `admin:x:${f}`, boss)).kind, 'modal');
  let v = await press(admin, ctx, 'admin:x:nowform', { ...boss, fields: { reason: 'Festival' } });
  assert.match(v.text, /1 extra action a day, today only · \*Festival\*/);
  assert.match(ctx.posts[0].content, /An extra action today for everyone\*\*! Festival/);
  gather(db, '1', 'forage', ctx.clock);
  v = await press(status, ctx, 'status:open', { user: '1' });
  assert.match(v.text, /1 more action today[\s\S]*2 actions a day right now · \*Festival\*/);
  assert.ok(v.ids.includes('gather:do:forage'));
  v = await press(admin, ctx, 'admin:x:pauseform', { ...boss, fields: {} });
  assert.match(ctx.posts[1].content, /paused\*\*, until an admin ends it/);
  registerPlayer(db, { discordId: '2', name: 'Bo' });
  v = await press(status, ctx, 'status:open', { user: '2' });
  assert.match(v.text, /Daily actions are paused for now/);
  const today = currentEvents(db, '2000-01-01');
  v = await press(admin, ctx, 'admin:x:end', { ...boss, values: [String(today.find((e) => e.kind === 'pause').id)] });
  assert.match(ctx.posts[2].content, /are back/);
});
