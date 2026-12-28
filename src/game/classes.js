// Character classes and subclasses (one table: a subclass has its class as parent), and a PC's level and classes.
// A PC has one total level and can have several classes; how many levels are in each is on the character sheet.
// The player sets the level once, when they add the PC; after that only DMs change it.
import { GameError } from './errors.js';
import { getCharacter, logAction } from './staff.js';
import { listCharacters, requirePlayer } from './players.js';
import { transaction } from '../db/index.js';

export const MAX_LEVEL = 20;
export const MAX_CLASSES = 5;

export const listClasses = (db, parentId = null) => db.prepare('SELECT * FROM classes WHERE parent_id IS ? ORDER BY name')
  .all(parentId == null ? null : Number(parentId)).map((c) => ({ ...c }));

export function getClass(db, id) {
  const c = db.prepare('SELECT * FROM classes WHERE id = ?').get(Number(id));
  if (!c) throw new GameError('That class no longer exists.');
  return { ...c };
}

// A new class, or a subclass of `parentId`. Dropdowns hold 25, so that's the most there can be of each.
export function addClass(db, name, parentId = null) {
  const n = String(name ?? '').trim().slice(0, 60);
  if (!n) throw new GameError('It needs a name.');
  if (parentId != null && getClass(db, parentId).parent_id != null) throw new GameError("A subclass can't have subclasses.");
  const there = listClasses(db, parentId);
  if (there.some((c) => c.name.toLowerCase() === n.toLowerCase())) throw new GameError(`"${n}" is already there.`);
  if (there.length >= 25) throw new GameError('There can be at most 25.');
  return getClass(db, db.prepare('INSERT INTO classes (name, parent_id) VALUES (?, ?)').run(n, parentId == null ? null : Number(parentId)).lastInsertRowid);
}

// Only one nobody uses.
export function deleteClass(db, id) {
  const c = getClass(db, id);
  if (listClasses(db, c.id).length) throw new GameError(`Delete the subclasses of **${c.name}** first.`);
  const n = db.prepare('SELECT count(DISTINCT character_id) AS n FROM character_classes WHERE class_id = ? OR subclass_id = ?').get(c.id, c.id).n;
  if (n) throw new GameError(`${n} PC${n === 1 ? ' is' : 's are'} a **${c.name}**.`);
  db.prepare('DELETE FROM classes WHERE id = ?').run(c.id);
  return c;
}

export function getMyCharacter(db, discordId, id) {
  const c = listCharacters(db, requirePlayer(db, discordId).id).find((x) => x.id === Number(id));
  if (!c) throw new GameError("That PC doesn't exist any more.");
  return c;
}

// A PC's classes, in the order they were picked: [{ class_id, name, subclass_id, subclass_name }].
export const classesOf = (db, id) => db.prepare(`SELECT cc.*, k.name, b.name AS subclass_name FROM character_classes cc
  JOIN classes k ON k.id = cc.class_id LEFT JOIN classes b ON b.id = cc.subclass_id
  WHERE cc.character_id = ? ORDER BY cc.rowid`).all(Number(id)).map((r) => ({ ...r }));

function readLevel(level) {
  const n = Number(String(level).trim() || NaN);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LEVEL) throw new GameError(`Levels go from 1 to ${MAX_LEVEL}.`);
  return n;
}

// ---- the player ------------------------------------------------------------------------

// The level a PC starts with. Only once.
export function setStartLevel(db, discordId, id, level) {
  const c = getMyCharacter(db, discordId, id);
  if (c.level != null) throw new GameError(`**${c.name}** is already level ${c.level}. Only a DM can change it now.`);
  db.prepare('UPDATE characters SET level = ? WHERE id = ?').run(readLevel(level), c.id);
  return getMyCharacter(db, discordId, id);
}

// The PC's classes, all of them at once. The ones it already had keep their subclass.
export function setClasses(db, discordId, id, classIds) {
  return transaction(db, () => {
    const c = getMyCharacter(db, discordId, id);
    const ids = [...new Set(classIds.map(Number))];
    if (ids.length > MAX_CLASSES) throw new GameError(`A PC can have at most ${MAX_CLASSES} classes.`);
    for (const k of classesOf(db, c.id)) if (!ids.includes(k.class_id)) db.prepare('DELETE FROM character_classes WHERE character_id = ? AND class_id = ?').run(c.id, k.class_id);
    for (const k of ids) {
      if (getClass(db, k).parent_id != null) throw new GameError('That is a subclass.');
      db.prepare('INSERT OR IGNORE INTO character_classes (character_id, class_id) VALUES (?, ?)').run(c.id, k);
    }
    return getMyCharacter(db, discordId, id);
  });
}

export function setSubclass(db, discordId, id, subclassId) {
  const c = getMyCharacter(db, discordId, id);
  const s = getClass(db, subclassId);
  const done = s.parent_id != null && db.prepare('UPDATE character_classes SET subclass_id = ? WHERE character_id = ? AND class_id = ?').run(s.id, c.id, s.parent_id).changes;
  if (!done) throw new GameError("That subclass isn't from one of this PC's classes.");
  return getMyCharacter(db, discordId, id);
}

// ---- DMs -------------------------------------------------------------------------------

export function changeLevel(db, id, level) {
  const c = getCharacter(db, id);
  db.prepare('UPDATE characters SET level = ? WHERE id = ?').run(readLevel(level), c.id);
  return { ...getCharacter(db, c.id), old: c.level };
}

// A DM corrects a PC's level, up or down.
export function setLevel(db, id, level, actorId) {
  const c = changeLevel(db, id, level);
  logAction(db, actorId, 'level set', { target: c.discord_id, details: `${c.name}: level ${c.old ?? 'not set'} → ${c.level}`,
    undo: c.old == null || c.old === c.level ? null : { type: 'level', pc: c.id, by: c.level - c.old } });
  return c;
}

// One level more. `why`: e.g. the quest.
export function levelUp(db, id, actorId, why = null) {
  return transaction(db, () => {
    const was = getCharacter(db, id);
    if (was.level == null) throw new GameError(`**${was.name}** has no level yet. Set it first.`);
    if (was.level >= MAX_LEVEL) throw new GameError(`**${was.name}** is already level ${MAX_LEVEL}.`);
    const c = changeLevel(db, id, was.level + 1);
    logAction(db, actorId, 'level up', { target: c.discord_id, details: `${c.name} is now level ${c.level}${why ? ` (${why})` : ''}`, undo: { type: 'level', pc: c.id, by: 1 } });
    return c;
  });
}

// "level 5 Wizard (Evoker)", "level 5 Fighter / Wizard (Evoker)", or null if nothing is set.
export const buildText = (c) => [c.level && `level ${c.level}`, c.build].filter(Boolean).join(' ') || null;
