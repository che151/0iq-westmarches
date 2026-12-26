import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';
import { registerPlayer } from '../src/game/players.js';
import { gather } from '../src/game/gather.js';
import { getStatus, resetAction } from '../src/game/actions.js';
import { getInventory } from '../src/game/inventory.js';
import { nextReset } from '../src/game/time.js';

const TZ = 'Europe/Madrid';
const MON = new Date('2026-12-14T10:00:00Z');
const TUE = new Date('2026-12-15T10:00:00Z');

function setup(t) {
  const db = freshDb(t);
  registerPlayer(db, { discordId: '111', name: 'Ana' });
  return db;
}

test('gathering rolls on the table and adds the item', (t) => {
  const db = setup(t);
  const r = gather(db, '111', 'mining', { now: MON, timezone: TZ, roll: () => 11, amount: (min, max) => max });
  assert.equal(r.item.name, 'Iron Ore');
  assert.equal(r.roll, 11);
  assert.equal(r.area.name, 'Mine level 1');
  assert.deepEqual(getInventory(db, '111').items.map((i) => [i.name, i.qty]), [['Iron Ore', 3]]);
});

test('only one action per day, and a new day allows another', (t) => {
  const db = setup(t);
  gather(db, '111', 'forage', { now: MON, timezone: TZ, roll: () => 1, amount: () => 1 });
  assert.throws(() => gather(db, '111', 'mining', { now: MON, timezone: TZ, roll: () => 1 }), /already used today/);
  gather(db, '111', 'forage', { now: TUE, timezone: TZ, roll: () => 1, amount: () => 1 });
  assert.equal(getInventory(db, '111').items[0].qty, 2); // 2 Log
});

test('a 100 is a secret discovery: uses the action, gives no item', (t) => {
  const db = setup(t);
  const r = gather(db, '111', 'mining', { now: MON, timezone: TZ, roll: () => 100 });
  assert.equal(r.secret, true);
  assert.equal(r.item, null);
  assert.equal(getInventory(db, '111').items.length, 0);
  assert.equal(getStatus(db, '111', { now: MON, timezone: TZ }).canAct, false);
});

test('a running craft blocks gathering', (t) => {
  const db = setup(t);
  const recipe = db.prepare("SELECT id FROM recipes WHERE name = 'Smelt Iron Ore'").get().id;
  db.prepare(`INSERT INTO actions (player_id, game_date, kind, recipe_id, finishes_on, done)
    VALUES (1, '2026-12-13', 'craft', ?, '2026-12-16', 0)`).run(recipe);
  assert.throws(() => gather(db, '111', 'forage', { now: MON, timezone: TZ }), /busy crafting.*ready in/);
});

test('unregistered players and bad sources get clear errors', (t) => {
  const db = setup(t);
  assert.throws(() => gather(db, '999', 'forage', { now: MON, timezone: TZ }), /\/register/);
  assert.throws(() => gather(db, '111', 'fishing', { now: MON, timezone: TZ }), /forage or mining/);
});

test('DM reset gives the action back and takes the item back', (t) => {
  const db = setup(t);
  gather(db, '111', 'mining', { now: MON, timezone: TZ, roll: () => 9 });
  resetAction(db, '111', { now: MON, timezone: TZ });
  assert.equal(getInventory(db, '111').items.length, 0);
  assert.equal(getStatus(db, '111', { now: MON, timezone: TZ }).canAct, true);
  assert.throws(() => resetAction(db, '111', { now: MON, timezone: TZ }), /hasn't acted today/);
});

test('every roll 1-100 on both tables gives an item or a secret', (t) => {
  const db = setup(t);
  for (const source of ['forage', 'mining']) {
    for (let n = 1; n <= 100; n++) {
      const day = new Date(Date.UTC(2027, 0, 1) + (n + (source === 'mining' ? 100 : 0)) * 86400000);
      const r = gather(db, '111', source, { now: day, timezone: TZ, roll: () => n });
      assert.equal(r.secret, n === 100, `${source} ${n}`);
    }
  }
});

test('next reset is the coming midnight in the timezone', () => {
  // 10:00 UTC = 11:00 Madrid on Dec 15 -> resets at 00:00 Madrid Dec 16 = 23:00 UTC Dec 15
  assert.equal(nextReset(TUE, TZ).toISOString(), '2026-12-15T23:00:00.000Z');
});

test('the day resets at 7:00, and the refusal says how long to wait', (t) => {
  const db = setup(t);
  const opts = (iso) => ({ now: new Date(iso), timezone: TZ, resetHour: 7, roll: () => 1 });
  // 20:00 Madrid on Dec 15 (19:00 UTC)
  gather(db, '111', 'forage', opts('2026-12-15T19:00:00Z'));
  // 06:30 Madrid on Dec 16 is still the Dec 15 game day: 30 minutes left
  assert.throws(() => gather(db, '111', 'forage', opts('2026-12-16T05:30:00Z')), /act again in 30 min\./);
  // 20:00 -> 07:00 next day is 11 h
  assert.throws(() => gather(db, '111', 'forage', opts('2026-12-15T19:00:00Z')), /act again in 11 h\./);
  // 07:00 Madrid on Dec 16 is a new day
  gather(db, '111', 'forage', opts('2026-12-16T06:00:00Z'));
});
