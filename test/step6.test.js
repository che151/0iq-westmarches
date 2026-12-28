// Gathering places, their tables, and the catalog update for databases from before step 6.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { freshDb } from './helpers.js';
import { migrate, migrations } from '../src/db/migrations.js';
import { loadCatalog, readTsv } from '../src/db/catalog.js';
import {
  addActivity, addArea, deleteArea, gather, getAreaRolls, listAreas, setTable, setTableLine, tableText, updateArea,
} from '../src/game/gather.js';
import { actionHistory } from '../src/game/actions.js';
import { setUnlockedBy } from '../src/game/catalog.js';
import { findRecipes, listRecipes } from '../src/game/crafting.js';
import { getInventory } from '../src/game/inventory.js';
import { registerPlayer } from '../src/game/players.js';
import { findProject, getCosts, removeProject } from '../src/game/projects.js';
import { areaCard, areasView, areasWidget } from '../src/commands/areas.js';
import { autocomplete, handleWidget, placesView } from '../src/commands/gather.js';
import { historyView } from '../src/commands/status.js';

const day = (n) => ({ now: new Date(Date.UTC(2027, 0, n, 12)), timezone: 'Europe/Madrid', resetHour: 7 });
const setStatus = (db, name, status) => db.prepare('UPDATE hub_projects SET status = ? WHERE name = ?').run(status, name);
const area = (db, name) => listAreas(db, { all: true }).find((a) => a.name.startsWith(name));
const json = (v) => JSON.stringify(v.components.map((c) => c.toJSON()));

function setup(t) {
  const db = freshDb(t);
  registerPlayer(db, { discordId: '1', name: 'Ana' });
  return db;
}

test('every table covers 1 to 100 once, and only a 100 is a secret', (t) => {
  const db = setup(t);
  assert.equal(listAreas(db, { all: true }).length, 6);
  for (const a of listAreas(db, { all: true })) {
    let next = 1;
    for (const r of getAreaRolls(db, a.id)) {
      assert.equal(r.roll_from, next, a.name);
      assert.equal(r.item_id === null, r.roll_from === 100, a.name);
      next = r.roll_to + 1;
    }
    assert.equal(next, 101, a.name);
  }
});

test('places: hidden, then locked while the project is built, then open', (t) => {
  const db = setup(t);
  const names = () => listAreas(db, { activity: 'mining' }).map((a) => [a.name, a.state]);
  assert.deepEqual(names(), [['Mine level 1', 'open']]);
  const deep = area(db, 'Mine level 2');
  assert.throws(() => gather(db, '1', 'mining', { ...day(1), areaId: deep.id }), /nowhere open/);
  setStatus(db, 'Mine level 2', 'building');
  assert.equal(names()[1][1], 'locked');
  assert.throws(() => gather(db, '1', 'mining', { ...day(1), areaId: deep.id }), /Unlocks when \*\*Mine level 2\*\* is built/);
  setStatus(db, 'Mine level 2', 'built');
  const r = gather(db, '1', 'mining', { ...day(1), areaId: deep.id, roll: () => 15, amount: (min) => min });
  assert.deepEqual([r.item.name, r.qty, r.area.name], ['Coal', 2, 'Mine level 2: Deep Veins']);
  assert.equal(actionHistory(db, 1).rows[0].area_name, 'Mine level 2: Deep Veins');
  assert.throws(() => gather(db, '1', 'forage', { ...day(2), areaId: deep.id }), /nowhere open/); // a mine isn't for foraging
});

test('amounts stay inside the range of the line', (t) => {
  const db = setup(t);
  const seen = new Set();
  for (let i = 1; i <= 60; i++) seen.add(gather(db, '1', 'mining', { ...day(i), roll: () => 1 }).qty);
  assert.deepEqual([...seen].sort(), [1, 2, 3]);
});

