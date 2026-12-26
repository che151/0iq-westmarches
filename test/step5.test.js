// Pausing, resuming and cancelling crafts, the action history and the evening reminder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { freshDb } from './helpers.js';
import { actionHistory, deliverCrafts, finishCraftNow, getStatus, resetAction } from '../src/game/actions.js';
import { cancelCraft, cancelPreview, pauseCraft, prepareCraft, resumeCraft, startCraft } from '../src/game/crafting.js';
import { gather } from '../src/game/gather.js';
import { addItem, getQty } from '../src/game/inventory.js';
import { registerPlayer } from '../src/game/players.js';
import { dueReminders, setReminder } from '../src/game/reminders.js';
import { migrate, migrations } from '../src/db/migrations.js';
import { progressBar } from '../src/ui/kit.js';

const at = (iso) => ({ now: new Date(iso), timezone: 'Europe/Madrid', resetHour: 7 });
const MON = at('2026-12-14T12:00:00Z');
const TUE = at('2026-12-15T12:00:00Z');
const WED = at('2026-12-16T12:00:00Z');
const roll = () => 9;

// Ana, with the ingredients for a 3-day recipe that uses 5 Iron Ore and 2 Copper Ore
function setup(t) {
  const db = freshDb(t);
  const ana = registerPlayer(db, { discordId: '1', name: 'Ana' });
  const id = (name) => db.prepare('SELECT id FROM items WHERE name = ?').get(name).id;
  const iron = id('Iron Ore'); const copper = id('Copper Ore'); const out = id('Iron Ingot');
  const r = db.prepare("INSERT INTO recipes (name, category, output_item_id, days) VALUES ('Test Blade', 'component', ?, 3)").run(out).lastInsertRowid;
  db.prepare('INSERT INTO recipe_inputs (recipe_id, item_id, qty) VALUES (?, ?, 5), (?, ?, 2)').run(r, iron, r, copper);
  addItem(db, ana.id, iron, 5);
  addItem(db, ana.id, copper, 2);
  const qty = (i) => getQty(db, ana.id, i);
  const craft = () => { const s = getStatus(db, '1', MON); return s.craft ?? s.paused; };
  return { db, ana, iron, copper, out, qty, craft };
}

test('pausing frees today, today does not count, and it finishes later by the paused days', (t) => {
  const { db, out, qty } = setup(t);
  startCraft(db, '1', 'Test Blade', MON);
  let s = pauseCraft(db, '1', null, TUE); // Monday counted, so 2 days are left
  assert.equal(s.canAct, true);
  assert.equal(s.craft, null);
  assert.equal(s.paused.days_left, 2);
  gather(db, '1', 'mining', { ...TUE, roll });
  assert.throws(() => resumeCraft(db, '1', null, TUE), /already used today/);
  assert.throws(() => pauseCraft(db, '1', null, TUE), /already paused/);
  // nothing is delivered while it's paused, however long that is
  assert.equal(deliverCrafts(db, at('2026-12-30T12:00:00Z')).length, 0);
  s = resumeCraft(db, '1', null, WED);
  assert.equal(s.canAct, false);
  assert.equal(s.craft.finishes_on, '2026-12-18');
  assert.throws(() => gather(db, '1', 'mining', { ...WED, roll }), /busy crafting/);
  assert.equal(deliverCrafts(db, at('2026-12-17T12:00:00Z')).length, 0);
  assert.equal(deliverCrafts(db, at('2026-12-18T12:00:00Z')).length, 1);
  assert.equal(qty(out), 1);
});

test('pause on the starting day, gather, resume the next day; resuming right away changes nothing', (t) => {
  const { db } = setup(t);
  startCraft(db, '1', 'Test Blade', MON);
  pauseCraft(db, '1', null, MON);
  assert.equal(resumeCraft(db, '1', null, MON).craft.finishes_on, '2026-12-17');
  pauseCraft(db, '1', null, MON);
  gather(db, '1', 'mining', { ...MON, roll });
  assert.equal(resumeCraft(db, '1', null, TUE).craft.finishes_on, '2026-12-18');
});

