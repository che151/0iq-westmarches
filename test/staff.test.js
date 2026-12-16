import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';
import { addCharacter, isBanned, registerPlayer, removeCharacter } from '../src/game/players.js';
import { dmGive, getQty } from '../src/game/inventory.js';
import { contribute, hubQty, removeFromHub } from '../src/game/hub.js';
import { eligibleVoterIds } from '../src/game/projects.js';
import { createDraft, markPosted, signUp, signups, updateQuest } from '../src/game/quests.js';
import {
  banCharacter, banPlayer, deleteCharacter, hubGive, hubItems, hubTake, logAction, playerItems, recentLog,
  recentContributions, renamePlayer, revertContribution, takeFromPlayer, unbanCharacter, unbanPlayer,
} from '../src/game/staff.js';

function setup(t) {
  const db = freshDb(t);
  registerPlayer(db, { discordId: '1', name: 'Ana' });
  registerPlayer(db, { discordId: '2', name: 'Bo' });
  const elra = addCharacter(db, '1', { name: 'Elra' });
  addCharacter(db, '2', { name: 'Tamm' });
  return { db, elra };
}

test('take: pick an amount or "all"', (t) => {
  const { db } = setup(t);
  dmGive(db, '1', 'Iron Ore', '5');
  dmGive(db, '1', 'gold', '2 gp');
  assert.deepEqual(playerItems(db, 1).map((i) => i.name), ['Coins', 'Iron Ore']);
  assert.equal(takeFromPlayer(db, '1', 'Iron Ore', '2').total, 3);
  assert.equal(takeFromPlayer(db, '1', 'Iron Ore', 'all').qty, 3);
  assert.equal(takeFromPlayer(db, '1', 'gold', '5 sp').total, 150);
  assert.throws(() => takeFromPlayer(db, '1', 'Iron Ore', 'all'), /no Iron Ore to take/);
  assert.throws(() => takeFromPlayer(db, '1', 'gold', '9 gp'), /Not enough/);
});

test('rename and ban players; banned players lose their vote', (t) => {
  const { db } = setup(t);
  assert.equal(renamePlayer(db, '1', '  Angel ').player.name, 'Angel');
  assert.deepEqual([...eligibleVoterIds(db)].sort(), ['1', '2']);
  assert.equal(banPlayer(db, '2', 'cheating').ban_reason, 'cheating');
  assert.ok(isBanned(db, '2'));
  assert.throws(() => banPlayer(db, '2'), /already banned/);
  assert.deepEqual([...eligibleVoterIds(db)], ['1']);
  unbanPlayer(db, '2');
  assert.ok(!isBanned(db, '2'));
});

test('banned PCs: no quest sign-ups, no vote, only admins remove them', (t) => {
  const { db, elra } = setup(t);
  const q = createDraft(db, '9');
  updateQuest(db, q.id, { title: 'Q' });
  markPosted(db, q.id, { channelId: 'c', messageId: 'm' });
  banCharacter(db, elra.id, 'too powerful');
  assert.throws(() => signUp(db, q.id, '1', elra.id), /banned/);
  assert.ok(!eligibleVoterIds(db).has('1'));
  assert.throws(() => removeCharacter(db, '1', 'Elra'), /Only an admin/);
  unbanCharacter(db, elra.id);
  signUp(db, q.id, '1', elra.id);
  assert.equal(deleteCharacter(db, elra.id).name, 'Elra');
  assert.equal(signups(db, q.id).length, 0);
});

test('hub fund: admins add and take', (t) => {
  const { db } = setup(t);
  assert.equal(hubGive(db, 'Granite', '10').total, 10);
  hubGive(db, 'gold', '5 gp');
  assert.equal(hubTake(db, 'Granite', '4').total, 6);
  assert.equal(hubTake(db, 'gold', 'all').qty, 500);
  assert.deepEqual(hubItems(db).map((i) => i.name), ['Granite']);
  assert.throws(() => hubTake(db, 'Granite', '7'), /not have enough/);
});

test('the staff log, newest first, per player', (t) => {
  const { db } = setup(t);
  logAction(db, '9', 'give', { target: '1', details: '5 Iron Ore' });
  logAction(db, '9', 'hub add', { details: '5 gp' });
  logAction(db, '9', 'take', { target: '1', details: '2 Iron Ore' });
  assert.deepEqual(recentLog(db).rows.map((r) => r.action), ['take', 'hub add', 'give']);
  assert.equal(recentLog(db, { target: '1' }).total, 2);
  assert.equal(recentLog(db, { size: 2 }).pages, 2);
});

test('revert a contribution only while the hub still has it', (t) => {
  const { db } = setup(t);
  dmGive(db, '1', 'Granite', '10');
  dmGive(db, '2', 'Granite', '3');
  contribute(db, '1', 'Granite', '6');
  contribute(db, '2', 'Granite', '3');
  const granite = db.prepare("SELECT id FROM items WHERE name = 'Granite'").get().id;
  assert.deepEqual(recentContributions(db).map((c) => [c.player_name, c.qty, c.revertible]), [['Bo', 3, true], ['Ana', 6, true]]);
  assert.equal(recentContributions(db, { discordId: '1' }).length, 1);
  removeFromHub(db, granite, 4); // spent on a project: 5 left
  const [bo, ana] = recentContributions(db);
  assert.deepEqual([bo.revertible, ana.revertible], [true, false]);
  assert.throws(() => revertContribution(db, ana.id), /only has 5 Granite/);
  revertContribution(db, bo.id);
  assert.equal(getQty(db, 2, granite), 3);
  assert.equal(hubQty(db, granite), 2);
  assert.throws(() => revertContribution(db, bo.id), /already reverted/);
});
