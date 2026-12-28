// Multiclassing and level ups: by a DM, and for everyone who came to a quest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { context, freshDb, press } from './helpers.js';
import { addCharacter, listCharacters, registerPlayer } from '../src/game/players.js';
import { addClassLevels, buildText, clearClasses, deleteClass, levelUp, listClasses, setLevel, setStartLevel } from '../src/game/classes.js';
import { createDraft, finishQuest, getQuest, markPosted, setAttendance, setLevelUp, signUp, updateQuest } from '../src/game/quests.js';
import { recentLog, undoEntry } from '../src/game/staff.js';
import * as character from '../src/commands/character.js';
import * as dm from '../src/commands/dm.js';
import * as quest from '../src/commands/quest.js';

function setup(t) {
  const db = freshDb(t);
  const pcs = {};
  for (const [id, name, pc] of [['1', 'Ana', 'Elra'], ['2', 'Bo', 'Tamm'], ['3', 'Cy', 'Kip']]) {
    registerPlayer(db, { discordId: id, name });
    pcs[id] = addCharacter(db, id, { name: pc }).id;
  }
  const cls = (name) => listClasses(db).find((c) => c.name === name).id;
  const build = (who) => buildText(listCharacters(db, db.prepare('SELECT id FROM players WHERE discord_id = ?').get(who).id)[0]);
  return { db, pcs, cls, build, ctx: context(db) };
}

test('several classes, new levels go where the player says, and a DM can correct the level', (t) => {
  const { db, pcs, cls, build } = setup(t);
  setStartLevel(db, '1', pcs[1], 5);
  addClassLevels(db, '1', pcs[1], cls('Fighter'), 3);
  assert.equal(build('1'), 'level 5: Fighter 3 (+2 to pick)');
  assert.throws(() => addClassLevels(db, '1', pcs[1], cls('Wizard'), 3), /2 levels left/);
  addClassLevels(db, '1', pcs[1], cls('Wizard'), 2);
  assert.equal(build('1'), 'level 5: Fighter 3 / Wizard 2');
  levelUp(db, pcs[1], 'dm');
  assert.equal(build('1'), 'level 6: Fighter 3 / Wizard 2 (+1 to pick)');
  addClassLevels(db, '1', pcs[1], cls('Wizard'));
  assert.equal(build('1'), 'level 6: Fighter 3 / Wizard 3');
  // undoing it takes the level off the class added last
  undoEntry(db, recentLog(db, {}).rows.find((e) => e.action === 'level up').id, { actorId: 'dm' });
  assert.equal(build('1'), 'level 5: Fighter 3 / Wizard 2');
  setLevel(db, pcs[1], 2, 'dm');
  assert.equal(build('1'), 'level 2 Fighter');
  assert.throws(() => deleteClass(db, cls('Fighter')), /subclasses/);
  clearClasses(db, '1', pcs[1]);
  assert.equal(build('1'), 'level 2');
  assert.throws(() => levelUp(db, pcs[2], 'dm'), /no level yet/);
  setLevel(db, pcs[2], 20, 'dm');
  assert.throws(() => levelUp(db, pcs[2], 'dm'), /already level 20/);
  assert.throws(() => setLevel(db, pcs[2], '', 'dm'), /1 to 20/);
});

