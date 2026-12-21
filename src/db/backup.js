// Copies of the database, one per game day, in BACKUP_DIR. The oldest are deleted
// so only the last BACKUP_KEEP days are kept.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DAILY = /^westmarches-(\d{4}-\d{2}-\d{2})\.db$/;

// A consistent copy, safe to take while the bot is running.
function copyTo(db, file) {
  db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
}

// Makes today's backup if there isn't one yet. Returns its path, or null if it already existed.
export function dailyBackup(db, dir, { date, keep = 14 }) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `westmarches-${date}.db`);
  if (fs.existsSync(file)) return null;
  const tmp = `${file}.tmp`;
  fs.rmSync(tmp, { force: true });
  copyTo(db, tmp);
  fs.renameSync(tmp, file); // never leave a half-written backup under the real name
  const daily = fs.readdirSync(dir).filter((f) => DAILY.test(f)).sort();
  for (const old of daily.slice(0, Math.max(0, daily.length - keep))) fs.rmSync(path.join(dir, old));
  return file;
}

// A one-off copy (npm run backup), never deleted automatically.
export function manualBackup(db, dir, now = new Date()) {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, '-');
  let file = path.join(dir, `manual-${stamp}.db`);
  for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `manual-${stamp}-${n}.db`);
  copyTo(db, file);
  return file;
}

// A fresh copy in a temporary folder, to send to an admin. Delete it once sent.
export function backupToTemp(db, now = new Date()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-backup-'));
  const file = path.join(dir, `westmarches-${now.toISOString().slice(0, 16).replace(/[:T]/g, '-')}.db`);
  copyTo(db, file);
  return { file, size: fs.statSync(file).size, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
