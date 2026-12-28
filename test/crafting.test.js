import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';
import { registerPlayer } from '../src/game/players.js';
import { dmGive, getInventory } from '../src/game/inventory.js';
import { gather } from '../src/game/gather.js';
import { deliverCrafts, finishCraftNow, getStatus, resetAction } from '../src/game/actions.js';
import { findRecipes, startCraft } from '../src/game/crafting.js';

const clock = { timezone: 'Europe/Madrid', resetHour: 7 };
const at = (iso) => ({ now: new Date(iso), ...clock });
const MON = '2026-12-14T10:00:00Z'; // 11:00 Madrid
const TUE_EARLY = '2026-12-15T05:30:00Z'; // 06:30 Madrid, still Monday's game day
const TUE = '2026-12-15T06:00:00Z'; // 07:00 Madrid
const WED = '2026-12-16T10:00:00Z';

function setup(t) {
  const db = freshDb(t);
  db.exec("UPDATE hub_projects SET status = 'built' WHERE building = 'Forge'"); // its recipes are open
  registerPlayer(db, { discordId: '111', name: 'Ana' });
  return db;
}
const inv = (db) => Object.fromEntries(getInventory(db, '111').items.map((i) => [i.name, i.qty]));

test('crafting takes the ingredients now and delivers the next morning', (t) => {
  const db = setup(t);
  dmGive(db, '111', 'Iron Ore', '3');
  const r = startCraft(db, '111', 'smelt iron ore', at(MON));
  assert.equal(r.finishesOn, '2026-12-15');
  assert.equal(r.readyAt.toISOString(), '2026-12-15T06:00:00.000Z');
  assert.deepEqual(inv(db), { 'Iron Ore': 1 });
  // still busy at 06:30 on Tuesday
  assert.throws(() => gather(db, '111', 'forage', at(TUE_EARLY)), /busy crafting \*\*Smelt Iron Ore\*\*.*ready in 30 min/);
  // at 07:00 the ingot arrives and the player is free
  const s = getStatus(db, '111', at(TUE));
  assert.equal(s.canAct, true);
  assert.equal(s.delivered[0].output_name, 'Iron Ingot');
  assert.deepEqual(inv(db), { 'Iron Ore': 1, 'Iron Ingot': 1 });
});

test('a 2-day craft blocks two days', (t) => {
  const db = setup(t);
  dmGive(db, '111', 'Iron Ingot', '2');
  dmGive(db, '111', 'Coal', '1');
  const r = startCraft(db, '111', 'Steel Ingot', at(MON));
  assert.equal(r.finishesOn, '2026-12-16');
  assert.throws(() => gather(db, '111', 'forage', at(TUE)), /busy crafting/);
  gather(db, '111', 'forage', { ...at(WED), roll: () => 1 });
  assert.equal(inv(db)['Steel Ingot'], 2); // makes 2
});

test('missing ingredients are listed and nothing is taken', (t) => {
  const db = setup(t);
  dmGive(db, '111', 'Steel Ingot', '1');
  assert.throws(() => startCraft(db, '111', 'Hardened Steel Ingot', at(MON)),
    /missing ingredients.*1 Steel Ingot.*1 Nickel Ingot.*1 Coal|missing ingredients.*1 Coal.*1 Nickel Ingot.*1 Steel Ingot/);
  assert.deepEqual(inv(db), { 'Steel Ingot': 1 });
  assert.equal(getStatus(db, '111', at(MON)).canAct, true); // action not used
});

test('crafting uses the day\'s action', (t) => {
  const db = setup(t);
  gather(db, '111', 'mining', { ...at(MON), roll: () => 9 });
  dmGive(db, '111', 'Iron Ore', '1');
  assert.throws(() => startCraft(db, '111', 'Smelt Iron Ore', at(MON)), /already used today/);
});

test('unknown recipes suggest close names', (t) => {
  const db = setup(t);
  assert.throws(() => startCraft(db, '111', 'Smelt Iron', at(MON)), /Did you mean: Smelt Iron Ore/);
});

test('the daily delivery handles everyone at once', (t) => {
  const db = setup(t);
  registerPlayer(db, { discordId: '222', name: 'Bo' });
  dmGive(db, '111', 'Iron Ore', '2');
  dmGive(db, '222', 'Tin Ore', '2');
  startCraft(db, '111', 'Smelt Iron Ore', at(MON));
  startCraft(db, '222', 'Smelt Tin Ore', at(MON));
  assert.equal(deliverCrafts(db, at(TUE_EARLY)).length, 0);
  const done = deliverCrafts(db, at(TUE));
  assert.deepEqual(done.map((d) => d.discord_id).sort(), ['111', '222']);
  assert.equal(deliverCrafts(db, at(TUE)).length, 0); // never twice
});

test('DM can finish a craft early, or cancel it and refund the ingredients', (t) => {
  const db = setup(t);
  dmGive(db, '111', 'Mithral Ore', '6');
  startCraft(db, '111', 'Smelt Mithral Ore', at(MON)); // 3 days
  assert.equal(finishCraftNow(db, '111', at(MON)).delivered.length, 1);
  assert.equal(inv(db)['Mithral Ingot'], 1);
  startCraft(db, '111', 'Smelt Mithral Ore', at(TUE));
  resetAction(db, '111', at(TUE));
  assert.equal(inv(db)['Mithral Ore'], 3);
  assert.equal(getStatus(db, '111', at(TUE)).canAct, true);
});

test('recipe search by name, ingredient or category, with what is missing', (t) => {
  const db = setup(t);
  dmGive(db, '111', 'Iron Ore', '2');
  const names = (s, o) => findRecipes(db, 1, s, o).map((r) => r.name);
  assert.ok(names('iron ore').includes('Smelt Iron Ore'));
  assert.ok(names('gem cutting').includes('Cut Ruby'));
  assert.deepEqual(names('', { onlyCraftable: true }), ['Smelt Iron Ore']);
  const steel = findRecipes(db, 1, 'Steel Ingot').find((r) => r.name === 'Steel Ingot');
  assert.deepEqual(steel.missing.map((m) => m.name).sort(), ['Coal', 'Iron Ingot']);
});
