// Active voters, players who leave, over-full quests and the give/take message.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';
import { addCharacter, markLeft, registerPlayer, touchPlayer } from '../src/game/players.js';
import { countVote, eligibleVoterIds, findProject, startVote, votesNeededNow } from '../src/game/projects.js';
import {
  checkCap, clearSession, createDraft, deny, dueCapReminders, markPosted, signUp, updateQuest, withdraw,
} from '../src/game/quests.js';
import { changeNotice } from '../src/game/staff.js';

const DAY = 86400000;
const NOW = new Date('2026-12-21T10:00:00Z');

function setup(t, n = 4) {
  const db = freshDb(t);
  const pcs = [];
  for (let i = 1; i <= n; i++) {
    registerPlayer(db, { discordId: String(i), name: `P${i}` });
    pcs.push(addCharacter(db, String(i), { name: `PC${i}` }));
  }
  return { db, pcs };
}

test('vote threshold counts only players active in the last N days', (t) => {
  const { db } = setup(t);
  touchPlayer(db, '1', NOW);
  touchPlayer(db, '2', new Date(NOW - 10 * DAY));
  touchPlayer(db, '3', new Date(NOW - 31 * DAY));
  touchPlayer(db, '4', new Date(NOW - 90 * DAY));
  assert.deepEqual([...eligibleVoterIds(db, { activeDays: 30, now: NOW })].sort(), ['1', '2']);
  assert.equal(eligibleVoterIds(db, { now: NOW }).size, 4); // without a limit, everyone with a PC
  assert.equal(votesNeededNow(db, { fraction: 0.5, activeDays: 30, now: NOW }), 1);

  // an inactive player's yes vote still counts; they just don't raise the bar
  const p = db.prepare("SELECT * FROM hub_projects WHERE status = 'available' LIMIT 1").get();
  startVote(db, p.id, { playerId: 1, channelId: 'c', messageId: 'm', endsAt: new Date(NOW.getTime() + DAY) });
  const r = countVote(db, p.id, { yesVoterIds: ['4'], now: NOW, fraction: 0.5, activeDays: 30 });
  assert.equal(r.outcome, 'approved');
  assert.equal(findProject(db, p.name).status, 'waiting_funds');
});

test('players who leave stop counting; using the bot brings them back', (t) => {
  const { db } = setup(t, 2);
  assert.ok(markLeft(db, '2', NOW));
  assert.ok(!markLeft(db, '2', NOW)); // only once
  assert.deepEqual([...eligibleVoterIds(db)], ['1']);
  touchPlayer(db, '2', NOW);
  assert.deepEqual([...eligibleVoterIds(db)].sort(), ['1', '2']);
});

function postedQuest(db, { max = 2, sessionAt = null } = {}) {
  const q = createDraft(db, '99');
  updateQuest(db, q.id, { title: 'The Drowned Lighthouse', max_players: max, session_at: sessionAt });
  markPosted(db, q.id, { channelId: 'c', messageId: 'm' });
  return q.id;
}

test('over-full quest: the DM is told once, and again only after it drops back and goes over again', (t) => {
  const { db, pcs } = setup(t);
  const id = postedQuest(db, { max: 2, sessionAt: new Date(NOW.getTime() + 30 * DAY).toISOString() });
  signUp(db, id, '1', pcs[0].id);
  signUp(db, id, '2', pcs[1].id);
  assert.equal(checkCap(db, id, NOW), null); // 2/2: full, not over
  signUp(db, id, '3', pcs[2].id);
  assert.equal(checkCap(db, id, NOW).count, 3);
  signUp(db, id, '4', pcs[3].id);
  assert.equal(checkCap(db, id, NOW), null); // 4/2: already told
  deny(db, id, 4);
  assert.equal(checkCap(db, id, NOW), null); // 3/2: still over, already told
  withdraw(db, id, '3');
  assert.equal(checkCap(db, id, NOW), null); // 2/2: back under, resets
  signUp(db, id, '3', pcs[2].id);
  assert.equal(checkCap(db, id, NOW).count, 3); // over again: told again
});

