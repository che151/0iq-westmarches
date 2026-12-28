// Limited stock and its weekly change, prices of one shop, trades with DMs, and conversations in character: shop requests, letters, invitations, closing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { context, freshDb, press } from './helpers.js';
import { registerPlayer } from '../src/game/players.js';
import { banPlayer } from '../src/game/staff.js';
import { dmGive, findItem, getInventory } from '../src/game/inventory.js';
import { addChange, addShop, buy, changeStock, listShops, nextRestock, pricer, readStock, sell, shopStock, weeklyRestock } from '../src/game/shop.js';
import { acceptTrade, closeTrade, offerDmTrade, openDmTrades, tradesOf } from '../src/game/trades.js';
import { askShop, getChat, insideIds, invite, markActive, openChats, playerDone, takeAll, takeChat } from '../src/game/chats.js';
import { chatTick } from '../src/chatRooms.js';
import * as chat from '../src/commands/chat.js';
import * as shopCommand from '../src/commands/shop.js';
import * as trade from '../src/commands/trade.js';
import * as admin from '../src/commands/admin.js';

const HOUR = 3600000;
const snowflake = (date) => String((BigInt(date.getTime()) - 1420070400000n) << 22n);

// A server with its roles, channels, posts and DMs. Message ids carry a time, like Discord's.
function fakeServer({ fail = null } = {}) {
  const channels = new Map();
  const dms = [];
  const server = { channels, dms, fail, now: () => new Date() };
  let n = 0n;
  const make = (o) => {
    const c = { id: `c${channels.size + 1}`, name: o.name, type: o.type, parent: o.parent ?? null, access: o.permissionOverwrites ?? [], said: [], lastMessageId: null,
      send: async (m) => {
        for (const x of m.components ?? []) x.toJSON();
        const msg = { id: String(BigInt(snowflake(server.now())) + ++n), ...m, pin: async () => {} };
        c.said.push(msg);
        c.lastMessageId = msg.id;
        return msg;
      },
      messages: { edit: async (id, m) => Object.assign(c.said.find((x) => x.id === id), m) },
      delete: async () => { channels.delete(c.id); },
      permissionOverwrites: { set: async (list) => { c.access = list; } } };
    channels.set(c.id, c);
    return c;
  };
  const get = async (id) => channels.get(id) ?? Promise.reject(Object.assign(new Error('Unknown Channel'), { code: 10003 }));
  const roles = [{ id: 'r-dm', name: 'DM' }, { id: 'r-admin', name: 'Admin' }, { id: 'r-x', name: 'Bard' }];
  const guild = { id: 'g', roles: { fetch: async () => new Map(roles.map((r) => [r.id, r])) },
    channels: { fetch: async (id) => (id ? get(id) : { find: (fn) => [...channels.values()].find(fn) }),
      create: async (o) => { if (server.fail) throw Object.assign(new Error('Missing Permissions'), { code: server.fail }); return make(o); } } };
  guild.roles.fetch = async () => ({ filter: (fn) => new Map(roles.filter(fn).map((r) => [r.id, r])) });
  server.requests = make({ name: 'requests', type: ChannelType.GuildText });
  server.client = { user: { id: 'bot' }, guilds: { fetch: async () => guild }, channels: { fetch: get },
    users: { fetch: async (id) => ({ send: async (m) => { dms.push([id, m.content ?? '']); } }) } };
  return server;
}
const canSee = (c) => c.access.filter((o) => o.allow?.includes(PermissionFlagsBits.ViewChannel)).map((o) => o.id).sort();
const written = (m) => JSON.stringify([m.content ?? '', ...(m.components ?? []).map((c) => c.toJSON())]);

