// Puts the catalog files in db/data/ into the database: items, recipes, hub projects, gathering places.
// Runs on a fresh build and once per update on an existing database. It only adds what is missing
// (matched by name) and corrects values that are still exactly as an earlier version shipped them,
// so nothing a DM changed is overwritten.
import fs from 'node:fs';
import { transaction } from './index.js';
import { getCosts, loadProjects, parseCostList, replaceCosts } from '../game/projects.js';
import { parseCoins } from '../game/money.js';
import { findItem } from '../game/inventory.js';

// One entry per update of db/data/ that existing databases should get. Add new ones at the end.
const UPDATES = [loadGathering, loadShops, loadClasses];

// What earlier versions shipped, to tell "never touched" from "a DM changed it".
const OLD_COSTS = {
  'Forge level 1': '50 gp; 10 Granite; 5 Wooden Plank; 5 Iron Ingot',
  'Forge level 2': '150 gp; 10 Steel Ingot; 10 Coal; 10 Granite',
  "Adventurer's Guild level 1": '25 gp; 10 Wooden Plank; 5 Limestone',
  "Adventurer's Guild level 2": '100 gp; 20 Wooden Plank; 10 Limestone; 5 Slate',
  'Docks level 1': '80 gp; 20 Wooden Plank; 5 Iron Ingot',
  'Herb Garden': '10 gp; 5 Limestone; 3 Greenleaf',
  Lighthouse: '200 gp; 30 Granite; 10 Marble; 5 Copper Ingot',
};
const OLD_INPUTS = {
  'Reinforced Weapon Blade': '2 Hardened Steel Ingot; 1 Steel Ingot',
  'Refined Earth Crystal': '2 Elemental Earth Crystal',
  'Refined Acid Crystal': '2 Elemental Acid Crystal',
};
const OLD_DESCRIPTION = 'Not on any gather table yet; comes from adventures or a DM';

// Item type for things recipes make that aren't in items.tsv, by recipe category
const OUTPUT_TYPE = {
  smelting: 'ingot', alloy: 'ingot', processing: 'material', monster: 'monster part',
  gem_cutting: 'cut gem', crystal: 'refined crystal', component: 'component',
};

export function readTsv(name) {
  const lines = fs.readFileSync(new URL(`../../db/data/${name}`, import.meta.url), 'utf8').split(/\r?\n/).filter((l) => l.trim());
  const header = lines.shift().split('\t');
  return lines.map((line) => {
    const cells = line.split('\t');
    return Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? '').trim()]));
  });
}

// "2 Iron Ingot; 1 Coal" -> [{ name, qty }]
const parseInputs = (text) => text.split(';').map((part) => {
  const m = part.trim().match(/^(\d+)\s+(.+)$/);
  if (!m) throw new Error(`Can't read the ingredient "${part.trim()}"`);
  return { name: m[2], qty: Number(m[1]) };
});

const sameList = (a, b) => {
  const key = (list) => JSON.stringify(list.map((x) => [x.item_id, x.qty]).sort((x, y) => x[0] - y[0]));
  return key(a) === key(b);
};

// Returns what changed, or null if this database already has every update.
export function loadCatalog(db) {
  const done = new Set(db.prepare('SELECT version FROM catalog_updates').all().map((r) => r.version));
  const todo = UPDATES.map((run, i) => ({ version: i + 1, run })).filter((u) => !done.has(u.version));
  if (!todo.length) return null;
  return transaction(db, () => {
    const report = {};
    for (const u of todo) {
      Object.assign(report, u.run(db));
      db.prepare('INSERT INTO catalog_updates (version) VALUES (?)').run(u.version);
    }
    return report;
  });
}