test('a week before the session, the DM is reminded if the quest is still over', (t) => {
  const { db, pcs } = setup(t);
  const id = postedQuest(db, { max: 1, sessionAt: new Date(NOW.getTime() + 20 * DAY).toISOString() });
  signUp(db, id, '1', pcs[0].id);
  signUp(db, id, '2', pcs[1].id);
  assert.ok(checkCap(db, id, NOW));
  assert.equal(dueCapReminders(db, NOW).length, 0); // 20 days away
  const weekBefore = new Date(NOW.getTime() + 13.5 * DAY);
  assert.equal(dueCapReminders(db, weekBefore)[0].count, 2);
  assert.equal(dueCapReminders(db, weekBefore).length, 0); // only once
  // a new date gets a new reminder
  updateQuest(db, id, { session_at: new Date(NOW.getTime() + 25 * DAY).toISOString() });
  assert.equal(dueCapReminders(db, new Date(NOW.getTime() + 19 * DAY)).length, 1);
  // not over any more: no reminder
  clearSession(db, id);
  updateQuest(db, id, { session_at: new Date(NOW.getTime() + 40 * DAY).toISOString() });
  withdraw(db, id, '2');
  assert.equal(dueCapReminders(db, new Date(NOW.getTime() + 35 * DAY)).length, 0);
});

test('going over inside the last week sends one message, not a second reminder', (t) => {
  const { db, pcs } = setup(t);
  const id = postedQuest(db, { max: 1, sessionAt: new Date(NOW.getTime() + 3 * DAY).toISOString() });
  signUp(db, id, '1', pcs[0].id);
  signUp(db, id, '2', pcs[1].id);
  assert.ok(checkCap(db, id, NOW));
  assert.equal(dueCapReminders(db, NOW).length, 0);
});

test('quests without a max are never over', (t) => {
  const { db, pcs } = setup(t);
  const id = postedQuest(db, { max: null });
  for (let i = 0; i < 4; i++) signUp(db, id, String(i + 1), pcs[i].id);
  assert.equal(checkCap(db, id, NOW), null);
});

test('the message a player gets when a DM gives or takes', () => {
  assert.equal(changeNotice('give', '7', '**3 Iron Ore**', ' Lighthouse loot '),
    '🎁 <@7> gave you **3 Iron Ore**.\nReason: Lighthouse loot');
  assert.equal(changeNotice('take', '7', '**1 gp**'), '➖ <@7> took **1 gp** from you.');
});

test('replacing all of a project\'s costs at once, only before it is paid', async (t) => {
  const { replaceCosts, getCosts, saveProjectForm } = await import('../src/game/projects.js');
  const { db } = setup(t, 1);
  const p = db.prepare("SELECT * FROM hub_projects WHERE status = 'available' LIMIT 1").get();
  const coins = db.prepare("SELECT id FROM items WHERE name = 'Coins'").get().id;
  const iron = db.prepare("SELECT id FROM items WHERE name = 'Iron Ore'").get().id;
  replaceCosts(db, p.id, [{ item_id: coins, qty: 500 }, { item_id: iron, qty: 3 }]);
  assert.deepEqual(getCosts(db, p.id).map((c) => [c.name, c.qty]), [['Coins', 500], ['Iron Ore', 3]]);
  // the form without a costs box leaves the costs alone
  saveProjectForm(db, p.id, { name: p.name, buildingLevel: `${p.building} ${p.level}`, days: '2', description: 'x' });
  assert.equal(getCosts(db, p.id).length, 2);
  replaceCosts(db, p.id, []);
  assert.equal(getCosts(db, p.id).length, 0);
  db.prepare("UPDATE hub_projects SET status = 'building' WHERE id = ?").run(p.id);
  assert.throws(() => replaceCosts(db, p.id, []), /can't change/);
});
