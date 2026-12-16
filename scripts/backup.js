// Makes a copy of the database now, in BACKUP_DIR (default ./backups). Safe while the bot runs.
// Usage: npm run backup
import { config } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { manualBackup } from '../src/db/backup.js';

const db = openDb(config.dbPath);
try {
  console.log(`Saved ${manualBackup(db, config.backupDir)}`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  db.close();
}
