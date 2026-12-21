// World places, the item catalog, and "unlocked by".
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';
import {
  addLocation, continents, deleteLocation, effectiveDm, listLocations, locationLabel, placesIn, setLocationDm, updateLocation,
} from '../src/game/world.js';
import { createItem, itemDetails, searchItems, setItemOrigin, setUnlockedBy, updateItem } from '../src/game/catalog.js';
import { listRecipes, prepareCraft } from '../src/game/crafting.js';
import { addProject, listProjects, missingPrerequisite, saveProjectForm } from '../src/game/projects.js';
import { createDraft, getQuest, setQuestLocation } from '../src/game/quests.js';
import { logAction, recentLog } from '../src/game/staff.js';
import { addCharacter, registerPlayer } from '../src/game/players.js';
import { signUp, markPosted } from '../src/game/quests.js';
import { addItem } from '../src/game/inventory.js';

const byName = (db, name) => listLocations(db).find((l) => l.name === name);

test('world: the three continents and the hub are there to start', (t) => {
  const db = freshDb(t);
  assert.deepEqual(continents(db).map((c) => c.name).sort(), ['Drakmora', 'The Hub', 'Vaelthoria', 'Veylmoor']);
});

test('world: places nest, labels show the continent, a place without a DM uses its parent\'s', (t) => {
  const db = freshDb(t);
  const vey = byName(db, 'Veylmoor');
  setLocationDm(db, vey.id, 'dmA');
  const marsh = addLocation(db, { name: 'The Greymarsh', type: 'region', parentId: vey.id });
  const brill = addLocation(db, { name: 'Brill', type: 'Town', parentId: marsh.id });
  assert.equal(marsh.type, 'Region');
  assert.equal(locationLabel(db, brill.id), 'Brill, Veylmoor');
  assert.equal(locationLabel(db, vey.id), 'Veylmoor');
  assert.equal(effectiveDm(db, brill.id), 'dmA');
  setLocationDm(db, marsh.id, 'dmB');
  assert.equal(effectiveDm(db, brill.id), 'dmB');
  assert.deepEqual(placesIn(db, vey.id).map((l) => l.name), ['The Greymarsh', 'Brill']);
  assert.throws(() => addLocation(db, { name: 'brill', type: 'Town', parentId: marsh.id }), /already a place/);
  // the same name somewhere else is fine
  addLocation(db, { name: 'Brill', type: 'Town', parentId: byName(db, 'Drakmora').id });
  assert.equal(updateLocation(db, brill.id, { name: 'Brill-on-the-Marsh', type: 'city' }).type, 'City');
});

test('world: a place that something uses can\'t be deleted', (t) => {
  const db = freshDb(t);
  const vey = byName(db, 'Veylmoor');
  const brill = addLocation(db, { name: 'Brill', type: 'Town', parentId: vey.id });
  assert.throws(() => deleteLocation(db, vey.id), /places inside it/);
  const herb = createItem(db, { name: 'Bogmint', type: 'Herb' });
  setItemOrigin(db, herb.id, brill.id);
  assert.throws(() => deleteLocation(db, brill.id), /items from there/);
  setItemOrigin(db, herb.id, null);
  assert.equal(deleteLocation(db, brill.id).name, 'Brill');
});

