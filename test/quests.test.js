import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';
import { addCharacter, registerPlayer } from '../src/game/players.js';
import {
  allow, createDraft, deleteDraft, deny, formatRange, markPosted, parseRange, parseSessionTime, setOpen, signUp,
  clearSession, setSessionPart, signups, updateQuest, updateQuestDetails, withdraw,
} from '../src/game/quests.js';

function setup(t) {
  const db = freshDb(t);
  registerPlayer(db, { discordId: '1', name: 'Ana' });
  registerPlayer(db, { discordId: '2', name: 'Bo' });
  const elra = addCharacter(db, '1', { name: 'Elra' });
  const kip = addCharacter(db, '1', { name: 'Kip' });
  const tamm = addCharacter(db, '2', { name: 'Tamm' });
  return { db, elra, kip, tamm };
}

test('ranges and session times', () => {
  assert.deepEqual(parseRange('3-5', 'players'), [3, 5]);
  assert.deepEqual(parseRange('3 – 5', 'players'), [3, 5]);
  assert.deepEqual(parseRange('4', 'players'), [4, 4]);
  assert.deepEqual(parseRange('3+', 'players'), [3, null]);
  assert.deepEqual(parseRange('', 'players'), [null, null]);
  assert.throws(() => parseRange('5-3', 'players'), /low to high/);
  assert.throws(() => parseRange('lots', 'level'), /level like/);
  assert.deepEqual([formatRange(3, 5), formatRange(4, 4), formatRange(3, null), formatRange(null, null)], ['3–5', '4', '3+', null]);
  // 19:00 in Madrid in winter is 18:00 UTC, in summer 17:00 UTC
  assert.equal(parseSessionTime('2026-12-20 19:00', 'Europe/Madrid'), '2026-12-20T18:00:00.000Z');
  assert.equal(parseSessionTime('20/7/2027 19:00', 'Europe/Madrid'), '2027-07-20T17:00:00.000Z');
  // no year and already past: next year
  assert.equal(parseSessionTime('1/2 10:30', 'Europe/Madrid', new Date('2026-12-16T12:00:00Z')), '2027-02-01T09:30:00.000Z');
  assert.throws(() => parseSessionTime('next friday', 'Europe/Madrid'), /like `20\/12 19:00`/);
  assert.throws(() => parseSessionTime('32/12 19:00', 'Europe/Madrid'), /isn't a real date/);
});

test('date picker: pick in your own time zone, stored as the real moment', (t) => {
  const { db } = setup(t);
  const q = createDraft(db, '9');
  const now = new Date('2026-12-16T12:00:00Z');
  // a DM in Argentina (UTC-3) picks 20 Dec at 19:00 their time
  setSessionPart(db, q.id, 'timezone', 'America/Argentina/Buenos_Aires', 'Europe/Madrid', now);
  let r = setSessionPart(db, q.id, 'date', '2026-12-20', 'Europe/Madrid', now);
  assert.equal(r.session_at, '2026-12-20T22:00:00.000Z'); // starts at 19:00
  r = setSessionPart(db, q.id, 'hour', '21', 'Europe/Madrid', now);
  r = setSessionPart(db, q.id, 'minute', '30', 'Europe/Madrid', now);
  assert.equal(r.session_at, '2026-12-21T00:30:00.000Z');
  // switching the zone keeps the wall-clock time: 21:30 in Madrid
  r = setSessionPart(db, q.id, 'timezone', 'Europe/Madrid', 'Europe/Madrid', now);
  assert.equal(r.session_at, '2026-12-20T20:30:00.000Z');
  assert.throws(() => setSessionPart(db, q.id, 'timezone', 'Mars/Olympus', 'Europe/Madrid'), /Unknown time zone/);
  assert.equal(clearSession(db, q.id).session_at, null);
  // the next quest starts in the zone this DM used last
  assert.equal(createDraft(db, '9').timezone, 'Europe/Madrid');
  assert.equal(createDraft(db, '8').timezone, null);
});

test('a DM writes a draft and posts it', (t) => {
  const { db } = setup(t);
  const q = createDraft(db, '9');
  assert.throws(() => markPosted(db, q.id, { channelId: 'c', messageId: 'm' }), /title first/);
  updateQuest(db, q.id, { title: 'The Drowned Lighthouse', type: 'Exploration', giver: '  ' });
  updateQuestDetails(db, q.id, { players: '3-5', level: '2-3', when: '', reward: '' }, 'Europe/Madrid');
  assert.throws(() => updateQuestDetails(db, q.id, { level: '0-25' }, 'Europe/Madrid'), /1 to 20/);
  const posted = markPosted(db, q.id, { channelId: 'c', messageId: 'm' });
  assert.deepEqual([posted.status, posted.giver, posted.min_players, posted.max_level], ['open', null, 3, 3]);
  assert.throws(() => deleteDraft(db, q.id), /Only drafts/);
});

test('sign up with a PC, switch, withdraw; declined players stay out', (t) => {
  const { db, elra, kip, tamm } = setup(t);
  const q = createDraft(db, '9');
  updateQuest(db, q.id, { title: 'Q' });
  assert.throws(() => signUp(db, q.id, '1', elra.id), /closed/); // still a draft
  markPosted(db, q.id, { channelId: 'c', messageId: 'm' });
  assert.throws(() => signUp(db, q.id, '1', tamm.id), /isn't one of your PCs/);
  assert.equal(signUp(db, q.id, '1', elra.id).changed, false);
  assert.equal(signUp(db, q.id, '1', kip.id).changed, true);
  signUp(db, q.id, '2', tamm.id);
  assert.deepEqual(signups(db, q.id).map((s) => [s.player_name, s.character_name]), [['Ana', 'Kip'], ['Bo', 'Tamm']]);

  withdraw(db, q.id, '1');
  assert.throws(() => withdraw(db, q.id, '1'), /not signed up/);
  deny(db, q.id, signups(db, q.id)[0].player_id);
  assert.throws(() => signUp(db, q.id, '2', tamm.id), /declined/);
  allow(db, q.id, signups(db, q.id)[0].player_id);
  signUp(db, q.id, '2', tamm.id);

  setOpen(db, q.id, false);
  assert.throws(() => signUp(db, q.id, '1', elra.id), /closed/);
});
