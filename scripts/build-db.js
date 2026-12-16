// Builds a fresh database from db/schema.sql and the catalog files in db/data/.
// Usage: npm run build-db [-- path/to/output.db]
// It refuses to overwrite an existing file, so player data is never wiped by accident.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { transaction } from '../src/db/index.js';
import { migrate } from '../src/db/migrations.js';
import { loadProjects } from '../src/game/projects.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'db', 'data');

export function readTsv(name) {
  const lines = fs.readFileSync(path.join(DATA, name), 'utf8').split(/\r?\n/).filter((l) => l.trim());
  const header = lines.shift().split('\t');
  return lines.map((line) => {
    const cells = line.split('\t');
    return Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? '').trim()]));
  });
}

function rarity(text) {
  const t = text.toLowerCase();
  if (!t) return null;
  return t.startsWith('legendary') ? 'legendary' : t;
}

// Item type for things recipes make, by recipe category
const OUTPUT_TYPE = {
  smelting: 'ingot', alloy: 'ingot', processing: 'material', monster: 'monster part',
  gem_cutting: 'cut gem', crystal: 'refined crystal', component: 'component',
};

export function buildDb(outPath) {
  if (fs.existsSync(outPath)) {
    throw new Error(`${outPath} already exists; delete it first if you really want a fresh build.`);
  }
  const db = new DatabaseSync(outPath);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(fs.readFileSync(path.join(ROOT, 'db', 'schema.sql'), 'utf8'));
    migrate(db);

    const ids = new Map();
    const insertItem = db.prepare(
      'INSERT INTO items (name, category, rarity, description) VALUES (?, ?, ?, ?)');
    const item = (name, category, rar = null, desc = null) => {
      if (!ids.has(name)) ids.set(name, insertItem.run(name, category, rar, desc).lastInsertRowid);
      return ids.get(name);
    };

    const missing = [];
    transaction(db, () => {
      for (const r of readTsv('extra_items.tsv')) item(r.name, r.type, rarity(r.rarity), r.description);

      const insertRoll = db.prepare('INSERT INTO gather_rolls (source, roll, item_id) VALUES (?, ?, ?)');
      for (const source of ['forage', 'mining']) {
        for (const r of readTsv(`${source}.tsv`)) {
          const itemId = r.name === '???' ? null : item(r.name, r.type, rarity(r.rarity), r.description);
          insertRoll.run(source, Number(r.roll), itemId);
        }
      }

      const recipes = readTsv('recipes.tsv');
      for (const r of recipes) item(r.output, OUTPUT_TYPE[r.category] ?? r.category);
      const insertRecipe = db.prepare(
        'INSERT INTO recipes (name, category, output_item_id, output_qty, days, requires) VALUES (?, ?, ?, ?, ?, ?)');
      const insertInput = db.prepare('INSERT INTO recipe_inputs (recipe_id, item_id, qty) VALUES (?, ?, ?)');
      for (const r of recipes) {
        const recipeId = insertRecipe.run(r.name, r.category, ids.get(r.output), Number(r.output_qty),
          Number(r.days), r.requires || null).lastInsertRowid;
        for (const part of r.inputs.split(';')) {
          const m = part.trim().match(/^(\d+)\s+(.+)$/);
          if (!m || !ids.has(m[2])) { missing.push(`${part.trim()} (in ${r.name})`); continue; }
          insertInput.run(recipeId, ids.get(m[2]), Number(m[1]));
        }
      }
      if (missing.length) throw new Error(`Recipe inputs that match no item:\n  ${missing.join('\n  ')}`);

      loadProjects(db, readTsv('projects.tsv'));
    });

    const count = (t) => db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n;
    return { items: count('items'), gather_rolls: count('gather_rolls'),
      recipes: count('recipes'), recipe_inputs: count('recipe_inputs'),
      hub_projects: count('hub_projects'), project_costs: count('project_costs') };
  } catch (err) {
    db.close();
    fs.rmSync(outPath, { force: true });
    throw err;
  } finally {
    if (db.isOpen) db.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] || process.env.DB_PATH || path.join(ROOT, 'westmarches.db');
  try {
    const counts = buildDb(out);
    console.log(`Built ${out}: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