function setup(t, options) {
  const db = freshDb(t);
  for (const [id, name] of [['1', 'Ana'], ['2', 'Bo'], ['3', 'Cy']]) registerPlayer(db, { discordId: id, name });
  const server = fakeServer(options);
  const ctx = context(db);
  Object.assign(ctx.config, { guildId: 'g', chatRequestsChannelId: server.requests.id });
  const store = listShops(db).find((s) => s.name === 'General Store');
  const go = (id, o = {}) => press(chat, ctx, `chat:${id}`, { client: server.client, ...o });
  const dm = (id, o = {}) => go(id, { user: 'dm1', role: 'DM', ...o });
  const room = (id) => server.channels.get(getChat(db, id).room_id);
  return { db, server, ctx, store, go, dm, room };
}
const item = (db, name) => findItem(db, name);
const has = (db, who, name) => getInventory(db, who).items.find((i) => i.name === name)?.qty ?? 0;

test('stock runs out, DMs fill it up, and unlimited stays unlimited', async (t) => {
  const { db, ctx, store } = setup(t);
  const log = item(db, 'Log');
  dmGive(db, '1', 'gold', '100');
  assert.equal(changeStock(db, store.id, 'set', { itemId: log.id, stock: '3' }), 1);
  assert.throws(() => buy(db, '1', store.id, [[log.id, 4]]), /only has 3 Log left/);
  assert.equal(has(db, '1', 'Log'), 0);
  assert.equal(getInventory(db, '1').coins, 10000);
  buy(db, '1', store.id, [[log.id, 3]]);
  assert.throws(() => buy(db, '1', store.id, [[log.id, 1]]), /sold out/);
  let v = await press(shopCommand, ctx, `shop:pk:searchform:buy:${store.id}`, { user: '1', fields: { q: 'log' } });
  assert.match(v.text, /Log +sold out/);
  assert.ok(!v.ids.some((x) => x.includes(':pick:'))); // nothing left to pick
  await assert.rejects(press(shopCommand, ctx, `shop:pk:qty:buy:${store.id}:${log.id}`, { user: '1', fields: { [`q${log.id}`]: '1' } }), /only 0/);
  // the staff screen: one item, then many
  const staff = { user: 'dm1', role: 'DM' };
  v = await press(admin, ctx, `admin:s:open:${store.id}:0`, staff);
  assert.match(v.text, /Left/);
  v = await press(admin, ctx, `admin:s:one:${store.id}:0`, { ...staff, values: [String(log.id)] });
  assert.equal(v.kind, 'modal');
  v = await press(admin, ctx, `admin:s:oneform:${store.id}:${log.id}-0`, { ...staff, fields: { stock: '+5', weekly: '5', max: '12' } });
  assert.match(v.text, /Log: 5/);
  assert.match((await press(admin, ctx, `admin:s:open:${store.id}:1`, staff)).text, /Log +5 +\+5 +12/);
  await press(admin, ctx, `admin:s:stock:${store.id}:set`, staff);
  await press(admin, ctx, `admin:s:stockform:${store.id}:set`, { ...staff, fields: { stock: '9' }, selects: { type: ['herb'] } });
  const left = (name) => shopStock(db, store.id).find((i) => i.name === name).stock;
  assert.deepEqual([left('Log'), left('Greenleaf')], [5, 9]);
  changeStock(db, store.id, 'set', { itemId: log.id, stock: 'unlimited' });
  changeStock(db, store.id, 'set', { itemId: log.id, stock: '+5' });
  assert.equal(left('Log'), null);
  assert.deepEqual(readStock({ stock: '-1', weekly: '-10', max: 'none' }), { stock: null, weekly: -10, max: null });
  assert.deepEqual(readStock({ stock: '+2' }), { more: 2 });
  assert.throws(() => readStock({ stock: 'some' }), /how many there are/);
  assert.throws(() => changeStock(db, store.id, 'set', { itemId: log.id }), /what to change/);
});

