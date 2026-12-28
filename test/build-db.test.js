import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';

test('catalog loads every item, roll and recipe', (t) => {
  const db = freshDb(t);
  const n = (sql) => db.prepare(sql).get().n;
  assert.equal(n('SELECT count(*) n FROM areas'), 6);
  assert.equal(n('SELECT count(*) n FROM recipes'), 112);
  assert.equal(n("SELECT count(*) n FROM items WHERE name = 'Coins'"), 1);
});

test('recipe inputs are linked correctly', (t) => {
  const db = freshDb(t);
  const rows = db.prepare(`
    SELECT i.name, ri.qty FROM recipe_inputs ri
    JOIN recipes r ON r.id = ri.recipe_id JOIN items i ON i.id = ri.item_id
    WHERE r.name = 'Steel Ingot' ORDER BY i.name`).all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ name: 'Coal', qty: 1 }, { name: 'Iron Ingot', qty: 2 }]);
});

test('every item has a type players can filter by', (t) => {
  const db = freshDb(t);
  assert.equal(db.prepare('SELECT count(*) n FROM items WHERE category IS NULL').get().n, 0);
  const type = (name) => db.prepare('SELECT category FROM items WHERE name = ?').get(name).category;
  assert.equal(type('Greenleaf'), 'herb');
  assert.equal(type('Iron Ore'), 'ore');
  assert.equal(type('Ruby'), 'gem');
  assert.equal(type('Iron Ingot'), 'ingot');
});

test('a 100 is a secret discovery, not an item', (t) => {
  const db = freshDb(t);
  const rolls = db.prepare('SELECT item_id FROM area_rolls WHERE roll_to = 100').all();
  assert.deepEqual(rolls.map((r) => r.item_id), Array(6).fill(null));
});