test('a paused craft blocks another craft, and an old button cannot touch a newer craft', (t) => {
  const { db, craft } = setup(t);
  startCraft(db, '1', 'Test Blade', MON);
  const old = craft().id;
  pauseCraft(db, '1', old, MON);
  assert.throws(() => prepareCraft(db, '1', 'Test Blade', MON), /paused craft/);
  cancelCraft(db, '1', old, MON);
  startCraft(db, '1', 'Test Blade', MON); // the full refund makes it possible again, same day
  assert.throws(() => pauseCraft(db, '1', old, MON), /isn't in progress/);
  assert.throws(() => cancelCraft(db, '1', old, MON), /isn't in progress/);
});

test('cancel the same game day: everything back and the action is free', (t) => {
  const { db, iron, copper, qty } = setup(t);
  startCraft(db, '1', 'Test Blade', MON);
  const r = cancelCraft(db, '1', null, at('2026-12-15T05:59:00Z')); // 06:59 in Madrid, still Monday's game day
  assert.equal(r.full, true);
  assert.deepEqual([qty(iron), qty(copper)], [5, 2]);
  assert.equal(getStatus(db, '1', MON).canAct, true);
  gather(db, '1', 'mining', { ...MON, roll });
});

test('cancel: started at 5 am, the full refund lasts 6 hours, past the reset', (t) => {
  const { db, iron, copper, qty } = setup(t);
  startCraft(db, '1', 'Test Blade', at('2026-12-15T04:00:00Z')); // 05:00 in Madrid
  const p = cancelPreview(db, '1', null, at('2026-12-15T09:59:00Z'));
  assert.equal(p.full, true);
  assert.equal(p.fullUntil.toISOString(), '2026-12-15T10:00:00.000Z');
  // the confirm screen promised everything, but the time ran out before they pressed it
  assert.throws(() => cancelCraft(db, '1', null, { ...at('2026-12-15T10:00:00Z'), expectFull: true }), /just run out/);
  const r = cancelCraft(db, '1', null, at('2026-12-15T10:00:00Z'));
  assert.equal(r.full, false);
  assert.deepEqual([qty(iron), qty(copper)], [3, 2]); // 60% of 5 is 3; 60% of 2 is 1.2, rounded up
});

test('DM tools work on a paused craft', (t) => {
  const { db, out, qty } = setup(t);
  startCraft(db, '1', 'Test Blade', MON);
  pauseCraft(db, '1', null, MON);
  const found = gather(db, '1', 'mining', { ...MON, roll }).item.id;
  resetAction(db, '1', MON); // undoes today's gather, not the paused craft
  assert.equal(qty(found), 0);
  assert.ok(getStatus(db, '1', MON).paused);
  gather(db, '1', 'mining', { ...MON, roll });
  assert.equal(finishCraftNow(db, '1', MON).delivered.length, 1);
  assert.equal(qty(out), 1);
  assert.equal(getStatus(db, '1', MON).paused, null);
});

test('history lists gathers and crafts, newest first', (t) => {
  const { db, ana } = setup(t);
  gather(db, '1', 'mining', { ...MON, roll });
  startCraft(db, '1', 'Test Blade', TUE);
  cancelCraft(db, '1', null, WED);
  gather(db, '1', 'forage', { ...WED, roll });
  const h = actionHistory(db, ana.id, { size: 2 });
  assert.equal(h.total, 3);
  assert.equal(h.pages, 2);
  assert.equal(h.rows[0].source, 'forage');
  assert.equal(h.rows[1].cancelled_on, '2026-12-16');
  assert.equal(actionHistory(db, ana.id, { size: 2, page: 1 }).rows[0].source, 'mining');
});

test('evening reminder: only who asked, only if they have not acted, once a day', (t) => {
  const { db } = setup(t);
  registerPlayer(db, { discordId: '2', name: 'Bo' });
  const h = (iso) => ({ ...at(iso), reminderHour: 20 });
  setReminder(db, '1', true, h('2026-12-14T12:00:00Z'));
  assert.deepEqual(dueReminders(db, h('2026-12-14T18:59:00Z')), []);
  assert.deepEqual(dueReminders(db, h('2026-12-14T19:00:00Z')).map((r) => r.discord_id), ['1']);
  assert.deepEqual(dueReminders(db, h('2026-12-14T19:01:00Z')), []);
  gather(db, '1', 'mining', { ...TUE, roll });
  assert.deepEqual(dueReminders(db, h('2026-12-15T19:00:00Z')), []);
  // turned on after the hour: the first one comes the next evening
  setReminder(db, '2', true, h('2026-12-16T20:00:00Z'));
  assert.deepEqual(dueReminders(db, h('2026-12-16T20:01:00Z')).map((r) => r.discord_id), ['1']);
  assert.deepEqual(dueReminders(db, h('2026-12-17T19:00:00Z')).map((r) => r.discord_id), ['1', '2']);
  setReminder(db, '1', false, h('2026-12-18T12:00:00Z'));
  assert.deepEqual(dueReminders(db, h('2026-12-18T19:00:00Z')).map((r) => r.discord_id), ['2']);
});

test('updating a database keeps gathers and a running craft', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(fs.readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  for (const m of migrations.filter((x) => x.version <= 10)) db.exec(m.sql);
  db.exec(`PRAGMA user_version = 10;
    INSERT INTO players (id, discord_id, name) VALUES (1, '1', 'Ana');
    INSERT INTO items (id, name) VALUES (1, 'Ore'), (2, 'Ingot');
    INSERT INTO recipes (id, name, output_item_id, days) VALUES (1, 'Smelt', 2, 3);
    INSERT INTO recipe_inputs (recipe_id, item_id, qty) VALUES (1, 1, 5);
    INSERT INTO actions (player_id, game_date, kind, item_id, qty) VALUES (1, '2026-12-13', 'gather', 1, 1);
    INSERT INTO actions (player_id, game_date, kind, recipe_id, finishes_on, done) VALUES (1, '2026-12-14', 'craft', 1, '2026-12-17', 0);`);
  migrate(db);
  const s = getStatus(db, '1', TUE);
  assert.equal(s.craft.days_left, 2);
  assert.equal(s.craft.total_days, 3);
  assert.equal(actionHistory(db, 1).total, 2);
  assert.equal(cancelPreview(db, '1', null, TUE).full, false);
  db.close();
});

test('progress bar', () => {
  assert.equal(progressBar(1, 4, 8), '▰▰▱▱▱▱▱▱');
  assert.equal(progressBar(5, 4, 4), '▰▰▰▰');
  assert.equal(progressBar(0, 0, 4), '▱▱▱▱');
});
