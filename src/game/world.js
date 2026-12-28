// The world: continents and the places inside them (cities, towns, regions, dungeons…), each with
// the DM who runs it. A place without a DM is run by its parent's DM.
import { GameError } from './errors.js';
import { transaction } from '../db/index.js';

export const PLACE_TYPES = ['Continent', 'Region', 'City', 'Town', 'Village', 'Settlement', 'Dungeon', 'Landmark', 'Hub'];

export function getLocation(db, id) {
  const l = db.prepare('SELECT * FROM world_locations WHERE id = ?').get(Number(id));
  if (!l) throw new GameError('That place no longer exists.');
  return l;
}

// Every place with its depth, its continent and the DM who runs it (its own, or the nearest parent's),
// in tree order: Drakmora, its places, Vaelthoria…
export function listLocations(db) {
  const rows = db.prepare(`
    WITH RECURSIVE tree(id, name, type, parent_id, dm_discord_id, depth, continent_id, effective_dm, path) AS (
      SELECT id, name, type, parent_id, dm_discord_id, 0, id, dm_discord_id, lower(name)
        FROM world_locations WHERE parent_id IS NULL
      UNION ALL
      SELECT w.id, w.name, w.type, w.parent_id, w.dm_discord_id, t.depth + 1, t.continent_id,
             COALESCE(w.dm_discord_id, t.effective_dm), t.path || '/' || lower(w.name)
        FROM world_locations w JOIN tree t ON w.parent_id = t.id
    )
    SELECT t.*, c.name AS continent FROM tree t JOIN world_locations c ON c.id = t.continent_id ORDER BY path`).all();
  return rows.map((r) => ({ ...r }));
}

export const continents = (db) => listLocations(db).filter((l) => l.depth === 0);

// Everything inside a place (children, grandchildren…).
export function placesIn(db, id) {
  const all = listLocations(db);
  const inside = new Set([Number(id)]);
  for (const l of all) if (inside.has(l.parent_id)) inside.add(l.id);
  return all.filter((l) => l.id !== Number(id) && inside.has(l.id));
}

// "Brill, Veylmoor" (a place and its continent), or just "Veylmoor".
export function locationLabel(db, id) {
  if (id == null) return null;
  const l = listLocations(db).find((x) => x.id === Number(id));
  if (!l) return null;
  return l.depth === 0 ? l.name : `${l.name}, ${l.continent}`;
}

export function effectiveDm(db, id) {
  return listLocations(db).find((x) => x.id === Number(id))?.effective_dm ?? null;
}

function cleanName(db, name, parentId, exceptId = null) {
  const clean = String(name ?? '').trim().slice(0, 60);
  if (!clean) throw new GameError('The place needs a name.');
  const twin = db.prepare(`SELECT 1 FROM world_locations WHERE lower(name) = lower(?) AND parent_id IS ? AND id IS NOT ?`)
    .get(clean, parentId ?? null, exceptId);
  if (twin) throw new GameError(`There's already a place called "${clean}" there.`);
  return clean;
}

const cleanType = (type) => {
  const t = String(type ?? '').trim().slice(0, 30);
  if (!t) throw new GameError('The place needs a type (Town, City, Region…).');
  return t[0].toUpperCase() + t.slice(1);
};

export function addLocation(db, { name, type, parentId = null }) {
  return transaction(db, () => {
    if (parentId != null) getLocation(db, parentId);
    const id = db.prepare('INSERT INTO world_locations (name, type, parent_id) VALUES (?, ?, ?)')
      .run(cleanName(db, name, parentId), cleanType(type ?? (parentId == null ? 'Continent' : 'Town')), parentId ?? null).lastInsertRowid;
    return getLocation(db, id);
  });
}

export function updateLocation(db, id, { name, type }) {
  return transaction(db, () => {
    const l = getLocation(db, id);
    db.prepare('UPDATE world_locations SET name = ?, type = ? WHERE id = ?')
      .run(cleanName(db, name, l.parent_id, l.id), cleanType(type), l.id);
    return getLocation(db, id);
  });
}

export function setLocationDm(db, id, discordId) {
  const l = getLocation(db, id);
  db.prepare('UPDATE world_locations SET dm_discord_id = ? WHERE id = ?').run(discordId ?? null, l.id);
  return getLocation(db, id);
}

// Only a place nothing points to: no places inside it, no items from it, no quests or gathering there.
export function deleteLocation(db, id) {
  return transaction(db, () => {
    const l = getLocation(db, id);
    const uses = [
      [db.prepare('SELECT count(*) AS n FROM world_locations WHERE parent_id = ?').get(l.id).n, 'places inside it'],
      [db.prepare('SELECT count(*) AS n FROM items WHERE origin_id = ?').get(l.id).n, 'items from there'],
      [db.prepare('SELECT count(*) AS n FROM quests WHERE location_id = ?').get(l.id).n, 'quests there'],
      [db.prepare('SELECT count(*) AS n FROM areas WHERE location_id = ?').get(l.id).n, 'gathering places there'],
      [db.prepare('SELECT count(*) AS n FROM price_changes WHERE origin_id = ?').get(l.id).n, 'price changes for it'],
    ].filter(([n]) => n > 0);
    if (uses.length) throw new GameError(`**${l.name}** can't be deleted: it has ${uses.map(([n, w]) => `${n} ${w}`).join(', ')}.`);
    db.prepare('DELETE FROM world_locations WHERE id = ?').run(l.id);
    return l;
  });
}
