import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';
import {
  addCharacter, listCharacters, registerPlayer, removeCharacter, requirePlayer, updateCharacterSheet,
} from '../src/game/players.js';

test('register once, not twice', (t) => {
  const db = freshDb(t);
  const p = registerPlayer(db, { discordId: '111', name: 'Ana' });
  assert.equal(p.name, 'Ana');
  assert.throws(() => registerPlayer(db, { discordId: '111', name: 'Ana' }), /already registered/);
});

test('unregistered players get told to /register', (t) => {
  const db = freshDb(t);
  assert.throws(() => requirePlayer(db, '999'), /\/register/);
  assert.throws(() => addCharacter(db, '999', { name: 'Bob' }), /\/register/);
});

test('characters: add, no duplicates, sheet link, remove', (t) => {
  const db = freshDb(t);
  const p = registerPlayer(db, { discordId: '111', name: 'Ana' });
  addCharacter(db, '111', { name: 'Thorin', sheetUrl: 'https://app.roll20.net/character/123' });
  addCharacter(db, '111', { name: 'Elra' });
  assert.throws(() => addCharacter(db, '111', { name: 'thorin' }), /already have/);
  assert.throws(() => addCharacter(db, '111', { name: 'Zed', sheetUrl: 'not a link' }), /https/);
  assert.deepEqual(listCharacters(db, p.id).map((c) => c.name), ['Elra', 'Thorin']);
  updateCharacterSheet(db, '111', { name: 'elra', sheetUrl: 'https://www.dndbeyond.com/characters/1' });
  assert.match(listCharacters(db, p.id)[0].sheet_url, /dndbeyond/);
  removeCharacter(db, '111', 'THORIN');
  assert.deepEqual(listCharacters(db, p.id).map((c) => c.name), ['Elra']);
});
