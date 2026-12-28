// The shops: prices, price changes, buying and selling, and the staff screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { context, freshDb, press } from './helpers.js';
import { registerPlayer } from '../src/game/players.js';
import { dmGive, findItem, getInventory } from '../src/game/inventory.js';
import { addChange, buy, listShops, openShop, pricer, sell, sellable, setPrices, shopStock } from '../src/game/shop.js';
import { setItemOrigin, setUnlockedBy } from '../src/game/catalog.js';
import { addLocation, listLocations } from '../src/game/world.js';
import { listRecipes } from '../src/game/crafting.js';
import { deleteLocation } from '../src/game/world.js';
import { findProject, removeProject } from '../src/game/projects.js';
import * as shopCommand from '../src/commands/shop.js';
import * as adminCommand from '../src/commands/admin.js';

function setup(t) {
  const db = freshDb(t);
  registerPlayer(db, { discordId: '1', name: 'Ana' });
  return db;
}
const shop = (db, name) => listShops(db, { all: true }).find((s) => s.name === name);
const has = (db, name) => getInventory(db, '1').items.find((i) => i.name === name)?.qty ?? 0;
const item = (db, name) => findItem(db, name);

test('one shop is open from the start, the others wait for their project', (t) => {
  const db = setup(t);
  assert.deepEqual(listShops(db).map((s) => s.name), ['General Store']);
  const smith = shop(db, "Smith's Counter");
  assert.throws(() => openShop(db, smith.id), /isn't open/);
  db.prepare("UPDATE hub_projects SET status = 'building' WHERE name = 'Forge level 1'").run();
  assert.throws(() => openShop(db, smith.id), /Unlocks when \*\*Forge level 1\*\* is built/);
  db.prepare("UPDATE hub_projects SET status = 'built' WHERE name = 'Forge level 1'").run();
  assert.ok(shopStock(db, openShop(db, smith.id).id).some((i) => i.name === 'Iron Ingot'));
  for (const s of listShops(db, { all: true })) assert.ok(shopStock(db, s.id).length > 5, s.name);
});

test('every item has a price, and buying to resell or to craft and sell never beats gathering', (t) => {
  const db = setup(t);
  const items = new Map(db.prepare("SELECT * FROM items WHERE name != 'Coins'").all().map((i) => [i.id, i]));
  for (const i of items.values()) assert.ok(i.buy_price > 0 && i.sell_price > 0 && i.sell_price <= i.buy_price / 2 + 1, i.name);
  for (const r of listRecipes(db, { all: true })) {
    const out = item(db, r.output_name);
    const cost = r.inputs.reduce((n, i) => n + i.qty * items.get(i.id).buy_price, 0);
    assert.ok((out.sell_price * r.output_qty - cost) / r.days <= 400, `${r.name} earns too much a day`);
  }
});

test('buying and selling move gold and items, all or nothing', (t) => {
  const db = setup(t);
  const store = shop(db, 'General Store');
  const log = item(db, 'Log');
  dmGive(db, '1', 'gold', '10');
  assert.throws(() => buy(db, '1', store.id, [[log.id, 4]]), /costs 12 gp, and you have 10 gp/);
  const r = buy(db, '1', store.id, [[log.id, 3]], 900);
  assert.deepEqual([r.total, r.gold, has(db, 'Log')], [900, 100, 3]);
  assert.throws(() => buy(db, '1', store.id, [[item(db, '+1 Weapon').id, 1]]), /isn't for sale/);
  assert.throws(() => sell(db, '1', store.id, [[log.id, 4]]), /Not enough Log/);
  assert.equal(has(db, 'Log'), 3);
  assert.equal(sell(db, '1', store.id, [[log.id, 3]]).total, 360);
  assert.throws(() => sell(db, '1', store.id, [[log.id, 1]]), /doesn't buy/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM shop_sales').get().n, 2);
  assert.throws(() => buy(db, '1', store.id, [[log.id, 1]], 250), /prices just changed/);
});

test('price changes: by type, by place, by side, for a while, and never free money', (t) => {
  const db = setup(t);
  const drakmora = listLocations(db).find((l) => l.name === 'Drakmora');
  const town = addLocation(db, { name: 'Emberfall', type: 'Town', parentId: drakmora.id });
  setItemOrigin(db, item(db, 'Greenleaf').id, town.id);
  const now = new Date('2027-01-01T12:00:00Z');
  const price = (name, at = now) => pricer(db, at)(item(db, name));
  assert.deepEqual(price('Greenleaf'), { buy: 300, sell: 120 });
  addChange(db, 'dm', { side: 'buy', percent: '20%', category: 'herb', originId: drakmora.id, days: 7 }, now);
  assert.deepEqual(price('Greenleaf'), { buy: 360, sell: 120 }); // inside Drakmora counts too
  assert.deepEqual(price('Redroot'), { buy: 300, sell: 120 }); // a herb from elsewhere
  assert.deepEqual(price('Greenleaf', new Date('2027-01-09T12:00:00Z')).buy, 300);
  addChange(db, 'dm', { side: 'sell', percent: 500 }, now);
  addChange(db, 'dm', { side: 'buy', percent: -50 }, now);
  const g = price('Log');
  assert.ok(g.sell <= g.buy);
  assert.throws(() => addChange(db, 'dm', { side: 'both', percent: 'lots' }), /whole percentage/);
  assert.throws(() => addChange(db, 'dm', { side: 'both', percent: -100 }), /whole percentage/);
  assert.throws(() => deleteLocation(db, drakmora.id), /places inside it/);
});

test('one price, unlocked items and projects that open a shop', (t) => {
  const db = setup(t);
  const log = item(db, 'Log');
  assert.throws(() => setPrices(db, log.id, { buy: '1 gp', sell: '2 gp' }), /free money/);
  const i = setPrices(db, log.id, { buy: '1,250 gp', sell: '' });
  assert.deepEqual([i.buy_price, i.sell_price], [125000, null]);
  dmGive(db, '1', 'Log', '1');
  assert.equal(sellable(db, '1', shop(db, 'General Store').id).length, 0);
  setUnlockedBy(db, 'items', log.id, findProject(db, 'Lighthouse').id);
  assert.ok(!shopStock(db, shop(db, 'General Store').id).some((x) => x.name === 'Log'));
  assert.throws(() => removeProject(db, 'Docks level 1'), /unlocks Dockside Traders/);
});

test('the shop screens: buy and sell with the picker', async (t) => {
  const db = setup(t);
  const ctx = context(db);
  const me = { user: '1' };
  dmGive(db, '1', 'gold', '20');
  const home = await press(shopCommand, ctx, 'shop:open', me);
  assert.match(home.text, /Your gold:\*\* 20 gp[\s\S]*General Store/);
  const store = shop(db, 'General Store');
  let v = await press(shopCommand, ctx, `shop:pk:open:buy:${store.id}`, me);
  assert.match(v.text, /Price/);
  const log = item(db, 'Log');
  v = await press(shopCommand, ctx, `shop:pk:qty:buy:${store.id}:${log.id}`, { ...me, fields: { [`q${log.id}`]: '2' } });
  assert.match(v.text, /2 Log · 6 gp[\s\S]*Total: 6 gp/);
  v = await press(shopCommand, ctx, `shop:pk:go:buy:${store.id}`, me);
  assert.match(v.text, /You bought \*\*2 Log\*\* for \*\*6 gp\*\*\. You have 14 gp left/);
  await press(shopCommand, ctx, `shop:pk:open:sell:${store.id}`, me);
  await press(shopCommand, ctx, `shop:pk:qty:sell:${store.id}:${log.id}`, { ...me, fields: { [`q${log.id}`]: 'all' } });
  v = await press(shopCommand, ctx, `shop:pk:go:sell:${store.id}`, me);
  assert.match(v.text, /You sold \*\*2 Log\*\* for \*\*2 gp 4 sp\*\*/);
});

test('the staff screens: price changes, shops, stock, prices', async (t) => {
  const db = setup(t);
  const ctx = context(db);
  const dm = { role: 'DM' };
  await assert.rejects(press(adminCommand, ctx, 'admin:s:home', { user: '1' }), /Only DMs/);
  await press(adminCommand, ctx, 'admin:menu', { role: 'Admin' }); // fits in Discord's limits
  let v = await press(adminCommand, ctx, 'admin:s:change', dm);
  await press(adminCommand, ctx, 'admin:s:chtype', { ...dm, values: ['herb'] });
  await press(adminCommand, ctx, 'admin:s:chside', { ...dm, values: ['buy'] });
  v = await press(adminCommand, ctx, 'admin:s:chsave:tell', { ...dm, fields: { percent: '25', reason: 'Blight' } });
  assert.match(v.text, /Herb: buying \+25%/);
  assert.match(ctx.posts[0].content, /Herb: buying \+25% \(\*Blight\*\) · until/);
  v = await press(adminCommand, ctx, 'admin:s:chdel', { ...dm, values: ['1'] });
  assert.match(v.text, /None: every item has its normal price/);

  v = await press(adminCommand, ctx, 'admin:s:newform', { ...dm, fields: { name: 'Black Market' } });
  assert.match(v.text, /Nothing for sale yet/);
  const id = shop(db, 'Black Market').id;
  v = await press(adminCommand, ctx, `admin:s:stockform:${id}:add`, { ...dm, selects: { type: ['poison'], rarity: ['rare'] } });
  assert.match(v.text, /Added 1: Black Market[\s\S]*Wyvern Poison/);
  v = await press(adminCommand, ctx, `admin:s:stockform:${id}:add`, { ...dm, fields: { item: 'Iron Ore' } });
  assert.match(v.text, /2 items/);
  v = await press(adminCommand, ctx, `admin:s:stockform:${id}:del`, { ...dm, selects: { type: ['ore'] } });
  assert.match(v.text, /1 item\b/);
  v = await press(adminCommand, ctx, `admin:s:delyes:${id}`, dm);
  assert.match(v.text, /Deleted \*\*Black Market\*\*/);
  const iron = item(db, 'Iron Ore').id;
  v = await press(adminCommand, ctx, `admin:it:priceform:${iron}`, { ...dm, fields: { buy: '4 gp', sell: '' } });
  assert.match(v.text, /buying 4 gp · selling \*no\* · sold in General Store/);
});
