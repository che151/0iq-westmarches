// The item catalog, edited from Discord by DMs and admins (the item wizard).
import { GameError } from './errors.js';
import { getLocation, locationLabel } from './world.js';
import { transaction } from '../db/index.js';

export const RARITIES = ['common', 'uncommon', 'rare', 'very rare', 'legendary'];

export function getItem(db, id) {
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(id));
  if (!item) throw new GameError('That item no longer exists.');
  return item;
}

// The types already in use, most used first (to suggest them in the form).
export function itemTypes(db) {
  return db.prepare(`SELECT category AS type, count(*) AS n FROM items WHERE category IS NOT NULL AND name != 'Coins'
    GROUP BY category ORDER BY n DESC, category`).all().map((r) => r.type);
}

export function searchItems(db, text, limit = 25) {
  const t = `%${String(text ?? '').trim()}%`;
  return db.prepare(`SELECT * FROM items WHERE name != 'Coins' AND (name LIKE ? OR category LIKE ?)
    ORDER BY name LIMIT ?`).all(t, t, limit);
}

// Everything the item card shows.
export function itemDetails(db, id) {
  const item = getItem(db, id);
  const unlock = item.unlocked_by ? db.prepare('SELECT id, name, status FROM hub_projects WHERE id = ?').get(item.unlocked_by) : null;
  const uses = {
    gather: db.prepare('SELECT DISTINCT a.name FROM area_rolls r JOIN areas a ON a.id = r.area_id WHERE r.item_id = ? ORDER BY a.id').all(item.id).map((a) => a.name),
    recipesIn: db.prepare('SELECT count(*) AS n FROM recipe_inputs WHERE item_id = ?').get(item.id).n,
    recipesOut: db.prepare('SELECT count(*) AS n FROM recipes WHERE output_item_id = ?').get(item.id).n,
    owners: db.prepare('SELECT count(*) AS n FROM player_inventory WHERE item_id = ?').get(item.id).n,
  };
  return { ...item, origin: locationLabel(db, item.origin_id), unlock, uses };
}

function clean(db, { name, type, rarity, description }, exceptId = null) {
  const n = String(name ?? '').trim().slice(0, 60);
  if (!n) throw new GameError('The item needs a name.');
  if (['coins', 'gold', 'gp', 'coin', 'money'].includes(n.toLowerCase())) throw new GameError(`"${n}" is reserved for gold.`);
  if (db.prepare('SELECT 1 FROM items WHERE lower(name) = lower(?) AND id IS NOT ?').get(n, exceptId)) {
    throw new GameError(`There's already an item called "${n}".`);
  }
  const t = String(type ?? '').trim().toLowerCase().slice(0, 30);
  if (!t) throw new GameError('The item needs a type: pick one from the list, or write a new one.');
  const r = rarity ? String(rarity).trim().toLowerCase() : null;
  if (r && !RARITIES.includes(r)) throw new GameError(`Rarity must be one of: ${RARITIES.join(', ')}.`);
  return { name: n, type: t, rarity: r, description: String(description ?? '').trim().slice(0, 500) || null };
}

export function createItem(db, fields) {
  return transaction(db, () => {
    const c = clean(db, fields);
    const id = db.prepare('INSERT INTO items (name, category, rarity, description) VALUES (?, ?, ?, ?)')
      .run(c.name, c.type, c.rarity, c.description).lastInsertRowid;
    return getItem(db, id);
  });
}

export function updateItem(db, id, fields) {
  return transaction(db, () => {
    const item = getItem(db, id);
    if (item.name === 'Coins') throw new GameError('Gold (Coins) is part of the game and can\'t be edited.');
    const c = clean(db, fields, item.id);
    db.prepare('UPDATE items SET name = ?, category = ?, rarity = ?, description = ? WHERE id = ?')
      .run(c.name, c.type, c.rarity, c.description, item.id);
    return getItem(db, id);
  });
}

export function setItemOrigin(db, id, locationId) {
  const item = getItem(db, id);
  if (locationId != null) getLocation(db, locationId);
  db.prepare('UPDATE items SET origin_id = ? WHERE id = ?').run(locationId ?? null, item.id);
  return getItem(db, id);
}

// Which project unlocks it: an item, a recipe, a gathering place or a project.
export function setUnlockedBy(db, table, id, projectId) {
  if (!['items', 'recipes', 'areas', 'shops', 'hub_projects'].includes(table)) throw new Error(`No unlocks on ${table}`);
  if (projectId != null) {
    if (table === 'hub_projects' && Number(projectId) === Number(id)) throw new GameError('A project can\'t unlock itself.');
    if (!db.prepare('SELECT 1 FROM hub_projects WHERE id = ?').get(Number(projectId))) throw new GameError('That project no longer exists.');
  }
  db.prepare(`UPDATE ${table} SET unlocked_by = ? WHERE id = ?`).run(projectId == null ? null : Number(projectId), Number(id));
}
