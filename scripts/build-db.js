// Builds a fresh database from db/schema.sql and the catalog files in db/data/.
// Usage: npm run build-db [-- path/to/output.db]
// It refuses to overwrite an existing file, so player data is never wiped by accident.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { loadCatalog } from '../src/db/catalog.js';
import { migrate } from '../src/db/migrations.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function buildDb(outPath) {
  if (fs.existsSync(outPath)) {
    throw new Error(`${outPath} already exists; delete it first if you really want a fresh build.`);
  }
  const db = new DatabaseSync(outPath);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(fs.readFileSync(path.join(ROOT, 'db', 'schema.sql'), 'utf8'));
    migrate(db);

    loadCatalog(db);

    const count = (t) => db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n;
    return { items: count('items'), areas: count('areas'), area_rolls: count('area_rolls'),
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
