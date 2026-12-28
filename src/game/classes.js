// Character classes and subclasses (one table: a subclass has its class as parent), and a PC's level and class.
import { GameError } from './errors.js';
import { listCharacters, requirePlayer } from './players.js';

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
  const n = db.prepare('SELECT count(*) AS n FROM characters WHERE class_id = ? OR subclass_id = ?').get(c.id, c.id).n;
  if (n) throw new GameError(`${n} PC${n === 1 ? ' is' : 's are'} a **${c.name}**.`);
  db.prepare('DELETE FROM classes WHERE id = ?').run(c.id);
  return c;
}

export function getMyCharacter(db, discordId, id) {
  const c = listCharacters(db, requirePlayer(db, discordId).id).find((x) => x.id === Number(id));
  if (!c) throw new GameError("That PC doesn't exist any more.");
  return c;
}

// Changes only what is given: { level, classId, subclassId }. Another class clears the subclass.
export function setBuild(db, discordId, id, { level, classId, subclassId }) {
  const c = getMyCharacter(db, discordId, id);
  if (level !== undefined) {
    const n = Number(level);
    if (!Number.isInteger(n) || n < 1 || n > 20) throw new GameError('Levels go from 1 to 20.');
    db.prepare('UPDATE characters SET level = ? WHERE id = ?').run(n, c.id);
  }
  if (classId !== undefined && Number(classId) !== c.class_id) {
    if (getClass(db, classId).parent_id != null) throw new GameError('That is a subclass.');
    db.prepare('UPDATE characters SET class_id = ?, subclass_id = NULL WHERE id = ?').run(Number(classId), c.id);
  }
  if (subclassId !== undefined) {
    if (subclassId != null && getClass(db, subclassId).parent_id !== c.class_id) throw new GameError("That subclass isn't from this PC's class.");
    db.prepare('UPDATE characters SET subclass_id = ? WHERE id = ?').run(subclassId == null ? null : Number(subclassId), c.id);
  }
  return getMyCharacter(db, discordId, id);
}

// "level 5 Wizard (Evoker)", or null if nothing is set.
export function buildText(c) {
  const parts = [c.level && `level ${c.level}`, c.class_name && c.class_name + (c.subclass_name ? ` (${c.subclass_name})` : '')].filter(Boolean);
  return parts.join(' ') || null;
}
