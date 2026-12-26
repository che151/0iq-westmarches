import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';
import { cid, parseCid, table } from '../src/ui/kit.js';
import { addCharacter, registerPlayer } from '../src/game/players.js';
import { dmGive } from '../src/game/inventory.js';
import { getCosts, parseBuildingLevel, parseCostList, saveProjectForm, findProject, dmApprove, startFundedProjects } from '../src/game/projects.js';
import { prepareCraft, startCraft } from '../src/game/crafting.js';
import { inventoryView } from '../src/commands/inventory.js';
import { listView } from '../src/commands/recipes.js';
import { confirmView } from '../src/commands/craft.js';
import { projectsView } from '../src/commands/projects.js';
import { hubView } from '../src/commands/hub.js';
import { panelView } from '../src/commands/dm.js';
import { charactersView } from '../src/commands/character.js';
import { statusView } from '../src/commands/status.js';
import { contribute } from '../src/game/hub.js';

const clock = { timezone: 'Europe/Madrid', resetHour: 7 };
const json = (v) => v.components.map((c) => c.toJSON()); // discord.js checks limits here

test('tables line up and stay narrow', () => {
  const t = table([{ n: 'Iron Ore', q: 12 }, { n: 'A very long item name indeed', q: 3 }],
    [{ key: 'n', title: 'Item', max: 12 }, { key: 'q', title: 'Qty', align: 'right' }]);
  assert.equal(t, '```\nItem          Qty\n────────────  ───\nIron Ore       12\nA very long…    3\n```');
});

test('widget ids keep free text last, even with colons', () => {
  const id = cid('inventory', 'next', 2, 'iron: ore');
  assert.deepEqual(parseCid(id, 4), ['inventory', 'next', '2', 'iron: ore']);
  assert.ok(cid('x', 'y', 'z'.repeat(200)).length <= 100);
});