test('tables are edited as text, all or nothing, with clear errors', (t) => {
  const db = setup(t);
  const mine = area(db, 'Mine level 1');
  const before = tableText(db, mine.id);
  assert.match(before, /^1-10 Copper Ore x1-3\n/);
  setTable(db, mine.id, before); // what the form shows can be saved as it is
  assert.equal(tableText(db, mine.id), before);
  assert.throws(() => setTable(db, mine.id, '1-50 Iron Ore x2\n60-100 Tin Ore'), /Nothing for these rolls: 51-59/);
  assert.throws(() => setTable(db, mine.id, '1-50 Iron Ore x2\n50-100 Tin Ore'), /More than one result for these rolls: 50\./);
  assert.throws(() => setTable(db, mine.id, '1-100 Irn Ore'), /no item called "Irn Ore"/);
  assert.throws(() => setTable(db, mine.id, '1-100 Iron Ore x5-2'), /amounts/);
  assert.throws(() => setTable(db, mine.id, '1-100 gold'), /gold can't be gathered/);
  assert.throws(() => setTable(db, mine.id, 'lots of iron'), /can't read/);
  assert.equal(tableText(db, mine.id), before);
  setTable(db, mine.id, '1–60: iron ore ×2–4\n61-100 secret discovery');
  assert.equal(tableText(db, mine.id), '1-60 Iron Ore x2-4\n61-100 Secret discovery');
  setTableLine(db, mine.id, 1, { item: 'Tin Ore', amount: '3' });
  assert.equal(tableText(db, mine.id), '1-60 Tin Ore x3\n61-100 Secret discovery');
});

test('a new activity and place: players see it once it has a table', (t) => {
  const db = setup(t);
  const fishing = addActivity(db, { name: 'Fishing', verb: 'Fish', emoji: '🎣' });
  assert.throws(() => addActivity(db, { name: 'fishing', verb: 'x' }), /already an activity/);
  const pier = addArea(db, { activity: fishing.key, name: 'Old Pier' });
  assert.throws(() => addArea(db, { activity: 'mining', name: 'old pier' }), /already a gathering place/);
  assert.equal(listAreas(db, { activity: 'fishing' }).length, 0);
  setTable(db, pier.id, '1-99 River Reeds x1-2\n100 Secret discovery');
  assert.equal(gather(db, '1', 'fishing', { ...day(1), roll: () => 5 }).item.name, 'River Reeds');
  assert.equal(updateArea(db, pier.id, { name: 'The Pier', description: '' }).name, 'The Pier');
  deleteArea(db, pier.id);
  assert.equal(actionHistory(db, 1).rows[0].item_name, 'River Reeds');
  assert.equal(getInventory(db, '1').items[0].name, 'River Reeds');
});

test('recipes wait for their building, and a project that unlocks things can\'t be removed', (t) => {
  const db = setup(t);
  const has = (name) => listRecipes(db).find((r) => r.name === name);
  assert.ok(has('Potion of Healing'));
  assert.equal(has('Martial Weapon'), undefined);
  setStatus(db, 'Forge level 1', 'building');
  assert.equal(has('Martial Weapon').locked.name, 'Forge level 1');
  setStatus(db, 'Forge level 1', 'built');
  assert.equal(findRecipes(db, 1, 'Martial Weapon')[0].locked, null);
  assert.throws(() => removeProject(db, 'Mine level 2'), /unlocks Mine level 2: Deep Veins/);
  setUnlockedBy(db, 'areas', area(db, 'Mine level 2').id, null);
  removeProject(db, 'Mine level 2');
});

test('every ingredient can be gathered or made, except two legendary gems', () => {
  const recipes = readTsv('recipes.tsv');
  const have = new Set([...readTsv('area_rolls.tsv').map((r) => r.item), ...recipes.map((r) => r.output)]);
  const needs = [...recipes.map((r) => r.inputs), ...readTsv('projects.tsv').map((p) => p.costs)]
    .flatMap((s) => s.split('; ')).filter((s) => !/ gp$/.test(s)).map((s) => s.replace(/^\d+ /, ''));
  assert.deepEqual(needs.filter((n) => !have.has(n)), ['Dragon Diamond', 'Astral Diamond']); // only from adventures
});

// A database as it was before step 6, with a few of the things the update touches.
function oldDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(fs.readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  for (const m of migrations.filter((x) => x.version <= 11)) db.exec(m.sql);
  db.exec(`PRAGMA user_version = 11;
    INSERT INTO items (name, category) VALUES ('Coins','currency'),('Granite','stone'),('Wooden Plank','material'),('Iron Ingot','ingot'),
      ('Limestone','stone'),('Greenleaf','herb'),('Hardened Steel Ingot','ingot'),('Steel Ingot','ingot'),('Reinforced Weapon Blade','component'),
      ('Elemental Earth Crystal','crystal'),('Refined Earth Crystal','refined crystal'),('House Special','potion');
    INSERT INTO gather_rolls VALUES ('mining', 1, 2);
    INSERT INTO players (discord_id, name) VALUES ('1', 'Ana');
    INSERT INTO player_inventory VALUES (1, 2, 7);
    INSERT INTO actions (player_id, game_date, kind, source, item_id, qty) VALUES (1, '2026-12-20', 'gather', 'mining', 2, 1);
    INSERT INTO recipes (name, category, output_item_id, days) VALUES ('Reinforced Weapon Blade','component',9,1),
      ('Refined Earth Crystal','crystal',11,1),('House Special','alchemy',12,1);
    INSERT INTO recipe_inputs VALUES (1,7,2),(1,8,1),(2,10,5),(3,6,1);
    INSERT INTO hub_projects (name, building, level, build_days, status) VALUES ('Forge level 1','Forge',1,3,'available'),
      ('Herb Garden',NULL,NULL,2,'voting'),('Docks level 1','Docks',1,4,'available'),('The Deep Shaft','Mine',2,5,'available');
    INSERT INTO project_costs VALUES (1,1,5000),(1,2,10),(1,3,5),(1,4,5),(2,1,1000),(2,5,5),(2,6,3),(3,2,1);`);
  migrate(db);
  return db;
}

test('updating an older database adds the new things and keeps what DMs changed', () => {
  const db = oldDb();
  const r = loadCatalog(db);
  const inputs = (name) => listRecipes(db, { all: true }).find((x) => x.name === name).inputs.map((i) => `${i.qty} ${i.name}`).sort();
  const costs = (name) => getCosts(db, findProject(db, name).id).map((c) => c.qty);
  // still as shipped: updated
  assert.deepEqual(costs('Forge level 1'), [4000, 8, 4, 4]);
  assert.deepEqual(inputs('Reinforced Weapon Blade'), ['1 Steel Ingot', '3 Hardened Steel Ingot']);
  // changed by a DM, or being voted on: kept
  assert.deepEqual(costs('Docks level 1'), [1]);
  assert.deepEqual(costs('Herb Garden'), [1000, 3, 5]);
  assert.deepEqual(r.costsKept.sort(), ['Docks level 1', 'Herb Garden']);
  assert.deepEqual(inputs('Refined Earth Crystal'), ['5 Elemental Earth Crystal']);
  assert.ok(inputs('House Special'));
  // the same building level under another name opens the place
  assert.equal(area(db, 'Mine level 2').project.name, 'The Deep Shaft');
  assert.equal(area(db, 'Mine level 3').project.name, 'Mine level 3');
  assert.equal(db.prepare('SELECT qty FROM player_inventory').get().qty, 7);
  assert.equal(actionHistory(db, 1).rows[0].item_name, 'Granite');
  // it only runs once, so deletions stay deleted
  deleteArea(db, area(db, 'Dragonwild').id);
  assert.equal(loadCatalog(db), null);
  assert.equal(area(db, 'Dragonwild'), undefined);
  db.close();
});

// ---- the screens -----------------------------------------------------------------------

function fake(customId, { values, fields } = {}) {
  const log = [];
  return { log, customId, values, user: { id: '1' }, message: { flags: { has: () => true } }, guild: null, channelId: 'c',
    member: { permissions: { has: () => true } }, fields: { getTextInputValue: (k) => fields?.[k] ?? '' },
    update: async (v) => log.push(['update', v]), reply: async (v) => log.push(['reply', v]), showModal: async (m) => log.push(['modal', m.toJSON()]) };
}

test('players: one place rolls right away, several places ask first', async (t) => {
  const db = setup(t);
  const ctx = { db, config: { dmRoleName: 'DM' }, clock: { timezone: 'Europe/Madrid', resetHour: 7 }, announce: async () => {} };
  setStatus(db, 'Mine level 2', 'built');
  const ask = fake('gather:do:mining');
  await handleWidget(ask, ctx);
  assert.match(json(ask.log[0][1]), /gather:at:\d+/);
  const go = fake(`gather:at:${area(db, 'Mine level 2').id}`);
  await handleWidget(go, ctx);
  assert.match(json(go.log[0][1]), /Deep Veins\\nYou rolled/);
  await assert.rejects(handleWidget(fake('gather:do:mining'), ctx), /already used today/);
  setStatus(db, "Ranger's Lodge level 1", 'building');
  assert.match(json(placesView(db, 'forage')), /Mistwood[\s\S]*Unlocks when/);
  assert.match(json(historyView(db, '1', 0, { pageId: (p) => `x:${p}` })), /Mining \(Mine level 2: Deep Veins\)/);
  let options;
  await autocomplete({ options: { getFocused: () => 'min' }, respond: async (o) => { options = o; } }, { db });
  assert.deepEqual(options.map((o) => o.value), ['mining']);
});

test('staff: every place opens, and a table with mistakes can be fixed without typing it again', async (t) => {
  const db = setup(t);
  const ctx = { db, config: {} };
  json(areasView(db));
  for (const a of listAreas(db, { all: true })) assert.ok(json(areaCard(db, a.id)).length < 12000, a.name);
  const deep = area(db, 'Mine level 3');
  const send = async (id, o) => { const i = fake(id, o); await areasWidget(i, ctx); return i.log[0]; };
  const [, opened] = await send(`admin:g:table:${deep.id}`);
  assert.match(opened.components[0].components[0].value, /Star-Iron/);
  const [, bad] = await send(`admin:g:tableform:${deep.id}`, { fields: { table: '1-99 Iron Oar x2' } });
  assert.match(json(bad), /wasn't saved/);
  const [, again] = await send(`admin:g:table:${deep.id}:draft`);
  assert.equal(again.components[0].components[0].value, '1-99 Iron Oar x2');
  const [, saved] = await send(`admin:g:tableform:${deep.id}`, { fields: { table: '1-99 Iron Ore x2\n100 Secret discovery' } });
  assert.match(json(saved), /Table saved/);
  const [kind] = await send(`admin:g:line:${deep.id}`, { values: ['1'] });
  assert.equal(kind, 'modal');
  await send(`admin:g:lineform:${deep.id}:1`, { fields: { item: 'Coal', amount: '1-2' } });
  assert.equal(tableText(db, deep.id), '1-99 Coal x1-2\n100 Secret discovery');
  await send(`admin:g:unlock:${deep.id}`, { values: ['0'] });
  assert.equal(area(db, 'Mine level 3').state, 'open');
  for (const [id, o] of [['newform:mining', { fields: { name: 'Test Pit' } }], ['newact'], ['actform', { fields: { name: 'Fishing', verb: 'Fish' } }],
    ['new', { values: ['mining'] }], [`edit:${deep.id}`], [`editform:${deep.id}`, { fields: { name: 'Deep' } }], [`loc:${deep.id}`, { values: ['1'] }],
    [`del:${deep.id}`], [`delyes:${deep.id}`]]) assert.ok(await send(`admin:g:${id}`, o), id);
  assert.equal(area(db, 'Deep'), undefined);
});