test('the screens: the starting level once, and level up from the DM card with a message', async (t) => {
  const { db, pcs, cls, build, ctx } = setup(t);
  const me = { user: '1' };
  let v = await press(character, ctx, `character:level:${pcs[1]}`, { ...me, values: ['3'] });
  assert.match(v.text, /Is Elra level 3\?/);
  assert.equal(build('1'), null);
  v = await press(character, ctx, `character:levelyes:${pcs[1]}:3`, me);
  assert.match(v.text, /3 levels to put in a class/);
  await assert.rejects(press(character, ctx, `character:levelyes:${pcs[1]}:9`, me), /Only a DM/);
  await press(character, ctx, `character:classform:${pcs[1]}:${cls('Bard')}`, { ...me, fields: { levels: '3' } });
  const staff = { user: 'x', role: 'DM' };
  await assert.rejects(press(dm, ctx, `dm:pcup:1:${pcs[1]}`, me), /Only DMs/);
  v = await press(dm, ctx, 'dm:pc:1', { ...staff, values: [String(pcs[1])] });
  assert.match(v.text, /level 3 Bard/);
  assert.ok(!v.ids.some((x) => /pcban|pcdel/.test(x))); // those are for admins
  await assert.rejects(press(dm, ctx, `dm:pcdel:1:${pcs[1]}`, staff), /Only admins/);
  v = await press(dm, ctx, `dm:pcup:1:${pcs[1]}`, staff);
  assert.match(v.text, /Now level 4/);
  assert.deepEqual(v.sent[0][0], '1');
  assert.match(v.sent[0][1], /\*\*Elra\*\* leveled up: now \*\*level 4\*\*! Remember to update the character sheet/);
  v = await press(character, ctx, `character:openpc:${pcs[1]}`, me);
  assert.match(v.text, /1 level to put in a class/);
  v = await press(dm, ctx, `dm:pcsetform:1:${pcs[1]}`, { ...staff, fields: { level: '7' } });
  assert.match(v.sent[0][1], /level 7\*\* \(it was 4\)/);
  v = await press(dm, ctx, 'dm:pc:1', { ...staff, role: 'Admin', values: [String(pcs[1])] });
  assert.ok(v.ids.includes(`dm:pcdel:1:${pcs[1]}`));

  // the command: one PC goes straight up, several ask which
  const run = async (who) => {
    let text = '';
    await dm.execute({ user: { id: 'x' }, member: { permissions: { has: () => false }, roles: { cache: { some: (fn) => fn({ name: 'DM' }) } } },
      options: { getSubcommandGroup: () => null, getSubcommand: () => 'level-up', getUser: () => ({ id: who }), getString: () => null },
      client: { users: { fetch: async () => ({ send: async () => {} }) } },
      reply: async (r) => { text = JSON.stringify(r.components.map((c) => c.toJSON())); } }, ctx);
    return text;
  };
  assert.match(await run('1'), /Now level 8/);
  assert.match(await run('2'), /Level up which PC/); // no level yet
  addCharacter(db, '1', { name: 'Second' });
  assert.match(await run('1'), /Level up which PC/);
});

test('finishing a quest can level up everyone who came', async (t) => {
  const { db, pcs, build, ctx } = setup(t);
  for (const [who, level] of [['1', 3], ['2', 3]]) setStartLevel(db, who, pcs[who], level);
  const q = createDraft(db, 'owner');
  updateQuest(db, q.id, { title: 'The Drowned Lighthouse' });
  markPosted(db, q.id, { channelId: 'board', messageId: 'm' });
  for (const who of ['1', '2', '3']) signUp(db, q.id, who, pcs[who]);
  const ids = Object.fromEntries(db.prepare('SELECT discord_id, id FROM players').all().map((p) => [p.discord_id, p.id]));
  setAttendance(db, q.id, [ids[1], ids[3]]);
  const owner = { user: 'owner', role: 'DM' };
  await assert.rejects(press(quest, ctx, `quest:levelup:${q.id}:1`, { user: 'other', role: 'DM' }), /Only <@owner>/);
  let v = await press(quest, ctx, `quest:levelup:${q.id}:1`, owner);
  assert.match(v.text, /goes up a level: \*\*Elra\*\*, \*\*Kip\*\*/);
  v = await press(quest, ctx, `quest:levelup:${q.id}:0`, owner);
  assert.doesNotMatch(v.text, /goes up a level/);
  await press(quest, ctx, `quest:levelup:${q.id}:1`, owner);
  v = await press(quest, ctx, `quest:finish:${q.id}`, owner);
  assert.match(v.text, /\*\*Elra\*\* is level 4[\s\S]*No level up for \*\*Kip\*\*: no level set/);
  assert.deepEqual([build('1'), build('2'), build('3')], ['level 4', 'level 3', null]);
  assert.ok(v.sent.some(([who, m]) => who === '1' && /leveled up after \*\*The Drowned Lighthouse\*\*/.test(m)));
  assert.equal(getQuest(db, q.id).ended, 'played');

  const other = createDraft(db, 'owner');
  updateQuest(db, other.id, { title: 'No level' });
  markPosted(db, other.id, { channelId: 'board', messageId: 'm2' });
  signUp(db, other.id, '1', pcs[1]);
  assert.deepEqual(finishQuest(db, other.id, 'owner').leveled, []);
  assert.throws(() => setLevelUp(db, other.id, true), /already played/);
});