test('cost lists and building levels from the DM form', () => {
  assert.deepEqual(parseCostList('50 gp; 10 Granite\n5x Iron Ingot'), [
    { itemName: 'Coins', amount: '50 gp' }, { itemName: 'Granite', amount: '10' }, { itemName: 'Iron Ingot', amount: '5' }]);
  assert.throws(() => parseCostList('some granite'), /couldn't read the cost "some granite"/);
  assert.deepEqual(parseBuildingLevel('Forge 3'), { building: 'Forge', level: 3 });
  assert.deepEqual(parseBuildingLevel("Adventurer's Guild level 2"), { building: "Adventurer's Guild", level: 2 });
  assert.deepEqual(parseBuildingLevel(''), { building: null, level: null });
  assert.throws(() => parseBuildingLevel('Forge'), /like `Forge 2`/);
});

test('the DM form creates and edits projects with their costs', (t) => {
  const db = freshDb(t);
  const r = saveProjectForm(db, null, { name: 'Forge level 3', buildingLevel: 'Forge 3', days: '7', description: 'Huge',
    costs: '300 gp; 20 Steel Ingot' });
  assert.deepEqual([r.project.building, r.project.level, r.project.build_days], ['Forge', 3, 7]);
  assert.deepEqual(r.costs.map((c) => [c.name, c.qty]), [['Coins', 30000], ['Steel Ingot', 20]]);
  const e = saveProjectForm(db, r.project.id, { name: 'Grand Forge', buildingLevel: 'Forge 3', days: '8', description: '',
    costs: '250 gp' });
  assert.deepEqual([e.project.name, e.project.build_days, e.project.description], ['Grand Forge', 8, null]);
  assert.deepEqual(e.costs.map((c) => [c.name, c.qty]), [['Coins', 25000]]);
  // a mistake changes nothing at all
  assert.throws(() => saveProjectForm(db, r.project.id, { name: 'Grand Forge', buildingLevel: '', days: '2', costs: '5 Unobtainium' }),
    /no item called "Unobtainium"/);
  assert.equal(findProject(db, 'Grand Forge').build_days, 8);
  assert.throws(() => saveProjectForm(db, null, { name: 'Another', buildingLevel: 'Forge 1', days: '1' }), /Forge level 1 already exists/);
  // a paid project keeps its costs
  saveProjectForm(db, findProject(db, 'Herb Garden').id, { name: 'Herb Garden', buildingLevel: '', days: '2', costs: '' });
  dmApprove(db, 'Herb Garden');
  startFundedProjects(db, clock);
  const garden = findProject(db, 'Herb Garden').id;
  assert.throws(() => saveProjectForm(db, garden, { name: 'Herb Garden', buildingLevel: '', days: '2', costs: '1 gp' }), /already paid for/);
  saveProjectForm(db, garden, { name: 'Herb Garden', buildingLevel: '', days: '2', description: 'Lovely', costs: '' });
  assert.equal(getCosts(db, garden).length, 0);
});

test('craft confirmation checks everything but changes nothing', (t) => {
  const db = freshDb(t);
  registerPlayer(db, { discordId: '1', name: 'Ana' });
  dmGive(db, '1', 'Iron Ore', '2');
  const p = prepareCraft(db, '1', 'Smelt Iron Ore', clock);
  assert.equal(p.recipe.inputs[0].have, 2);
  assert.ok(p.readyAt > new Date());
  prepareCraft(db, '1', 'Smelt Iron Ore', clock); // still possible: nothing was used
  startCraft(db, '1', 'Smelt Iron Ore', clock);
  assert.throws(() => prepareCraft(db, '1', 'Smelt Iron Ore', clock), /busy crafting/);
});

test('every screen builds valid Discord components', (t) => {
  const db = freshDb(t);
  registerPlayer(db, { discordId: '1', name: 'Ana' });
  addCharacter(db, '1', { name: 'Elra' });
  for (const [i, n] of [['Iron Ore', '30'], ['Granite', '4'], ['Greenleaf', '9'], ['gold', '12']]) dmGive(db, '1', i, n);
  json(inventoryView(db, '1'));
  json(inventoryView(db, '1', { page: 5, query: 'ore' }));
  json(inventoryView(db, '1', { query: 'nothing like this' }));
  json(listView(db, '1'));
  json(listView(db, '1', { craftable: true }));
  json(listView(db, '2', { query: 'zzz' })); // not registered, no results
  json(confirmView(db, '1', 'Smelt Iron Ore', clock));
  json(projectsView(db, { clock, guildId: 'g' }));
  json(projectsView(db, { clock, guildId: 'g', status: 'built' }));
  json(hubView(db));
  json(panelView(clock));
  assert.match(JSON.stringify(json(charactersView(db, '1'))), /Elra/);
  contribute(db, '1', 'Granite', '2');
  contribute(db, '1', 'gold', '3');
  assert.match(JSON.stringify(json(hubView(db))), /Granite[\s\S]*<@1>: 3 gp \+ 2 items/);
  assert.match(JSON.stringify(json(statusView(db, '1', { clock, config: { reminderHour: 20 } }))), /gather:do:forage/);
  startCraft(db, '1', 'Smelt Iron Ore', clock);
  assert.doesNotMatch(JSON.stringify(json(statusView(db, '1', { clock, config: { reminderHour: 20 } }))), /gather:do/);
  assert.ok(JSON.stringify(json(inventoryView(db, '1'))).includes('Iron Ore'));
});

test('help fits in one card even with every section', async () => {
  const { helpView } = await import('../src/commands/help.js');
  const v = helpView({ dm: true, admin: true });
  const chars = JSON.stringify(v.components.map((c) => c.toJSON())).match(/"content":"(?:[^"\\]|\\.)*"/g)
    .reduce((n, s) => n + s.length, 0);
  assert.ok(chars < 4000, `help is ${chars} characters`);
  assert.ok(!JSON.stringify(helpView({}).components.map((c) => c.toJSON())).includes('DM tools'));
});
