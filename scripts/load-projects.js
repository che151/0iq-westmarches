// Adds new projects from db/data/projects.tsv to an existing database.
// Projects already in the database (same name) are skipped, so DM edits are kept.
// Usage: npm run load-projects
import { config } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { loadProjects } from '../src/game/projects.js';
import { readTsv } from '../src/db/catalog.js';

const db = openDb(config.dbPath, { mustExist: true });
try {
  const added = loadProjects(db, readTsv('projects.tsv'));
  console.log(added.length ? `Added ${added.length} projects: ${added.join(', ')}` : 'No new projects to add.');
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  db.close();
}