test('every Monday at the reset the stock moves by its weekly change, up to the maximum', (t) => {
  const { db, store } = setup(t);
  const clock = { timezone: 'Europe/Madrid', resetHour: 7 };
  const set = (name, o) => changeStock(db, store.id, 'set', { itemId: item(db, name).id, ...o });
  const left = (...names) => names.map((n) => shopStock(db, store.id).find((i) => i.name === n).stock);
  set('Log', { stock: 3, weekly: 5, max: 10 }); // the user's example: 3, 8, 10
  set('Coal', { stock: 25, weekly: -10 });
  set('Chalk', { stock: 20, weekly: 5, max: 10 }); // more than the maximum isn't thrown away
  set('Flint', { weekly: 5 }); // unlimited
  const at = (iso) => weeklyRestock(db, { now: new Date(iso), ...clock });
  assert.equal(at('2027-01-06T12:00:00Z'), null); // a Wednesday: only starts counting
  assert.equal(at('2027-01-11T05:59:00Z'), null); // Monday 06:59 in Madrid
  assert.equal(at('2027-01-11T06:00:00Z'), 2);
  assert.deepEqual(left('Log', 'Coal', 'Chalk', 'Flint'), [8, 15, 20, null]);
  assert.equal(at('2027-01-11T06:01:00Z'), null); // once
  at('2027-02-01T12:00:00Z'); // the bot was off for two Mondays: all three count
  assert.deepEqual(left('Log', 'Coal'), [10, 0]);
  assert.equal(nextRestock(new Date('2027-01-11T06:00:00Z'), clock).toISOString(), '2027-01-18T06:00:00.000Z');
  assert.equal(nextRestock(new Date('2027-01-11T05:00:00Z'), clock).toISOString(), '2027-01-11T06:00:00.000Z');
});

test('prices can change in one shop only, and never make free money between shops', async (t) => {
  const { db, ctx, store } = setup(t);
  const log = item(db, 'Log');
  const other = addShop(db, { name: 'Black Market' });
  changeStock(db, other.id, 'add', { itemId: log.id, stock: '4' });
  const staff = { user: 'dm1', role: 'DM' };
  await press(admin, ctx, 'admin:s:change', staff);
  let v = await press(admin, ctx, 'admin:s:chshop', { ...staff, values: [String(other.id)] });
  assert.match(v.text, /at \*\*Black Market\*\*/);
  v = await press(admin, ctx, 'admin:s:chsave:quiet', { ...staff, fields: { percent: '50' } });
  assert.match(v.text, /Everything at Black Market: buying and selling \+50%/);
  const at = (s) => pricer(db)(log, s.id);
  assert.deepEqual([at(store), at(other)], [{ buy: 300, sell: 120 }, { buy: 450, sell: 180 }]);
  dmGive(db, '1', 'Log', '2');
  assert.equal(sell(db, '1', other.id, [[log.id, 2]]).total, 360);
  assert.equal(shopStock(db, other.id)[0].stock, 6); // on its shelf now
  addChange(db, 'dm1', { side: 'buy', percent: -90, shopId: store.id });
  assert.deepEqual(at(store), { buy: 30, sell: 30 });
  assert.equal(at(other).sell, 30); // or players would buy in one shop to sell in the other
  v = await press(shopCommand, ctx, 'shop:sellto', { user: '1', values: [String(other.id)] });
  assert.match(v.text, /Sell to Black Market/);
});

