import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';
import { registerPlayer } from '../src/game/players.js';
import { dmGive, dmTake, findItem, getInventory } from '../src/game/inventory.js';

function setup(t) {
  const db = freshDb(t);
  registerPlayer(db, { discordId: '111', name: 'Ana' });
  return db;
}

test('DMs can give items and gold', (t) => {
  const db = setup(t);
  assert.equal(dmGive(db, '111', 'iron ore', '3').total, 3);
  assert.equal(dmGive(db, '111', 'Iron Ore', '2').total, 5);
  assert.equal(dmGive(db, '111', 'gold', '3 gp 5 sp').total, 350);
  const inv = getInventory(db, '111');
  assert.equal(inv.coins, 350);
  assert.deepEqual(inv.items.map((i) => [i.name, i.qty]), [['Iron Ore', 5]]);
});

test('DMs can take items, but not more than the player has', (t) => {
  const db = setup(t);
  dmGive(db, '111', 'Ruby', '2');
  assert.throws(() => dmTake(db, '111', 'Ruby', '3'), /needs 3, has 2/);
  assert.equal(dmTake(db, '111', 'Ruby', '2').total, 0);
  assert.equal(getInventory(db, '111').items.length, 0); // empty rows are removed
});

test('unknown items suggest close matches', (t) => {
  const db = setup(t);
  assert.throws(() => findItem(db, 'Ingot of Iron'), /no item called/);
  assert.throws(() => findItem(db, 'Iron In'), /Did you mean: .*Iron Ingot/);
});

test('inventory search matches a type, plural too, or part of a name', (t) => {
  const db = setup(t);
  dmGive(db, '111', 'Ruby', '1');
  dmGive(db, '111', 'Emerald', '1');
  dmGive(db, '111', 'Iron Ore', '4');
  dmGive(db, '111', 'Greenleaf', '2');
  const names = (s) => getInventory(db, '111', s).items.map((i) => i.name);
  assert.deepEqual(names('gem'), ['Emerald', 'Ruby']);
  assert.deepEqual(names('gems'), ['Emerald', 'Ruby']);
  assert.deepEqual(names('herbs'), ['Greenleaf']);
  assert.deepEqual(names('ores'), ['Iron Ore']);
  assert.deepEqual(names('iron'), ['Iron Ore']);
  assert.equal(getInventory(db, '111', 'gem').matchedType, 'gem');
});

test('giving to an unregistered player fails cleanly', (t) => {
  const db = setup(t);
  assert.throws(() => dmGive(db, '999', 'Ruby', '1'), /isn't registered/);
});
