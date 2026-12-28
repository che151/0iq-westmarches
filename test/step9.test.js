// Quests round 2: who manages them, their private channel, rewards and results, classes and levels,
// and secret discoveries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { context, freshDb, press } from './helpers.js';
import { addCharacter, registerPlayer, removeCharacter } from '../src/game/players.js';
import { findItem, getInventory } from '../src/game/inventory.js';
import {
  cancelQuest, createDraft, deny, dueDayReminders, finishQuest, getQuest, levelWarning, markPosted, questList, setAttendance,
  setCoDm, setOpen, setRewards, signUp, signups, updateQuest, withdraw,
} from '../src/game/quests.js';
import { addClass, buildText, deleteClass, listClasses } from '../src/game/classes.js';
import { addClassLevels, clearClasses, levelUp, setLevel, setStartLevel, setSubclass } from '../src/game/classes.js';
import { getStatus, resetAction } from '../src/game/actions.js';
import { gather, listAreas, setAreaLocation } from '../src/game/gather.js';
import { openDiscoveries } from '../src/game/discoveries.js';
import { listLocations, setLocationDm } from '../src/game/world.js';
import { recentLog, undoEntry } from '../src/game/staff.js';
import { archiveRoom, roomTick, syncRoom } from '../src/questRooms.js';
import { questTick } from '../src/questWatch.js';
import * as quest from '../src/commands/quest.js';
import * as character from '../src/commands/character.js';
import * as admin from '../src/commands/admin.js';
import * as gatherCommand from '../src/commands/gather.js';

const DAY = 86400000;
const clock = { timezone: 'Europe/Madrid', resetHour: 7 };

// A server that remembers its channels, who can see them, and what the bot wrote in them.
function fakeClient({ fail = null } = {}) {
  const channels = new Map();
  const dms = [];
  let n = 0;
  const make = async (o) => {
    if (fail) throw Object.assign(new Error('Missing Permissions'), { code: fail });
    const c = { id: `c${++n}`, name: o.name, type: o.type, parent: o.parent ?? null, access: o.permissionOverwrites ?? [], said: [],
      send: async (m) => { c.said.push(m); },
      edit: async (e) => { c.parent = e.parent; c.access = e.permissionOverwrites; },
      delete: async () => { channels.delete(c.id); },
      permissionOverwrites: { set: async (list) => { c.access = list; } } };
    channels.set(c.id, c);
    return c;
  };
  const guild = { id: 'g', scheduledEvents: { fetch: async () => null, create: async () => ({ id: 'e', url: 'u' }) }, channels: { create: make,
    fetch: async (id) => (id ? channels.get(id) ?? Promise.reject(Object.assign(new Error('Unknown Channel'), { code: 10003 }))
      : { find: (fn) => [...channels.values()].find(fn) }) } };
  return { channels, dms, guild, client: { user: { id: 'bot' }, guilds: { fetch: async () => guild },
    channels: { fetch: async () => { throw new Error('not in this test'); } },
    users: { fetch: async (id) => ({ send: async (m) => { dms.push([id, m.content ?? m]); } }) } } };
}
const canSee = (c) => c.access.filter((o) => o.allow?.includes(PermissionFlagsBits.ViewChannel)).map((o) => o.id).sort();
const canTalk = (c) => c.access.filter((o) => o.allow?.includes(PermissionFlagsBits.SendMessages)).map((o) => o.id).sort();

function setup(t, fields = {}) {
  const db = freshDb(t);
  const pcs = {};
  for (const [id, name, pc] of [['1', 'Ana', 'Elra'], ['2', 'Bo', 'Tamm'], ['3', 'Cy', 'Kip']]) {
    registerPlayer(db, { discordId: id, name });
    pcs[id] = addCharacter(db, id, { name: pc });
  }
  const q = createDraft(db, 'owner');
  updateQuest(db, q.id, { title: 'The Drowned Lighthouse', ...fields });
  markPosted(db, q.id, { channelId: 'board', messageId: 'm' });
  const ctx = context(db);
  ctx.config.guildId = 'g';
  return { db, pcs, id: q.id, ctx, join: (who) => signUp(db, q.id, who, pcs[who].id) };
}
const item = (db, name) => findItem(db, name).id;
const bag = (db, who) => { const i = getInventory(db, who); return [i.coins, ...i.items.map((x) => `${x.qty} ${x.name}`)]; };

