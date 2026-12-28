// Character classes and subclasses (one table: a subclass has its class as parent), and a PC's level and classes.
// A PC has a total level and can have several classes, each with some of those levels. The player sets the level
// once, when they add the PC; after that only DMs change it, and the player picks which class each new level goes in.
import { GameError } from './errors.js';
import { getCharacter, logAction } from './staff.js';
import { listCharacters, requirePlayer } from './players.js';
import { transaction } from '../db/index.js';

export const MAX_LEVEL = 20;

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

// A PC's classes, the one with most levels first: [{ class_id, name, subclass_id, subclass_name, level }].
export const classesOf = (db, id) => db.prepare(`SELECT cc.*, k.name, b.name AS subclass_name FROM character_classes cc
  JOIN classes k ON k.id = cc.class_id LEFT JOIN classes b ON b.id = cc.subclass_id
  WHERE cc.character_id = ? ORDER BY cc.level DESC, k.name`).all(Number(id)).map((r) => ({ ...r }));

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

// Puts levels that aren't in a class yet in one: a new class for this PC, or one it already has.
export function addClassLevels(db, discordId, id, classId, levels = 1) {
  const c = getMyCharacter(db, discordId, id);
  if (getClass(db, classId).parent_id != null) throw new GameError('That is a subclass.');
  const n = readLevel(levels);
  const free = (c.level ?? 0) - c.assigned;
  if (n > free) throw new GameError(free > 0 ? `**${c.name}** has ${free} level${free === 1 ? '' : 's'} left to put in a class.` : `Every level of **${c.name}** is already in a class.`);
  db.prepare(`INSERT INTO character_classes (character_id, class_id, level) VALUES (?, ?, ?)
    ON CONFLICT (character_id, class_id) DO UPDATE SET level = level + excluded.level`).run(c.id, Number(classId), n);
  return getMyCharacter(db, discordId, id);
}

export function setSubclass(db, discordId, id, subclassId) {
  const c = getMyCharacter(db, discordId, id);
  const s = getClass(db, subclassId);
  const done = s.parent_id != null && db.prepare('UPDATE character_classes SET subclass_id = ? WHERE character_id = ? AND class_id = ?').run(s.id, c.id, s.parent_id).changes;
  if (!done) throw new GameError("That subclass isn't from one of this PC's classes.");
  return getMyCharacter(db, discordId, id);
}

// To fix a mistake: every level waits for a class again. The total level stays.
export function clearClasses(db, discordId, id) {
  const c = getMyCharacter(db, discordId, id);
  db.prepare('DELETE FROM character_classes WHERE character_id = ?').run(c.id);
  return getMyCharacter(db, discordId, id);
}

// ---- DMs -------------------------------------------------------------------------------

// Sets the total. Going down takes the levels off the class that was added last.
export function changeLevel(db, id, level) {
  return transaction(db, () => {
    const c = getCharacter(db, id);
    const n = readLevel(level);
    let over = classesOf(db, c.id).reduce((sum, k) => sum + k.level, 0) - n;
    for (const k of db.prepare('SELECT rowid, level FROM character_classes WHERE character_id = ? ORDER BY rowid DESC').all(c.id)) {
      if (over <= 0) break;
      const off = Math.min(over, k.level);
      if (off === k.level) db.prepare('DELETE FROM character_classes WHERE rowid = ?').run(k.rowid);
      else db.prepare('UPDATE character_classes SET level = level - ? WHERE rowid = ?').run(off, k.rowid);
      over -= off;
    }
    db.prepare('UPDATE characters SET level = ? WHERE id = ?').run(n, c.id);
    return { ...getCharacter(db, c.id), old: c.level };
  });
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

// "level 5 Wizard (Evoker)", "level 5: Fighter (Champion) 3 / Wizard 2", or null if nothing is set.
export function buildText(c) {
  if (!c.level) return null;
  const free = c.level - (c.assigned ?? 0);
  if (!c.class_count) return `level ${c.level}`;
  if (c.class_count === 1 && !free) return `level ${c.level} ${c.build.replace(/ \d+$/, '')}`;
  return `level ${c.level}: ${c.build}${free ? ` (+${free} to pick)` : ''}`;
}
