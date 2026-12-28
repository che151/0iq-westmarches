import { GameError, NotRegisteredError } from './errors.js';

export function getPlayer(db, discordId) {
  return db.prepare('SELECT * FROM players WHERE discord_id = ?').get(discordId) ?? null;
}

export function requirePlayer(db, discordId, who = 'You') {
  const player = getPlayer(db, discordId);
  if (!player) {
    if (who === 'You') throw new NotRegisteredError();
    throw new GameError(`${who} isn't registered yet.`);
  }
  return player;
}

export function registerPlayer(db, { discordId, name }) {
  if (getPlayer(db, discordId)) throw new GameError("You're already registered.");
  db.prepare('INSERT INTO players (discord_id, name, last_active_at) VALUES (?, ?, ?)')
    .run(discordId, name, new Date().toISOString());
  return getPlayer(db, discordId);
}

function checkSheetUrl(url) {
  if (!url) return null;
  let parsed;
  try { parsed = new URL(url); } catch { parsed = null; }
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
    throw new GameError('The sheet link must be a full web address starting with https://');
  }
  return parsed.toString();
}

// The classes of the PC `c` in a query: "Fighter (Champion) 3 / Wizard 2", how many, and the levels in them.
// buildText (classes.js) makes the text people read out of them.
export const BUILD = `(SELECT group_concat(t, ' / ') FROM (SELECT k.name || ifnull(' (' || b.name || ')', '') || ' ' || cc.level AS t
    FROM character_classes cc JOIN classes k ON k.id = cc.class_id LEFT JOIN classes b ON b.id = cc.subclass_id
    WHERE cc.character_id = c.id ORDER BY cc.level DESC, k.name)) AS build,
  (SELECT count(*) FROM character_classes cc WHERE cc.character_id = c.id) AS class_count,
  (SELECT ifnull(sum(cc.level), 0) FROM character_classes cc WHERE cc.character_id = c.id) AS assigned`;

export function listCharacters(db, playerId) {
  return db.prepare(`SELECT c.*, ${BUILD} FROM characters c
    WHERE c.player_id = ? ORDER BY c.name`).all(playerId);
}

function findCharacter(db, playerId, name) {
  return db.prepare('SELECT * FROM characters WHERE player_id = ? AND lower(name) = lower(?)')
    .get(playerId, name.trim());
}

export function addCharacter(db, discordId, { name, sheetUrl }) {
  const player = requirePlayer(db, discordId);
  const clean = name.trim();
  if (!clean) throw new GameError('Your character needs a name.');
  if (findCharacter(db, player.id, clean)) throw new GameError(`You already have a character called ${clean}.`);
  const url = checkSheetUrl(sheetUrl);
  db.prepare('INSERT INTO characters (player_id, name, sheet_url) VALUES (?, ?, ?)').run(player.id, clean, url);
  return findCharacter(db, player.id, clean);
}

export function updateCharacterSheet(db, discordId, { name, sheetUrl }) {
  const player = requirePlayer(db, discordId);
  const character = findCharacter(db, player.id, name);
  if (!character) throw new GameError(`You don't have a character called ${name}.`);
  db.prepare('UPDATE characters SET sheet_url = ? WHERE id = ?').run(checkSheetUrl(sheetUrl), character.id);
  return findCharacter(db, player.id, name);
}

// A deleted PC leaves the quests that are still on; the ones they played stay in the records.
export const LEAVE_QUESTS = `DELETE FROM quest_signups WHERE character_id = ?
  AND quest_id IN (SELECT id FROM quests WHERE ended IS NULL)`;

export function removeCharacter(db, discordId, name) {
  const player = requirePlayer(db, discordId);
  const character = findCharacter(db, player.id, name);
  if (!character) throw new GameError(`You don't have a character called ${name}.`);
  if (character.banned_at) throw new GameError(`**${character.name}** is banned. Only an admin can remove them.`);
  db.prepare(LEAVE_QUESTS).run(character.id);
  db.prepare('DELETE FROM characters WHERE id = ?').run(character.id);
  return character;
}

// A banned player can't use the player commands (checked once in src/index.js).
export function isBanned(db, discordId) {
  return Boolean(getPlayer(db, discordId)?.banned_at);
}

// Any command or button counts as activity (for the vote threshold). Using the bot also proves
// they're in the server, so someone who left and came back counts again.
export function touchPlayer(db, discordId, now = new Date()) {
  db.prepare('UPDATE players SET last_active_at = ?, left_at = NULL WHERE discord_id = ?').run(now.toISOString(), discordId);
}

// They left the Discord server: they stop counting as a voter and their PCs show as disabled.
// Their items stay, in case they come back.
export function markLeft(db, discordId, now = new Date()) {
  return db.prepare('UPDATE players SET left_at = ? WHERE discord_id = ? AND left_at IS NULL')
    .run(now.toISOString(), discordId).changes > 0;
}