test('DMs trade without an inventory; with a shop, its stock follows', async (t) => {
  const { db, server, ctx, store } = setup(t);
  const [log, coal, coins, leaf] = ['Log', 'Coal', 'Coins', 'Greenleaf'].map((n) => item(db, n).id);
  changeStock(db, store.id, 'set', { itemId: log, stock: '2' });
  changeStock(db, store.id, 'set', { itemId: coal, stock: '0' });
  const stock = (id) => shopStock(db, store.id).find((i) => i.id === id).stock;
  assert.throws(() => offerDmTrade(db, 'dm1', '1', { give: [[log, 3]], want: [[coins, 500]], shopId: store.id }), /only has 2 Log/);
  assert.throws(() => offerDmTrade(db, '1', '1', { give: [[log, 1]] }), /with yourself/);
  const o = offerDmTrade(db, 'dm1', '1', { give: [[log, 2], [leaf, 1]], want: [[coins, 500], [coal, 3]], shopId: store.id });
  assert.throws(() => acceptTrade(db, o.id, '1'), /You don't have 5 gp, 3 Coal/);
  dmGive(db, '1', 'gold', '7');
  dmGive(db, '1', 'Coal', '3');
  assert.throws(() => acceptTrade(db, o.id, '2'), /isn't for you/);
  acceptTrade(db, o.id, '1');
  assert.deepEqual([getInventory(db, '1').coins, has(db, '1', 'Log'), has(db, '1', 'Coal'), stock(log), stock(coal)], [200, 2, 0, 0, 3]);
  // sold out between the offer and the answer: nothing moves
  const late = offerDmTrade(db, 'dm1', '1', { give: [[coal, 3]], want: [[coins, 100]], shopId: store.id });
  changeStock(db, store.id, 'set', { itemId: coal, stock: '1' });
  assert.throws(() => acceptTrade(db, late.id, '1'), /only has 1 Coal/);
  assert.equal(getInventory(db, '1').coins, 200);
  assert.equal(closeTrade(db, late.id, 'dm2', new Date(), { staff: true }).status, 'cancelled');

  // the wizard, without a shop
  const go = (id, o = {}) => press(trade, ctx, `trade:${id}`, { user: 'dm1', role: 'DM', client: server.client, ...o });
  await assert.rejects(go('dmhome', { role: null }), /Only DMs/);
  await assert.rejects(go(`dmsendform:1`, { role: null }), /Only DMs/);
  await go('dmhome');
  await go('dmwith', { values: ['1'] });
  await go('pk:open:dgive:1');
  await assert.rejects(go('pk:open:dgive:1', { role: null }), /Only DMs/);
  await go(`pk:qty:dgive:1:${log}`, { fields: { [`q${log}`]: '9' } });
  let v = await go('pk:go:dgive:1');
  assert.match(v.text, /They get:\*\* 9 Log[\s\S]*no shop[\s\S]*usually pay 27 gp/);
  v = await go('dmshop:1', { values: [String(store.id)] });
  assert.match(v.text, /the shop has 0/);
  await go('dmshop:1', { values: ['0'] });
  await go('pk:goldform:dwant:1', { fields: { amount: '2 gp' } });
  await go('dmsendform:1');
  const [w] = openDmTrades(db);
  assert.match(server.dms.at(-1)[1], /<@1>, <@dm1> offers you a trade: you give \*\*2 gp\*\*, you get \*\*9 Log/);
  assert.equal(tradesOf(db, '1').incoming.length, 1);
  v = await press(trade, ctx, 'trade:open', { user: '1' });
  assert.match(v.text, /Offers for you[\s\S]*9 Log/);
  await press(trade, ctx, `trade:yes:${w.id}`, { user: '1', client: server.client });
  assert.deepEqual([getInventory(db, '1').coins, has(db, '1', 'Log'), stock(log)], [0, 11, 0]);
  // asking for nothing gives it right away
  await go('dmwith', { values: ['2'] });
  await go('pk:goldform:dgive:2', { fields: { amount: '1 gp' } });
  await go('dmsendform:2');
  assert.equal(getInventory(db, '2').coins, 100);
});

test('haggling: from the shop to a request, a private channel, a deal and the end', async (t) => {
  const { db, server, ctx, store, go, dm, room } = setup(t);
  dmGive(db, '1', 'gold', '20');
  let v = await go('talk', { user: '1', values: [String(store.id)] });
  assert.ok(v.ids.includes(`chat:ask:haggle:${store.id}`));
  v = await go(`ask:haggle:${store.id}`, { user: '1' });
  assert.equal(v.kind, 'modal');
  v = await go(`askform:haggle:${store.id}`, { user: '1', fields: { text: 'Ten logs for 10 gp?' } });
  assert.match(v.text, /A DM will take it/);
  const { id } = openChats(db)[0];
  const post = server.requests.said[0];
  assert.match(written(post), /Ten logs for 10 gp\?[\s\S]*Waiting for a DM[\s\S]*chat:take/);
  assert.equal(getChat(db, id).room_id, null); // no channel until a DM takes it
  assert.throws(() => askShop(db, '1', store.id, 'help', 'Hi'), /already have a conversation/);

  await assert.rejects(go(`take:${id}`, { user: '2' }), /Only DMs/);
  v = await dm(`take:${id}`, { publicMessage: true, channelId: server.requests.id });
  assert.match(v.text, /It's yours/);
  await assert.rejects(dm(`take:${id}`, { user: 'dm2' }), /<@dm1> just took it/);
  assert.equal(room(id).name, 'haggle-ana-general-store');
  assert.equal(server.channels.get(room(id).parent).name, 'Conversations');
  assert.deepEqual(canSee(room(id)), ['1', 'bot', 'dm1', 'r-admin', 'r-dm']);
  assert.match(written(server.requests.said[0]), /<@dm1> has it/);
  assert.ok(server.dms.some(([who, m]) => who === '1' && /has time for you/.test(m)));

  const log = item(db, 'Log');
  v = await dm(`card:${id}`);
  assert.ok(v.ids.includes(`trade:dmchat:${id}`));
  const tr = (x, o = {}) => press(trade, ctx, `trade:${x}`, { client: server.client, user: 'dm1', role: 'DM', ...o });
  v = await tr(`dmchat:${id}`); // one player in it, and the shop is filled in
  assert.match(v.text, /Trade with <@1>[\s\S]*General Store/);
  await tr(`pk:qty:dgive:1:${log.id}`, { fields: { [`q${log.id}`]: '10' } });
  await tr('pk:goldform:dwant:1', { fields: { amount: '12 gp' } });
  await tr('dmsendform:1', { fields: { note: 'Do not tell anyone' } });
  assert.match(room(id).said.at(-1).content, /<@1>, \*\*General Store\*\* offers you a trade: you give \*\*12 gp\*\*, you get \*\*10 Log\*\*\.\n\*Do not/);
  const [offer] = openDmTrades(db);
  await assert.rejects(tr(`yes:${offer.id}`, { user: '2', publicMessage: true }), /isn't for you/);
  v = await tr(`yes:${offer.id}`, { user: '1', role: null, publicMessage: true });
  assert.match(v.text, /<@1>: ✅ Done/);
  assert.deepEqual([has(db, '1', 'Log'), getInventory(db, '1').coins], [10, 800]);

  await go(`done:${id}`, { user: '1', publicMessage: true });
  await go(`doneyes:${id}`, { user: '1' });
  assert.deepEqual(canSee(room(id)), ['bot', 'dm1', 'r-admin', 'r-dm']); // out right away
  assert.match(room(id).said.at(-1).content, /<@dm1>, the players are done/);
  assert.ok(server.dms.some(([who, m]) => who === 'dm1' && /is done with/.test(m)));
  await dm(`back:${id}`, { publicMessage: true });
  assert.ok(canSee(room(id)).includes('1'));
  await go(`doneyes:${id}`, { user: '1' });
  const gone = getChat(db, id).room_id;
  await dm(`closeyes:${id}`, { publicMessage: true, channelId: gone });
  assert.ok(!server.channels.has(gone));
  assert.equal(getChat(db, id).status, 'closed');
  assert.match(written(server.requests.said[0]), /Over/);
  await dm(`card:${id}`);
});

test('a DM can take everything from a shop or a player, now and later, and stop', async (t) => {
  const { db, server, store, go, dm, room } = setup(t);
  const a = askShop(db, '1', store.id, 'help', 'Hello');
  const b = askShop(db, '2', store.id, 'help', 'Hello');
  await dm(`allshop:${a.id}`, { publicMessage: true });
  assert.ok(room(a.id) && room(b.id));
  assert.throws(() => takeAll(db, 'dm2', { shopId: store.id }), /<@dm1> already takes those/);
  takeAll(db, 'dm2', { playerId: db.prepare("SELECT id FROM players WHERE discord_id = '3'").get().id });
  await go(`askform:help:${store.id}`, { user: '3', fields: { text: 'Anyone?' } });
  const c = openChats(db).find((x) => x.player_discord === '3');
  assert.equal(c.dm_id, 'dm2'); // the player's DM goes before the shop's
  assert.ok(c.room_id);
  assert.ok(server.dms.some(([who, m]) => who === 'dm2' && /is yours/.test(m)));
  let v = await dm('staff');
  assert.match(v.text, /General Store: <@dm1>[\s\S]*Cy: <@dm2>/);
  const ids = db.prepare('SELECT id, dm_id FROM chat_defaults').all();
  await assert.rejects(dm('stop', { values: [String(ids.find((x) => x.dm_id === 'dm2').id)] }), /Only <@dm2> or an admin/);
  v = await dm('stop', { values: [String(ids.find((x) => x.dm_id === 'dm1').id)] });
  assert.match(v.text, /no longer takes every request/);
  // another DM takes one over, or gets it
  await dm(`take:${a.id}:dm1`, { user: 'dm2' });
  assert.equal(getChat(db, a.id).dm_id, 'dm2');
  const members = new Map([['2', { roles: { cache: { some: () => false } } }], ['dm3', { roles: { cache: { some: (fn) => fn({ name: 'DM' }) } } }]]);
  await assert.rejects(dm(`hand:${a.id}`, { values: ['2'], members }), /isn't a DM/);
  await dm(`hand:${a.id}`, { values: ['dm3'], members });
  assert.ok(canSee(room(a.id)).includes('dm3'));
});

test('inviting: a DM approves, then the player says yes', async (t) => {
  const { db, server, store, go, dm, room } = setup(t);
  const { id } = askShop(db, '1', store.id, 'help', 'Hello');
  await dm(`take:${id}`);
  await assert.rejects(go(`invite:${id}`, { user: '3', values: ['2'] }), /not in that conversation/);
  await go(`invite:${id}`, { user: '1', values: ['2'], publicMessage: true });
  assert.match(room(id).said.at(-1).content, /<@1> wants to invite <@2>/);
  assert.throws(() => invite(db, id, '1', '2'), /waiting for a DM/);
  await assert.rejects(go(`yes:${id}`, { user: '2' }), /isn't open/);
  await assert.rejects(go(`approve:${id}:2`, { user: '1' }), /Only DMs/);
  await dm(`approve:${id}:2`, { publicMessage: true });
  assert.ok(!canSee(room(id)).includes('2'));
  assert.ok(server.dms.some(([who, m]) => who === '2' && /You're invited/.test(m)));
  let v = await go('open', { user: '2' }); // also there if their DMs are closed
  assert.ok(v.ids.includes(`chat:yes:${id}`));
  v = await go(`yes:${id}`, { user: '2' });
  assert.match(v.text, /You're in/);
  assert.ok(canSee(room(id)).includes('2'));
  // someone who was invited only leaves; the DM can bring them back
  await go(`doneyes:${id}`, { user: '2' });
  assert.equal(getChat(db, id).status, 'open');
  assert.deepEqual(insideIds(db, getChat(db, id)), ['1']);
  await dm(`add:${id}`, { values: ['2'] });
  assert.ok(canSee(room(id)).includes('2'));
  await dm(`remove:${id}`, { values: ['2'] });
  assert.ok(!canSee(room(id)).includes('2'));
  await dm(`add:${id}`, { values: ['3'] });
  assert.ok(!canSee(room(id)).includes('3')); // a DM's invitation needs the player's yes too
  await go(`no:${id}`, { user: '3' });
  assert.throws(() => invite(db, id, '1', 'nobody'), /isn't registered/);
});

test('a letter: written step by step, for several players, and over when the last one is done', async (t) => {
  const { db, server, go, dm, room } = setup(t);
  await assert.rejects(go('letter', { user: '1' }), /Only DMs/);
  await dm('letter');
  await assert.rejects(dm('lto', { values: ['1', 'zed'] }), /<@zed> isn't registered/);
  await dm('lto', { values: ['1', '2'] });
  await dm('ltype', { values: ['moldy'] });
  let v = await dm('ltext');
  assert.match(JSON.stringify(v.modal), /A moldy letter/);
  v = await dm('ltextform', { fields: { title: 'A moldy letter', text: 'Meet me at midnight.\nCome alone.' } });
  assert.ok(v.ids.includes('chat:lsend'));
  v = await dm('lsend');
  assert.match(v.text, /Sent/);
  const { id } = openChats(db)[0];
  assert.deepEqual(canSee(room(id)), ['1', '2', 'bot', 'dm1', 'r-admin', 'r-dm']);
  assert.match(written(room(id).said[0]), /📜 A moldy letter[\s\S]*> Come alone\./);
  assert.ok(server.dms.some(([who, m]) => who === '2' && /has arrived for you/.test(m)));
  playerDone(db, id, '1');
  assert.equal(getChat(db, id).status, 'open');
  playerDone(db, id, '2');
  assert.equal(getChat(db, id).status, 'resolved');
  await dm('staff');
});

test('without permissions nothing is lost, and the channel can be made later', async (t) => {
  const { db, server, store, go, dm, room } = setup(t, { fail: 50013 });
  await go(`askform:help:${store.id}`, { user: '1', fields: { text: 'Hello' } });
  const { id } = openChats(db)[0];
  let v = await dm(`take:${id}`);
  assert.match(v.text, /Manage Channels/);
  assert.ok(v.ids.includes(`chat:make:${id}`));
  assert.ok(!server.dms.some(([who]) => who === '1'));
  server.fail = null;
  v = await dm(`make:${id}`);
  assert.ok(room(id));
  assert.ok(server.dms.some(([who]) => who === '1'));
  // closing one without a channel asks why, and tells the player
  const other = askShop(db, '2', store.id, 'help', 'Hello');
  assert.equal((await dm(`close:${other.id}`)).kind, 'modal');
  await dm(`closeform:${other.id}`, { fields: { why: 'Closed for the feast' } });
  assert.match(server.dms.at(-1)[1], /Closed for the feast/);
  await go('withdraw', { user: '3', values: [String(askShop(db, '3', store.id, 'help', 'Hi').id)] });
  assert.equal(openChats(db).length, 1);
});

test('quiet for 48 hours: the DM is asked; 24 more and the channel goes; writing resets it', async (t) => {
  const { db, server, ctx, store, dm, room } = setup(t);
  const { id } = askShop(db, '1', store.id, 'help', 'Hello');
  await dm(`take:${id}`);
  const start = Date.now();
  const at = async (h) => { const now = new Date(start + h * HOUR); server.now = () => now; await chatTick(server.client, ctx, now); };
  const player = (h) => { room(id).lastMessageId = snowflake(new Date(start + h * HOUR)); };
  const said = () => room(id).said.length;
  let n = said();
  await at(47);
  assert.equal(said(), n);
  player(40); // someone wrote in between: 48 hours from there
  await at(49);
  assert.equal(said(), n);
  await at(89);
  assert.match(room(id).said.at(-1).content, /<@dm1>, nobody has written here for 48 hours/);
  assert.match(server.dms.at(-1)[1], /Nobody has written/);
  n = said();
  await at(90);
  assert.equal(said(), n); // asked once
  player(100);
  await at(114); // 25 hours after the notice, but they wrote
  assert.ok(room(id));
  assert.equal(getChat(db, id).warned_at, null);
  await at(149);
  assert.ok(getChat(db, id).warned_at);
  const roomId = getChat(db, id).room_id;
  await at(172);
  assert.ok(server.channels.has(roomId));
  await at(174);
  assert.ok(!server.channels.has(roomId));
  assert.equal(getChat(db, id).status, 'closed');
  assert.match(server.dms.at(-1)[1], /I deleted the channel/);
});

test('a banned player loses the channel, and one deleted by hand is closed', async (t) => {
  const { db, server, ctx, store, dm, room } = setup(t);
  const { id } = askShop(db, '1', store.id, 'help', 'Hello');
  await dm(`take:${id}`);
  banPlayer(db, '1', 'spam');
  await chatTick(server.client, ctx);
  assert.ok(!canSee(room(id)).includes('1'));
  server.channels.delete(getChat(db, id).room_id);
  await chatTick(server.client, ctx, new Date(Date.now() + 49 * HOUR));
  assert.equal(getChat(db, id).status, 'closed');
  markActive(db, id);
  assert.throws(() => takeChat(db, id, 'dm2'), /over/);
});
