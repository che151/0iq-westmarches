// Uses Node's built-in SQLite (node:sqlite), so there is nothing to compile on install.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { migrate } from './migrations.js';

export function openDb(path, { mustExist = true } = {}) {
  if (mustExist && path !== ':memory:' && !fs.existsSync(path)) {
    throw new Error(`No database at ${path}. Run \`npm run build-db\` to create it.`);
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');
  migrate(db); // bring older databases up to date
  return db;
}

// Runs fn inside a transaction: every change in it happens, or none do.
// Nested calls join the outer transaction.
export function transaction(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
