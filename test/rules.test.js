// The database itself enforces these rules, even if the bot code has a bug.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';

function setup(t) {
  const db = freshDb(t);
  db.prepare("INSERT INTO players (id, discord_id, name) VALUES (1, '111', 'Ana')").run();
  const itemId = (name) => db.prepare('SELECT id FROM items WHERE name = ?').get(name).id;
  return { db, itemId };
}

test('one action per player per day', (t) => {
  const { db, itemId } = setup(t);
  const gather = db.prepare(
    "INSERT INTO actions (player_id, game_date, kind, item_id, qty) VALUES (1, ?, 'gather', ?, 1)");
  gather.run('2026-12-15', itemId('Iron Ore'));
  assert.throws(() => gather.run('2026-12-15', itemId('Iron Ore')), /UNIQUE/);
  gather.run('2026-12-16', itemId('Iron Ore'));
});

test('inventory can never go below zero', (t) => {
  const { db, itemId } = setup(t);
  db.prepare('INSERT INTO player_inventory VALUES (1, ?, 350)').run(itemId('Coins'));
  assert.throws(
    () => db.prepare('UPDATE player_inventory SET qty = qty - 500 WHERE item_id = ?').run(itemId('Coins')),
    /CHECK/);
});

test('only one unfinished craft at a time', (t) => {
  const { db } = setup(t);
  const recipe = db.prepare("SELECT id FROM recipes WHERE name = 'Smelt Iron Ore'").get().id;
  const craft = db.prepare(`INSERT INTO actions (player_id, game_date, kind, recipe_id, finishes_on, done)
    VALUES (1, ?, 'craft', ?, ?, 0)`);
  craft.run('2026-12-15', recipe, '2026-12-16');
  assert.throws(() => craft.run('2026-12-16', recipe, '2026-12-17'), /UNIQUE/);
});
