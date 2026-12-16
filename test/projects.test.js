import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';
import { addCharacter, registerPlayer } from '../src/game/players.js';
import { dmGive } from '../src/game/inventory.js';
import { contribute, getHub } from '../src/game/hub.js';
import {
  addProject, checkProposal, countVote, dmApprove, dmCancel, findProject, finishBuilds, getCosts,
  listProjects, loadProjects, removeProject, setCost, startFundedProjects, startVote, votesNeeded,
} from '../src/game/projects.js';

const clock = { timezone: 'Europe/Madrid', resetHour: 7 };
const at = (iso) => new Date(iso);

// Three registered players; Ana and Bo have characters, Cy doesn't (can't vote).
function setup(t) {
  const db = freshDb(t);
  for (const [id, name] of [['1', 'Ana'], ['2', 'Bo'], ['3', 'Cy']]) registerPlayer(db, { discordId: id, name });
  addCharacter(db, '1', { name: 'Elra' });
  addCharacter(db, '2', { name: 'Tamm' });
  return db;
}

function propose(db, discordId, name, now = at('2026-12-16T12:00:00Z')) {
  const { player, project } = checkProposal(db, discordId, name);
  startVote(db, project.id, { playerId: player.id, channelId: 'c', messageId: 'm' + project.id,
    endsAt: new Date(now.getTime() + 48 * 3600e3) });
  return project;
}

test('the test projects load with their costs', (t) => {
  const db = freshDb(t);
  const forge = findProject(db, 'forge level 1');
  assert.equal(forge.building, 'Forge');
  assert.deepEqual(getCosts(db, forge.id).map((c) => [c.name, c.qty]),
    [['Coins', 5000], ['Granite', 10], ['Iron Ingot', 5], ['Wooden Plank', 5]]);
  // loading again adds nothing and keeps changes
  setCost(db, 'Forge level 1', 'Granite', '3');
  assert.deepEqual(loadProjects(db, [{ name: 'Forge level 1', costs: '1 gp' }]), []);
  assert.equal(getCosts(db, forge.id).find((c) => c.name === 'Granite').qty, 3);
});

test('votes needed is half of the eligible players, rounded up', () => {
  assert.equal(votesNeeded(1), 1);
  assert.equal(votesNeeded(2), 1);
  assert.equal(votesNeeded(5), 3);
  assert.equal(votesNeeded(6, 2 / 3), 4);
  assert.equal(votesNeeded(0), 1);
});

