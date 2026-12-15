import Database from 'better-sqlite3';
import fs from 'node:fs';

// Opens an existing database. Build one first with `npm run build-db`.
export function openDb(path, { mustExist = true } = {}) {
  if (mustExist && path !== ':memory:' && !fs.existsSync(path)) {
    throw new Error(`No database at ${path}. Run \`npm run build-db\` to create it.`);
  }
  const db = new Database(path);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  return db;
}
