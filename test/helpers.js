import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildDb } from '../scripts/build-db.js';
import { openDb } from '../src/db/index.js';

// A fresh, fully loaded database in a temp folder, deleted after the test.
export function freshDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-test-'));
  const file = path.join(dir, 'test.db');
  buildDb(file);
  const db = openDb(file);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}