test('catalog: create, edit, search, and gold is off limits', (t) => {
  const db = freshDb(t);
  const item = createItem(db, { name: ' Moonpetal ', type: 'Herb', rarity: 'Rare', description: 'Glows.' });
  assert.equal(item.name, 'Moonpetal');
  assert.equal(item.category, 'herb');
  assert.equal(item.rarity, 'rare');
  assert.throws(() => createItem(db, { name: 'moonpetal', type: 'herb' }), /already an item/);
  assert.throws(() => createItem(db, { name: 'Gold', type: 'coin' }), /reserved/);
  assert.throws(() => createItem(db, { name: 'X', type: 'herb', rarity: 'mythic' }), /Rarity/);
  assert.throws(() => createItem(db, { name: 'X', type: '' }), /type/);
  updateItem(db, item.id, { name: 'Moonpetal', type: 'herb', rarity: null, description: '' });
  const d = itemDetails(db, item.id);
  assert.equal(d.rarity, null);
  assert.equal(d.description, null);
  assert.ok(searchItems(db, 'moonp').some((i) => i.id === item.id));
  const coins = db.prepare("SELECT id FROM items WHERE name = 'Coins'").get();
  assert.throws(() => updateItem(db, coins.id, { name: 'Coins', type: 'currency' }), /can't be edited/);
  setItemOrigin(db, item.id, byName(db, 'Drakmora').id);
  assert.equal(itemDetails(db, item.id).origin, 'Drakmora');
});

test('unlocks: a recipe is hidden, then locked while building, then available', (t) => {
  const db = freshDb(t);
  const pl = registerPlayer(db, { discordId: 'p1', name: 'Pia' });
  const ore = db.prepare("SELECT id FROM items WHERE name = 'Copper Ore'").get();
  addItem(db, pl.player?.id ?? pl.id, ore.id, 10);
  const recipe = listRecipes(db).find((r) => r.name === 'Smelt Copper Ore');
  const p = addProject(db, { name: 'Smelter', buildDays: 2 });
  setUnlockedBy(db, 'recipes', recipe.id, p.id);
  assert.ok(!listRecipes(db).some((r) => r.id === recipe.id), 'hidden before construction');
  assert.ok(listRecipes(db, { all: true }).some((r) => r.id === recipe.id));
  db.prepare("UPDATE hub_projects SET status = 'building' WHERE id = ?").run(p.id);
  const shown = listRecipes(db).find((r) => r.id === recipe.id);
  assert.equal(shown.locked.name, 'Smelter');
  assert.throws(() => prepareCraft(db, 'p1', 'Smelt Copper Ore', { timezone: 'Europe/Madrid', resetHour: 7 }), /Smelter/);
  db.prepare("UPDATE hub_projects SET status = 'built' WHERE id = ?").run(p.id);
  const open = listRecipes(db).find((r) => r.id === recipe.id);
  assert.equal(open.locked, null);
  assert.equal(open.hidden, false);
});

test('unlocks: a project waiting for another is hidden, then blocked, then proposable', (t) => {
  const db = freshDb(t);
  const first = addProject(db, { name: 'Beacon Tower' });
  const second = addProject(db, { name: 'Signal Fires' });
  setUnlockedBy(db, 'hub_projects', second.id, first.id);
  assert.throws(() => setUnlockedBy(db, 'hub_projects', first.id, first.id), /itself/);
  assert.ok(!listProjects(db).some((p) => p.id === second.id));
  db.prepare("UPDATE hub_projects SET status = 'building' WHERE id = ?").run(first.id);
  assert.equal(listProjects(db).find((p) => p.id === second.id).blockedBy.name, 'Beacon Tower');
  db.prepare("UPDATE hub_projects SET status = 'built' WHERE id = ?").run(first.id);
  assert.equal(missingPrerequisite(db, listProjects(db).find((p) => p.id === second.id)), null);
});

test('projects: the form saves the effects text', (t) => {
  const db = freshDb(t);
  const r = saveProjectForm(db, null, { name: 'Beacon Tower', buildingLevel: '', days: '3', description: 'Tall.',
    effects: 'Ships find the hub. +1 trade route.' });
  assert.equal(r.project.effects, 'Ships find the hub. +1 trade route.');
  const r2 = saveProjectForm(db, r.project.id, { name: 'Beacon Tower', buildingLevel: '', days: '3', description: 'Tall.', effects: '' });
  assert.equal(r2.project.effects, null);
});

test('quests: where is a place; the post shows "place, continent"', (t) => {
  const db = freshDb(t);
  const vey = byName(db, 'Veylmoor');
  const brill = addLocation(db, { name: 'Brill', type: 'Town', parentId: vey.id });
  const q = createDraft(db, 'dmA');
  assert.equal(setQuestLocation(db, q.id, brill.id).continent, 'Brill, Veylmoor');
  assert.equal(getQuest(db, q.id).location_id, brill.id);
  assert.equal(setQuestLocation(db, q.id, null).continent, 'Several places');
});

test('staff log: a DM sees players from quests in the places they run', (t) => {
  const db = freshDb(t);
  const vey = byName(db, 'Veylmoor');
  setLocationDm(db, vey.id, 'dmVey');
  const brill = addLocation(db, { name: 'Brill', type: 'Town', parentId: vey.id });
  registerPlayer(db, { discordId: 'p1', name: 'Pia' });
  const pc = addCharacter(db, 'p1', { name: 'Ash' });
  const q = createDraft(db, 'otherDm');
  db.prepare("UPDATE quests SET title = 'Bog' WHERE id = ?").run(q.id);
  setQuestLocation(db, q.id, brill.id);
  markPosted(db, q.id, { channelId: 'c', messageId: 'm' });
  signUp(db, q.id, 'p1', pc.id);
  logAction(db, 'admin1', 'give', { target: 'p1', details: '1 thing' });
  logAction(db, 'admin1', 'give', { target: 'p2', details: '1 thing' });
  const seen = recentLog(db, { viewer: 'dmVey' }).rows;
  assert.deepEqual(seen.map((r) => r.target_id), ['p1']);
  assert.equal(recentLog(db, { viewer: 'nobody' }).rows.length, 0);
});

test('unlocks: the next building level is hidden until the one before is being built', (t) => {
  const db = freshDb(t);
  const names = () => listProjects(db).map((p) => p.name);
  assert.ok(names().includes('Forge level 1'));
  assert.ok(!names().includes('Forge level 2'));
  db.prepare("UPDATE hub_projects SET status = 'building' WHERE name = 'Forge level 1'").run();
  assert.equal(listProjects(db).find((p) => p.name === 'Forge level 2').blockedBy.name, 'Forge level 1');
  db.prepare("UPDATE hub_projects SET status = 'built' WHERE name = 'Forge level 1'").run();
  assert.equal(listProjects(db).find((p) => p.name === 'Forge level 2').blockedBy, null);
});