test('who can propose what', (t) => {
  const db = setup(t);
  assert.throws(() => checkProposal(db, '9', 'Lighthouse'), /not registered/);
  assert.throws(() => checkProposal(db, '3', 'Lighthouse'), /at least one character/);
  assert.throws(() => checkProposal(db, '1', 'Forge level 2'), /Forge level 1\*\* has to be built first/);
  assert.throws(() => checkProposal(db, '1', 'Lighthous'), /Did you mean: Lighthouse/);
  propose(db, '1', 'Lighthouse');
  assert.throws(() => checkProposal(db, '2', 'Lighthouse'), /it's voting/);
});

test('a poll passes with enough eligible yes votes and fails when it closes without them', (t) => {
  const db = setup(t);
  const h = propose(db, '2', 'Herb Garden');
  assert.equal(countVote(db, h.id, { yesVoterIds: [], closed: true }).outcome, 'rejected');
  const garden = findProject(db, 'Herb Garden');
  assert.equal(garden.status, 'available');
  assert.equal(garden.poll_message_id, null);
  // the time limit also closes it, even if Discord hasn't said so yet
  propose(db, '2', 'Herb Garden', at('2026-12-16T12:00:00Z'));
  assert.equal(countVote(db, h.id, { yesVoterIds: [], now: at('2026-12-18T12:00:01Z') }).outcome, 'rejected');

  const p = propose(db, '1', 'Lighthouse');
  // Cy's vote and a stranger's don't count; 2 eligible players need 1 yes
  assert.equal(countVote(db, p.id, { yesVoterIds: ['3', '99'] }).outcome, 'open');
  const r = countVote(db, p.id, { yesVoterIds: ['2', '3'] });
  assert.deepEqual([r.outcome, r.yes, r.needed], ['approved', 1, 1]);
  assert.equal(findProject(db, 'Lighthouse').status, 'waiting_funds');
});

test('at most 2 polls open at once', (t) => {
  const db = setup(t);
  propose(db, '1', 'Lighthouse');
  propose(db, '1', 'Herb Garden');
  assert.throws(() => checkProposal(db, '2', 'Docks level 1'), /already 2 polls open/);
});

test('one project in the queue: no new proposals or approvals while it waits', (t) => {
  const db = setup(t);
  const l = propose(db, '1', 'Lighthouse');
  const h = propose(db, '1', 'Herb Garden');
  assert.equal(countVote(db, l.id, { yesVoterIds: ['1'] }).outcome, 'approved');
  // the other poll passes too, but the queue spot is taken
  assert.equal(countVote(db, h.id, { yesVoterIds: ['1'] }).outcome, 'queue_full');
  assert.equal(findProject(db, 'Herb Garden').status, 'available');
  assert.throws(() => checkProposal(db, '1', 'Herb Garden'), /queue is full: \*\*Lighthouse\*\*/);
  assert.throws(() => dmApprove(db, 'Herb Garden'), /queue is full/);
});

test('one build at a time: the queued project starts when the current one is finished', (t) => {
  const db = setup(t);
  for (const name of ['Herb Garden', 'Lighthouse']) {
    for (const c of ['Greenleaf', 'Limestone', 'Granite', 'Marble', 'Copper Ingot']) setCost(db, name, c, '0');
    setCost(db, name, 'gold', '10 gp');
  }
  dmGive(db, '1', 'gold', '30 gp');
  contribute(db, '1', 'gold', 'all');
  dmApprove(db, 'Herb Garden');
  const started = startFundedProjects(db, { now: at('2026-12-16T12:00:00Z'), ...clock });
  assert.deepEqual(started.map((p) => [p.name, p.build_finishes_on]), [['Herb Garden', '2026-12-18']]);
  assert.equal(getHub(db).coins, 2000);

  // The Lighthouse is approved and the fund covers it, but the builders are busy
  dmApprove(db, 'Lighthouse');
  assert.deepEqual(startFundedProjects(db, clock), []);
  assert.equal(findProject(db, 'Lighthouse').status, 'waiting_funds');
  assert.equal(getHub(db).coins, 2000);

  assert.deepEqual(finishBuilds(db, { now: at('2026-12-18T05:59:00Z'), ...clock }), []); // 06:59 Madrid
  assert.deepEqual(finishBuilds(db, { now: at('2026-12-18T06:00:00Z'), ...clock }).map((p) => p.name), ['Herb Garden']);
  assert.equal(findProject(db, 'Herb Garden').status, 'built');
  assert.deepEqual(startFundedProjects(db, { now: at('2026-12-18T06:00:00Z'), ...clock }).map((p) => p.name), ['Lighthouse']);
  assert.equal(getHub(db).coins, 1000);
});

test('cancelling a build refunds the hub', (t) => {
  const db = setup(t);
  for (const id of ['Coins', 'Limestone', 'Greenleaf']) dmGive(db, '1', id, id === 'Coins' ? '10 gp' : '5');
  contribute(db, '1', 'gold', 'all');
  contribute(db, '1', 'Limestone', 'all');
  contribute(db, '1', 'Greenleaf', 'all');
  dmApprove(db, 'Herb Garden');
  startFundedProjects(db, clock);
  assert.equal(findProject(db, 'Herb Garden').status, 'building');
  const r = dmCancel(db, 'Herb Garden');
  assert.equal(r.refunded.length, 3);
  assert.deepEqual(getHub(db).items.map((i) => [i.name, i.qty]), [['Greenleaf', 5], ['Limestone', 5]]);
  assert.equal(findProject(db, 'Herb Garden').status, 'available');
});

test('DM project tools', (t) => {
  const db = setup(t);
  addProject(db, { name: 'Watchtower', buildDays: 2 });
  assert.throws(() => addProject(db, { name: 'watchtower' }), /already a project/);
  assert.throws(() => addProject(db, { name: 'Forge 9', building: 'Forge' }), /both a building and a level/);
  assert.throws(() => addProject(db, { name: 'Another forge', building: 'Forge', level: 1 }), /Forge level 1 already exists/);
  setCost(db, 'Watchtower', 'gold', '20 gp');
  setCost(db, 'Watchtower', 'Granite', '4');
  assert.equal(listProjects(db, { search: 'watch' })[0].costs.length, 2);
  propose(db, '1', 'Watchtower');
  assert.throws(() => removeProject(db, 'Watchtower'), /Only available projects/);
  dmCancel(db, 'Watchtower');
  removeProject(db, 'Watchtower');
  assert.throws(() => findProject(db, 'Watchtower'), /no project/);
});