// Update 1: gathering places, new items, recipes and projects, rebalanced costs.
function loadGathering(db) {
  const report = { items: 0, recipes: 0, recipesChanged: [], projects: [], costsChanged: [], costsKept: [], areas: 0 };

  // items
  const itemId = (name) => db.prepare('SELECT id FROM items WHERE lower(name) = lower(?)').get(name)?.id;
  const addItem = (name, type, rarity = null, description = null) => {
    if (itemId(name)) return;
    db.prepare('INSERT INTO items (name, category, rarity, description) VALUES (?, ?, ?, ?)').run(name, type, rarity || null, description || null);
    report.items++;
  };
  const mustFind = (name, where) => itemId(name) ?? (() => { throw new Error(`${where}: no item called "${name}"`); })();
  for (const r of readTsv('items.tsv')) {
    addItem(r.name, r.type, r.rarity, r.description);
    db.prepare('UPDATE items SET description = ? WHERE lower(name) = lower(?) AND description = ?').run(r.description || null, r.name, OLD_DESCRIPTION);
  }
  const recipes = readTsv('recipes.tsv');
  for (const r of recipes) addItem(r.output, OUTPUT_TYPE[r.category] ?? r.category);

  // hub projects (recipes and places can be unlocked by them)
  const projectRows = readTsv('projects.tsv');
  report.projects = loadProjects(db, projectRows);
  const costs = (text) => parseCostList(text).map((c) => {
    const item = findItem(db, c.itemName);
    return { item_id: item.id, qty: item.name === 'Coins' ? parseCoins(c.amount) : Number(c.amount) };
  });
  for (const r of projectRows) {
    const p = db.prepare('SELECT * FROM hub_projects WHERE lower(name) = lower(?)').get(r.name);
    if (!p || report.projects.includes(p.name)) continue;
    if (r.effects) db.prepare('UPDATE hub_projects SET effects = ? WHERE id = ? AND effects IS NULL').run(r.effects, p.id);
    // a project that is being voted on, approved or built keeps the cost people agreed to
    const now = getCosts(db, p.id);
    if (sameList(now, costs(r.costs))) continue;
    if (p.status === 'available' && OLD_COSTS[r.name] && sameList(now, costs(OLD_COSTS[r.name]))) {
      replaceCosts(db, p.id, costs(r.costs));
      report.costsChanged.push(p.name);
    } else report.costsKept.push(p.name);
  }
  const projectId = (name) => {
    if (!name) return null;
    const byName = db.prepare('SELECT id FROM hub_projects WHERE lower(name) = lower(?)').get(name);
    if (byName) return byName.id;
    const r = projectRows.find((x) => x.name === name); // the same building level under another name
    const byLevel = r?.level && db.prepare('SELECT id FROM hub_projects WHERE building = ? AND level = ?').get(r.building, Number(r.level));
    if (!byLevel) throw new Error(`No hub project called "${name}"`);
    return byLevel.id;
  };

  // recipes
  const insertInput = db.prepare('INSERT INTO recipe_inputs (recipe_id, item_id, qty) VALUES (?, ?, ?)');
  for (const r of recipes) {
    const inputs = parseInputs(r.inputs).map((i) => ({ item_id: mustFind(i.name, r.name), qty: i.qty }));
    const old = db.prepare('SELECT * FROM recipes WHERE lower(name) = lower(?)').get(r.name);
    if (!old) {
      const id = db.prepare(`INSERT INTO recipes (name, category, output_item_id, output_qty, days, requires, unlocked_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(r.name, r.category, itemId(r.output), Number(r.output_qty), Number(r.days),
        r.requires || null, projectId(r.unlocked_by)).lastInsertRowid;
      for (const i of inputs) insertInput.run(id, i.item_id, i.qty);
      report.recipes++;
      continue;
    }
    if (r.unlocked_by && old.unlocked_by == null) db.prepare('UPDATE recipes SET unlocked_by = ? WHERE id = ?').run(projectId(r.unlocked_by), old.id);
    if (OLD_INPUTS[r.name]) {
      const before = parseInputs(OLD_INPUTS[r.name]).map((i) => ({ item_id: mustFind(i.name, r.name), qty: i.qty }));
      if (sameList(db.prepare('SELECT item_id, qty FROM recipe_inputs WHERE recipe_id = ?').all(old.id), before)) {
        db.prepare('DELETE FROM recipe_inputs WHERE recipe_id = ?').run(old.id);
        for (const i of inputs) insertInput.run(old.id, i.item_id, i.qty);
        report.recipesChanged.push(old.name);
      }
    }
  }

  // gathering places and their d100 tables
  const rolls = readTsv('area_rolls.tsv');
  for (const a of readTsv('areas.tsv')) {
    const id = db.prepare('INSERT INTO areas (activity, name, description, unlocked_by) VALUES (?, ?, ?, ?)')
      .run(a.activity, a.name, a.description || null, projectId(a.unlocked_by)).lastInsertRowid;
    for (const r of rolls.filter((x) => x.area === a.name)) {
      db.prepare('INSERT INTO area_rolls (area_id, roll_from, roll_to, item_id, qty_min, qty_max) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, Number(r.from), Number(r.to), r.item === '???' ? null : mustFind(r.item, a.name), Number(r.min || 1), Number(r.max || 1));
    }
    report.areas++;
  }

  return report;
}

// Update 2: item prices, and the shops with what they sell.
function loadShops(db) {
  const report = { prices: 0, shops: 0 };
  const cp = (text) => (text ? parseCoins(text) : null);
  for (const r of readTsv('prices.tsv')) {
    report.prices += db.prepare(`UPDATE items SET buy_price = ?, sell_price = ?
      WHERE lower(name) = lower(?) AND buy_price IS NULL AND sell_price IS NULL`).run(cp(r.buy), cp(r.sell), r.item).changes;
  }
  const projects = readTsv('projects.tsv');
  for (const r of projects) { // the effects now say which shop it opens; a text a DM wrote stays
    db.prepare('UPDATE hub_projects SET effects = ? WHERE lower(name) = lower(?) AND (effects IS NULL OR instr(?, effects) = 1)')
      .run(r.effects || null, r.name, r.effects ?? '');
  }
  const stock = readTsv('shop_items.tsv');
  for (const r of readTsv('shops.tsv')) {
    const p = projects.find((x) => x.name === r.unlocked_by);
    const project = p && db.prepare('SELECT id FROM hub_projects WHERE lower(name) = lower(?) OR (building = ? AND level = ?)')
      .get(p.name, p.building || null, p.level ? Number(p.level) : null);
    if (r.unlocked_by && !project) continue; // a DM deleted that project: skip its shop rather than open it to everyone
    const shop = db.prepare('INSERT INTO shops (name, description, unlocked_by) VALUES (?, ?, ?)')
      .run(r.name, r.description || null, project?.id ?? null).lastInsertRowid;
    for (const s of stock.filter((x) => x.shop === r.name)) {
      db.prepare('INSERT INTO shop_items (shop_id, item_id) SELECT ?, id FROM items WHERE lower(name) = lower(?)').run(shop, s.item);
    }
    report.shops++;
  }
  return report;
}

// Update 3: the character classes and their subclasses.
function loadClasses(db) {
  const insert = db.prepare('INSERT INTO classes (name, parent_id) VALUES (?, ?)');
  const rows = readTsv('classes.tsv');
  for (const r of rows) {
    const id = insert.run(r.class, null).lastInsertRowid;
    for (const name of r.subclasses.split('; ')) insert.run(name, id);
  }
  return { classes: rows.length };
}

export function describeUpdate(r) {
  return [r.items && `${r.items} new items`, r.recipes && `${r.recipes} new recipes`, r.areas && `${r.areas} gathering places`,
    r.projects?.length && `${r.projects.length} new projects`,
    r.recipesChanged?.length && `new recipe costs: ${r.recipesChanged.join(', ')}`,
    r.costsChanged?.length && `new project costs: ${r.costsChanged.join(', ')}`,
    r.prices && `${r.prices} item prices`, r.shops && `${r.shops} shops`, r.classes && `${r.classes} classes`,
    r.costsKept?.length && `project costs left as they are (changed by a DM, or already voted on): ${r.costsKept.join(', ')}`,
  ].filter(Boolean).join('; ');
}
