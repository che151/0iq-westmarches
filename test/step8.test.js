// Trades between players.
import test from 'node:test';
import assert from 'node:assert/strict';
import { context, freshDb, press } from './helpers.js';
import { registerPlayer } from '../src/game/players.js';
import { dmGive, findItem, getInventory } from '../src/game/inventory.js';
import { acceptTrade, closeTrade, getTrade, offerTrade, tradesOf } from '../src/game/trades.js';
import { banPlayer } from '../src/game/staff.js';
import * as trade from '../src/commands/trade.js';

function setup(t) {
  const db = freshDb(t);
  for (const [id, name] of [['1', 'Ana'], ['2', 'Bo'], ['3', 'Cy']]) registerPlayer(db, { discordId: id, name });
  dmGive(db, '1', 'Log', '5');
  dmGive(db, '2', 'gold', '10');
  return db;
}
const id = (db, name) => findItem(db, name).id;
const bag = (db, who) => { const i = getInventory(db, who); return [i.coins, ...i.items.map((x) => `${x.qty} ${x.name}`)]; };

test('an offer moves nothing until it is accepted, then everything at once', (t) => {
  const db = setup(t);
  const o = offerTrade(db, '1', '2', { give: [[id(db, 'Log'), 3]], want: [[id(db, 'Coins'), 600]], note: ' for the Forge ' });
  assert.deepEqual([o.status, o.note], ['open', 'for the Forge']);
  assert.deepEqual(bag(db, '1'), [0, '5 Log']);
  assert.throws(() => acceptTrade(db, o.id, '3'), /isn't for you/);
  assert.throws(() => acceptTrade(db, o.id, '1'), /isn't for you/);
  acceptTrade(db, o.id, '2');
  assert.deepEqual([bag(db, '1'), bag(db, '2')], [[600, '2 Log'], [400, '3 Log']]);
  assert.throws(() => acceptTrade(db, o.id, '2'), /already accepted/);
});

test('a gift arrives right away; you can only give what you have', (t) => {
  const db = setup(t);
  assert.equal(offerTrade(db, '1', '2', { give: [[id(db, 'Log'), 5]] }).status, 'accepted');
  assert.deepEqual(bag(db, '2'), [1000, '5 Log']);
  assert.throws(() => offerTrade(db, '1', '2', { give: [[id(db, 'Log'), 1]] }), /You don't have 1 Log/);
  assert.throws(() => offerTrade(db, '1', '2', { want: [[id(db, 'Log'), 1]] }), /in return/);
  assert.throws(() => offerTrade(db, '1', '1', { give: [[id(db, 'Log'), 1]] }), /yourself/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM trades').get().n, 1); // refused offers leave nothing behind
});

test('if either side no longer has it, nothing moves', (t) => {
  const db = setup(t);
  const o = offerTrade(db, '1', '2', { give: [[id(db, 'Log'), 5]], want: [[id(db, 'Coins'), 1200]] });
  assert.throws(() => acceptTrade(db, o.id, '2'), /You don't have 12 gp/);
  dmGive(db, '2', 'gold', '2');
  offerTrade(db, '1', '3', { give: [[id(db, 'Log'), 1]] });
  assert.throws(() => acceptTrade(db, o.id, '2'), /Ana doesn't have 5 Log/);
  assert.deepEqual(bag(db, '2'), [1200]);
});

test('decline, cancel, expire, and banned players', (t) => {
  const db = setup(t);
  const offer = (now) => offerTrade(db, '1', '2', { give: [[id(db, 'Log'), 1]], want: [[id(db, 'Coins'), 100]] }, now);
  assert.equal(closeTrade(db, offer().id, '2').status, 'declined');
  assert.equal(closeTrade(db, offer().id, '1').status, 'cancelled');
  const o = offer();
  assert.throws(() => closeTrade(db, o.id, '3'), /isn't yours/);
  const old = offer(new Date(Date.now() - 8 * 86400000));
  assert.throws(() => acceptTrade(db, old.id, '2'), /expired/);
  assert.equal(tradesOf(db, '2').incoming.length, 1);
  assert.equal(getTrade(db, old.id).status, 'expired');
  banPlayer(db, '1');
  assert.throws(() => acceptTrade(db, o.id, '2'), /can't trade right now/);
});

test('the whole trade from the buttons', async (t) => {
  const db = setup(t);
  const ctx = context(db);
  const [log, gold] = [id(db, 'Log'), id(db, 'Coins')];
  await press(trade, ctx, 'trade:open', { user: '1' });
  await press(trade, ctx, 'trade:with', { user: '1', values: ['2'] });
  await press(trade, ctx, 'trade:pk:open:tgive:2', { user: '1' });
  await press(trade, ctx, `trade:pk:qty:tgive:2:${log}`, { user: '1', fields: { [`q${log}`]: '2' } });
  let v = await press(trade, ctx, 'trade:pk:go:tgive:2', { user: '1' });
  assert.match(v.text, /You give:\*\* 2 Log[\s\S]*it will be a gift/);
  await press(trade, ctx, 'trade:pk:open:twant:2', { user: '1' });
  await press(trade, ctx, 'trade:pk:goldform:twant:2', { user: '1', fields: { amount: '4 gp' } });
  v = await press(trade, ctx, 'trade:pk:go:twant:2', { user: '1' });
  assert.match(v.text, /You want:\*\* 4 gp/);
  v = await press(trade, ctx, 'trade:sendform:2', { user: '1', fields: { note: 'deal?' } });
  assert.match(v.text, /Offer sent to <@2>/);
  assert.match(v.sent[0][1], /<@1> offers you a trade: you give \*\*4 gp\*\*, you get \*\*2 Log\*\*\.\n\*deal\?\*/);
  v = await press(trade, ctx, 'trade:open', { user: '2' });
  assert.match(v.text, /Offers for you/);
  await press(trade, ctx, 'trade:pick', { user: '2', values: ['1'] });
  await assert.rejects(press(trade, ctx, 'trade:pick', { user: '3', values: ['1'] }), /isn't yours/);
  v = await press(trade, ctx, 'trade:yes:1', { user: '2', publicMessage: true }); // pressed in the DM
  assert.match(v.text, /Done: you give \*\*4 gp\*\*, you get \*\*2 Log\*\*/);
  assert.equal(v.sent[0][0], '1');
  assert.deepEqual([bag(db, '1'), bag(db, '2')], [[400, '3 Log'], [600, '2 Log']]);
  assert.equal(gold, db.prepare("SELECT id FROM items WHERE name = 'Coins'").get().id);
  // both lists were cleared
  v = await press(trade, ctx, 'trade:build:2', { user: '1' });
  assert.match(v.text, /You give:\*\* \*nothing yet/);
});
