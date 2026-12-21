// Settings from Discord, the staff log filters and Undo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';
import { addCharacter, registerPlayer } from '../src/game/players.js';
import { getQty } from '../src/game/inventory.js';
import { addToHub, hubQty } from '../src/game/hub.js';
import { loadSettings, parseSetting, getSettingDef, setSetting } from '../src/game/settings.js';
import { createDraft, markPosted, signUp, updateQuest } from '../src/game/quests.js';
import {
  banPlayer, canUndo, logAction, recentLog, renamePlayer, undoEntry,
} from '../src/game/staff.js';
import { addItem } from '../src/game/inventory.js';
import { parseDay } from '../src/commands/log.js';

test('settings: typed values are checked and converted', () => {
  assert.equal(parseSetting(getSettingDef('resetHour'), ' 6 '), 6);
  assert.throws(() => parseSetting(getSettingDef('resetHour'), '24'), /0 to 23/);
  assert.equal(parseSetting(getSettingDef('voteFraction'), '60%'), 0.6);
  assert.equal(parseSetting(getSettingDef('voteFraction'), '0.25'), 0.25);
  assert.throws(() => parseSetting(getSettingDef('voteFraction'), '2'), /share/);
  assert.equal(parseSetting(getSettingDef('timezone'), 'America/New_York'), 'America/New_York');
  assert.throws(() => parseSetting(getSettingDef('timezone'), 'Mars/Olympus'), /time zone/);
  assert.equal(parseSetting(getSettingDef('staffChannelId'), ''), null);
  assert.throws(() => parseSetting(getSettingDef('staffChannelId'), 'general'), /channel id/);
  assert.throws(() => parseSetting(getSettingDef('dmRoleName'), '  '), /can't be empty/);
});

test('settings: a change applies right away, survives a restart, and can go back to .env', (t) => {
  const db = freshDb(t);
  const config = { resetHour: 7, timezone: 'Europe/Madrid', staffChannelId: null, voteFraction: 0.5 };
  const clock = { timezone: 'Europe/Madrid', resetHour: 7 };
  loadSettings(db, config, clock);
  setSetting(db, config, clock, 'resetHour', '9');
  setSetting(db, config, clock, 'staffChannelId', '123456789012345678');
  assert.equal(config.resetHour, 9);
  assert.equal(clock.resetHour, 9);
  // a "restart": fresh objects from .env, then the stored changes on top
  const config2 = { resetHour: 7, timezone: 'Europe/Madrid', staffChannelId: null, voteFraction: 0.5 };
  const clock2 = { timezone: 'Europe/Madrid', resetHour: 7 };
  loadSettings(db, config2, clock2);
  assert.equal(config2.resetHour, 9);
  assert.equal(clock2.resetHour, 9);
  assert.equal(config2.staffChannelId, '123456789012345678');
  // back to the .env value
  setSetting(db, config2, clock2, 'resetHour', null);
  assert.equal(config2.resetHour, 7);
  assert.equal(clock2.resetHour, 7);
  // clearing a channel stores "no channel", which also wins over .env
  setSetting(db, config2, clock2, 'staffChannelId', '');
  assert.equal(config2.staffChannelId, null);
});

function setup(t) {
  const db = freshDb(t);
  registerPlayer(db, { discordId: '1', name: 'Ana' });
  registerPlayer(db, { discordId: '2', name: 'Bo' });
  const pc = addCharacter(db, '1', { name: 'Elra' });
  const iron = db.prepare("SELECT id FROM items WHERE name = 'Iron Ore'").get().id;
  return { db, pc, iron };
}

test('staff log: filters by player, kind and dates; DMs see their own and their quests\' players', (t) => {
  const { db, pc } = setup(t);
  logAction(db, 'admin', 'give', { target: '1', details: 'x' });
  logAction(db, 'admin', 'take', { target: '2', details: 'y' });
  logAction(db, 'dm9', 'give', { target: '2', details: 'z' });
  db.prepare("UPDATE staff_log SET at = '2026-11-01 10:00:00' WHERE id = 1").run();
  assert.equal(recentLog(db, { target: '2' }).total, 2);
  assert.equal(recentLog(db, { action: 'give' }).total, 2);
  assert.equal(recentLog(db, { from: '2026-11-01', to: '2026-11-01' }).total, 1);
  // a DM sees only what they did, until a player signs up to their quest
  assert.deepEqual(recentLog(db, { viewer: 'dm9' }).rows.map((e) => e.id), [3]);
  const q = createDraft(db, 'dm9');
  updateQuest(db, q.id, { title: 'Q' });
  markPosted(db, q.id, { channelId: 'c', messageId: 'm' });
  signUp(db, q.id, '1', pc.id);
  assert.deepEqual(recentLog(db, { viewer: 'dm9' }).rows.map((e) => e.id), [3, 1]);
});

test('undo: a give is taken back only while the player still has it', (t) => {
  const { db, iron } = setup(t);
  addItem(db, 1, iron, 5);
  const id = logAction(db, 'dm9', 'give', { target: '1', undo: { type: 'give', player: '1', items: [[iron, 5]] } });
  const e = db.prepare('SELECT * FROM staff_log WHERE id = ?').get(id);
  assert.ok(canUndo(e, { actorId: 'dm9', admin: false }));
  assert.ok(!canUndo(e, { actorId: 'other', admin: false })); // DMs only undo their own
  assert.throws(() => undoEntry(db, id, { actorId: 'other' }), /only undo what they did/);
  db.prepare('UPDATE player_inventory SET qty = 2 WHERE player_id = 1 AND item_id = ?').run(iron);
  assert.throws(() => undoEntry(db, id, { actorId: 'dm9' }), /only has 2 Iron Ore/);
  db.prepare('UPDATE player_inventory SET qty = 5 WHERE player_id = 1 AND item_id = ?').run(iron);
  assert.match(undoEntry(db, id, { actorId: 'dm9' }).done, /took back 5 Iron Ore/);
  assert.equal(getQty(db, 1, iron), 0);
  assert.throws(() => undoEntry(db, id, { actorId: 'dm9' }), /already undone/);
  assert.equal(recentLog(db, { action: 'undo' }).total, 1);
});

test('undo: takes, hub fund changes, bans and renames', (t) => {
  const { db, iron } = setup(t);
  const take = logAction(db, 'a', 'take', { undo: { type: 'take', player: '1', items: [[iron, 3]] } });
  undoEntry(db, take, { actorId: 'a', admin: true });
  assert.equal(getQty(db, 1, iron), 3);

  addToHub(db, iron, 4);
  const add = logAction(db, 'a', 'hub add', { undo: { type: 'hubadd', items: [[iron, 4]] } });
  undoEntry(db, add, { actorId: 'a', admin: true });
  assert.equal(hubQty(db, iron), 0);
  const hubTake = logAction(db, 'a', 'hub take', { undo: { type: 'hubtake', items: [[iron, 2]] } });
  undoEntry(db, hubTake, { actorId: 'a', admin: true });
  assert.equal(hubQty(db, iron), 2);

  banPlayer(db, '2', 'oops');
  const ban = logAction(db, 'a', 'ban player', { undo: { type: 'ban player', player: '2' } });
  undoEntry(db, ban, { actorId: 'a', admin: true });
  assert.equal(db.prepare("SELECT banned_at FROM players WHERE discord_id = '2'").get().banned_at, null);

  const r = renamePlayer(db, '1', 'Angel');
  const ren = logAction(db, 'a', 'rename player', { undo: { type: 'rename player', player: '1', old: r.old } });
  undoEntry(db, ren, { actorId: 'a', admin: true });
  assert.equal(db.prepare("SELECT name FROM players WHERE discord_id = '1'").get().name, 'Ana');

  const plain = logAction(db, 'a', 'sql', { details: 'DELETE …' });
  assert.throws(() => undoEntry(db, plain, { actorId: 'a', admin: true }), /can't be undone/);
});

test('dates for the log filter', () => {
  assert.equal(parseDay('2026-12-01'), '2026-12-01');
  assert.equal(parseDay('1/12/2026'), '2026-12-01');
  assert.equal(parseDay('5/3', new Date('2026-12-21T00:00:00Z')), '2026-03-05');
  assert.equal(parseDay(''), null);
  assert.throws(() => parseDay('31/2/2026'), /isn't a real date/);
  assert.throws(() => parseDay('yesterday'), /like 2026-12-01/);
});