test('only the owner, co-DMs and admins manage a quest; other DMs look', async (t) => {
  const { db, id, ctx } = setup(t);
  const other = { user: 'other', role: 'DM' };
  let v = await press(quest, ctx, `quest:edit:${id}`, other);
  assert.match(v.text, /A quest by <@owner>/);
  assert.ok(!v.ids.some((x) => /quest:(basics|cancel|played|close)/.test(x)));
  await assert.rejects(press(quest, ctx, `quest:close:${id}`, other), /Only <@owner>, the quest's co-DMs and admins/);
  await assert.rejects(press(quest, ctx, `quest:pk:open:loot:${id}-0-w`, other), /Only <@owner>/);
  await assert.rejects(press(quest, ctx, `quest:edit:${id}`, { user: '1' }), /Only DMs/);
  await assert.rejects(press(quest, ctx, `quest:codmadd:${id}`, { ...other, values: ['other'] }), /Only <@owner>/);
  v = await press(quest, ctx, `quest:codmadd:${id}`, { user: 'owner', role: 'DM', values: ['other'] });
  assert.match(v.text, /Added <@other>/);
  await press(quest, ctx, `quest:close:${id}`, other);
  assert.equal(getQuest(db, id).status, 'closed');
  assert.throws(() => setCoDm(db, id, 'third', true, { me: 'other', admin: false }), /Only the quest's owner/); // a co-DM can't add more
  v = await press(quest, ctx, `quest:edit:${id}`, { user: 'boss', role: 'Admin' });
  assert.ok(v.ids.includes(`quest:cancel:${id}`));
  assert.deepEqual([questList(db, 'other', 'mine').length, questList(db, 'zed', 'mine').length, questList(db, 'zed').length], [1, 0, 1]);
  await press(quest, ctx, 'quest:list:past', other);
});

test('a posted quest gets a private channel that follows the sign-ups', async (t) => {
  const { db, id, ctx, join } = setup(t);
  const f = fakeClient();
  join('1');
  assert.match(await syncRoom(f.client, ctx, id), /Made the quest channel/);
  const room = [...f.channels.values()].find((c) => c.type === ChannelType.GuildText);
  assert.equal(room.name, 'the-drowned-lighthouse');
  assert.equal(f.channels.get(room.parent).name, 'Quests');
  assert.deepEqual(canSee(room), ['1', 'bot', 'owner']);
  assert.ok(room.access.find((o) => o.id === 'g').deny.includes(PermissionFlagsBits.ViewChannel));
  join('2');
  setCoDm(db, id, 'co', true, { me: 'owner' });
  await Promise.all([syncRoom(f.client, ctx, id), syncRoom(f.client, ctx, id)]);
  assert.deepEqual(canSee(room), ['1', '2', 'bot', 'co', 'owner']);
  assert.match(room.said.at(-1).content, /<@2>/);
  assert.doesNotMatch(room.said.at(-1).content, /<@1>/);
  deny(db, id, signups(db, id).find((s) => s.discord_id === '2').player_id);
  removeCharacter(db, '1', 'Elra');
  await roomTick(f.client, ctx); // the minute check notices both
  assert.deepEqual(canSee(room), ['bot', 'co', 'owner']);
  assert.equal([...f.channels.values()].filter((c) => c.type === ChannelType.GuildText).length, 1);
});

test('when it is over the channel is archived read-only, then deleted after the days in the settings', async (t) => {
  const { db, id, ctx, join } = setup(t);
  const f = fakeClient();
  join('1');
  await syncRoom(f.client, ctx, id);
  const room = f.channels.get(getQuest(db, id).room_id);
  cancelQuest(db, id, 'owner', 'Too few players');
  const now = new Date();
  await archiveRoom(f.client, ctx, id, now);
  assert.equal(f.channels.get(room.parent).name, 'Quest archive');
  assert.deepEqual([canSee(room), canTalk(room)], [['1', 'bot', 'owner'], ['bot']]);
  await roomTick(f.client, ctx, new Date(now.getTime() + 9 * DAY));
  assert.ok(f.channels.has(room.id));
  await roomTick(f.client, ctx, new Date(now.getTime() + 11 * DAY));
  assert.ok(!f.channels.has(room.id));
  assert.equal(getQuest(db, id).room_id, null);
});

test('without the permission the quest still works, and the DM is told why there is no channel', async (t) => {
  const { id, ctx } = setup(t);
  const note = await syncRoom(fakeClient({ fail: 50013 }).client, ctx, id);
  assert.match(note, /Manage Channels\*\* and \*\*Manage Roles/);
});

test('24 hours before: one reminder, in the channel, or by DM without one; a new date gets its own', async (t) => {
  const now = Date.now();
  const { db, id, ctx, join } = setup(t, { session_at: new Date(now + 2 * DAY).toISOString() });
  join('1');
  const f = fakeClient();
  assert.equal(dueDayReminders(db, new Date(now)).length, 0);
  updateQuest(db, id, { session_at: new Date(now + DAY / 2).toISOString() });
  await questTick(f.client, ctx);
  await questTick(f.client, ctx);
  assert.deepEqual(f.dms.map(([who]) => who), ['owner', '1']);
  updateQuest(db, id, { session_at: new Date(now + DAY / 3).toISOString() });
  await syncRoom(f.client, ctx, id);
  await questTick(f.client, ctx);
  assert.equal(f.dms.length, 2);
  assert.match(f.channels.get(getQuest(db, id).room_id).said.at(-1).content, /starts <t:\d+:R>[\s\S]*<@1>/);
});

test('played: loot for whoever came, extras, the log can undo it, and nothing changes after', (t) => {
  const { db, id, join } = setup(t);
  for (const who of ['1', '2', '3']) join(who);
  const pid = (who) => signups(db, id).find((s) => s.discord_id === who).player_id;
  deny(db, id, pid('3'));
  setRewards(db, id, null, [[item(db, 'Coins'), 5000], [item(db, 'Potion of Healing'), 1]]);
  setRewards(db, id, pid('1'), [[item(db, 'Ruby'), 1], [item(db, 'Potion of Healing'), 1]]);
  setRewards(db, id, pid('2'), [[item(db, 'Ruby'), 3]]);
  setAttendance(db, id, [pid('1')]);
  const r = finishQuest(db, id, 'owner');
  assert.deepEqual(r.loot.map((l) => l.discord_id), ['1']);
  assert.deepEqual(new Set(bag(db, '1')), new Set([5000, '1 Ruby', '2 Potion of Healing']));
  assert.deepEqual([bag(db, '2'), bag(db, '3')], [[0], [0]]);
  assert.throws(() => finishQuest(db, id, 'owner'), /already played/);
  assert.throws(() => cancelQuest(db, id, 'owner'), /already played/);
  assert.throws(() => join('3'), /already played/);
  assert.throws(() => withdraw(db, id, '1'), /already played/);
  assert.throws(() => setOpen(db, id, true), /is over/);
  assert.throws(() => updateQuest(db, id, { title: 'x' }), /is over/);
  removeCharacter(db, '1', 'Elra'); // the record of who played stays
  assert.equal(signups(db, id).find((s) => s.discord_id === '1').attended, 1);
  const e = recentLog(db).rows.find((x) => x.action === 'quest loot');
  undoEntry(db, e.id, { actorId: 'owner' });
  assert.deepEqual(bag(db, '1'), [0]);
});

test('played, from the buttons: rewards, attendance, outcome, finish', async (t) => {
  const { db, id, ctx, join } = setup(t);
  join('1'); join('2');
  const f = fakeClient();
  const dm = { user: 'owner', role: 'DM', client: f.client, guild: f.guild };
  await syncRoom(f.client, ctx, id);
  const coin = { fields: { amount: '30 gp' } };
  await press(quest, ctx, `quest:rewards:${id}`, dm);
  await press(quest, ctx, `quest:pk:goldform:loot:${id}-0-w`, { ...dm, ...coin });
  let v = await press(quest, ctx, `quest:pk:go:loot:${id}-0-w`, dm);
  assert.match(v.text, /Planned rewards for each player:\*\* 30 gp/);
  const pub = JSON.stringify(quest.publicView(db, getQuest(db, id)).components.map((c) => c.toJSON()));
  assert.doesNotMatch(pub, /30 gp/); // players don't see the plan
  await press(quest, ctx, `quest:played:${id}`, dm);
  const bo = signups(db, id).find((s) => s.discord_id === '2').player_id;
  const ruby = item(db, 'Ruby');
  await press(quest, ctx, `quest:extra:${id}`, { ...dm, values: [String(bo)] });
  await press(quest, ctx, `quest:pk:qty:loot:${id}-${bo}-p:${ruby}`, { ...dm, fields: { [`q${ruby}`]: '2' } });
  v = await press(quest, ctx, `quest:pk:go:loot:${id}-${bo}-p`, dm);
  assert.match(v.text, /Elra\*\* <@1>: 30 gp\n• \*\*Tamm\*\* <@2>: 30 gp, 2 Ruby/);
  await press(quest, ctx, `quest:came:${id}`, { ...dm, values: [String(bo)] });
  v = await press(quest, ctx, `quest:outcomeform:${id}:p`, { ...dm, fields: { outcome: 'The light shines again.' } });
  assert.match(v.text, /The light shines again/);
  v = await press(quest, ctx, `quest:finish:${id}`, dm);
  assert.match(v.text, /The loot was given[\s\S]*Played[\s\S]*Tamm[\s\S]*everyone got 30 gp; Tamm got 2 Ruby[\s\S]*The light shines again/);
  assert.match(ctx.posts.at(-1).content, /was played!\nThe light shines again/);
  assert.deepEqual([bag(db, '1'), bag(db, '2')], [[0], [3000, '2 Ruby']]);
  const room = f.channels.get(getQuest(db, id).room_id);
  assert.match(room.said.map((m) => m.content).join('\n'), /thanks for playing[\s\S]*read-only now/);
  await press(quest, ctx, `quest:dm:${id}`, dm);
});

test('cancelling tells the players why and shows it on the quest', async (t) => {
  const { db, id, ctx, join } = setup(t);
  join('1');
  const f = fakeClient();
  const v = await press(quest, ctx, `quest:cancelform:${id}`, { user: 'owner', role: 'DM', client: f.client, guild: f.guild, fields: { reason: 'Storm' } });
  assert.match(v.text, /Cancelled\*\*: Storm/);
  assert.deepEqual(f.dms, [['1', '🚫 The quest **The Drowned Lighthouse** was cancelled: Storm']]);
  assert.equal(getQuest(db, id).ended, 'cancelled');
});

test('classes, subclasses and levels, and the warning outside a quest\'s levels', async (t) => {
  const { db, id, ctx, pcs } = setup(t, { min_level: 3, max_level: 5 });
  const wizard = listClasses(db).find((c) => c.name === 'Wizard');
  const evoker = listClasses(db, wizard.id).find((c) => c.name === 'Evoker');
  for (const c of listClasses(db)) assert.ok(listClasses(db, c.id).length <= 25 && listClasses(db, c.id).length > 0);
  const pc = pcs[1].id;
  assert.throws(() => setSubclass(db, '1', pc, evoker.id), /isn't from one of this PC's classes/);
  assert.throws(() => addClassLevels(db, '1', pc, wizard.id), /already in a class/); // no level yet
  assert.throws(() => setStartLevel(db, '1', pc, 21), /1 to 20/);
  assert.throws(() => setStartLevel(db, '2', pc, 3), /doesn't exist/);
  setStartLevel(db, '1', pc, 2);
  assert.throws(() => setStartLevel(db, '1', pc, 3), /Only a DM/);
  addClassLevels(db, '1', pc, wizard.id, 2);
  assert.equal(buildText(setSubclass(db, '1', pc, evoker.id)), 'level 2 Wizard (Evoker)');
  const q = getQuest(db, id);
  assert.match(levelWarning(q, 2), /level 2, and this quest is for level 3–5/);
  assert.equal(levelWarning(q, 5), null);
  assert.match(levelWarning(q, null), /no level set/);
  let v = await press(quest, ctx, `quest:pick:${id}`, { user: '1', values: [String(pcs[1].id)] });
  assert.match(v.text, /You're in![\s\S]*⚠️ \*\*Elra\*\* has level 2/);
  v = await press(quest, ctx, `quest:dm:${id}`, { user: 'x', role: 'DM' });
  assert.match(v.text, /level 2 Wizard \(Evoker\) · ⚠️ level/);
  v = await press(character, ctx, `character:redo:${pc}`, { user: '1' });
  assert.match(v.text, /2 levels to put in a class/);
  v = await press(character, ctx, `character:class:${pc}`, { user: '1', values: [String(wizard.id)] });
  assert.equal(v.kind, 'modal'); // how many of the two
  await press(character, ctx, `character:classform:${pc}:${wizard.id}`, { user: '1', fields: { levels: '1' } });
  v = await press(character, ctx, `character:class:${pc}`, { user: '1', values: [String(listClasses(db)[0].id)] });
  assert.match(v.text, /Level 2: Artificer 1 \/ Wizard 1\*\*/);
  assert.ok(!v.ids.some((x) => x.startsWith('character:class:') || x.startsWith('character:level')));
  await press(admin, ctx, 'admin:c:home', { role: 'Admin' });
  v = await press(admin, ctx, `admin:c:newform:${wizard.id}`, { role: 'Admin', fields: { name: 'Hedge Mage' } });
  assert.match(v.text, /Added \*\*Hedge Mage/);
  assert.throws(() => addClass(db, 'evoker', wizard.id), /already there/);
  assert.throws(() => deleteClass(db, wizard.id), /subclasses/);
  assert.throws(() => deleteClass(db, evoker.id) && deleteClass(db, listClasses(db)[0].id), /subclasses|PC/);
});

test('a secret discovery goes to the DM of that place, and any DM resolves it once', async (t) => {
  const { db, ctx } = setup(t);
  const area = listAreas(db, { activity: 'mining' })[0];
  const drakmora = listLocations(db).find((l) => l.name === 'Drakmora');
  setAreaLocation(db, area.id, drakmora.id);
  setLocationDm(db, drakmora.id, 'drakdm');
  const random = Math.random;
  Math.random = () => 0.999;
  let v;
  try { v = await press(gatherCommand, ctx, `gather:at:${area.id}`, { user: '1' }); } finally { Math.random = random; }
  assert.match(v.text, /Secret discovery/);
  assert.deepEqual(v.sent.map(([who]) => who), ['drakdm']);
  assert.equal(ctx.posts.length, 0);
  const [d] = openDiscoveries(db);
  assert.equal(d.dm, 'drakdm');
  const dm = { user: 'anydm', role: 'DM' };
  await assert.rejects(press(admin, ctx, 'admin:d:home', { user: '1' }), /Only DMs/);
  await press(admin, ctx, 'admin:d:home', dm);
  await press(admin, ctx, 'admin:d:pick', { ...dm, values: [String(d.id)] });
  const dmCommand = await import('../src/commands/dm.js');
  const ruby = item(db, 'Ruby');
  await press(dmCommand, ctx, `dm:pk:open:found:${d.id}`, dm);
  await press(dmCommand, ctx, `dm:pk:qty:found:${d.id}:${ruby}`, { ...dm, fields: { [`q${ruby}`]: '1' } });
  assert.equal((await press(dmCommand, ctx, `dm:pk:go:found:${d.id}`, dm)).kind, 'modal');
  v = await press(dmCommand, ctx, `dm:pk:goform:found:${d.id}`, { ...dm, fields: { reason: 'An old chest.' } });
  assert.match(v.text, /Nothing waiting[\s\S]*1 Ruby: An old chest/);
  assert.match(v.sent[0][1], /An old chest\.\nYou got \*\*1 Ruby\*\*/);
  assert.deepEqual(bag(db, '1'), [0, '1 Ruby']);
  await assert.rejects(press(admin, ctx, `admin:d:tellform:${d.id}`, { ...dm, fields: { text: 'again' } }), /already resolved/);
});

test('undoing the action takes an open discovery off the list', (t) => {
  const { db } = setup(t);
  gather(db, '2', 'forage', { ...clock, roll: () => 100 });
  assert.equal(openDiscoveries(db).length, 1);
  resetAction(db, '2', clock);
  assert.equal(openDiscoveries(db).length, 0);
  assert.ok(getStatus(db, '2', clock).canAct);
});
