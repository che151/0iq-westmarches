import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freshDb } from './helpers.js';
import { openDb } from '../src/db/index.js';
import { dailyBackup, manualBackup } from '../src/db/backup.js';
import { registerPlayer } from '../src/game/players.js';

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-bak-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('one backup per day, keeping only the newest days', (t) => {
  const db = freshDb(t);
  registerPlayer(db, { discordId: '1', name: 'Ana' });
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, 'manual-2026-01-01-10-00.db'), ''); // manual ones are never pruned
  for (const day of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']) {
    assert.ok(dailyBackup(db, dir, { date: day, keep: 3 }));
  }
  assert.equal(dailyBackup(db, dir, { date: '2026-12-04', keep: 3 }), null); // already done today
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    'manual-2026-01-01-10-00.db', 'westmarches-2026-12-02.db', 'westmarches-2026-12-03.db', 'westmarches-2026-12-04.db',
  ]);
  // a backup is a complete, working database
  const copy = openDb(path.join(dir, 'westmarches-2026-12-04.db'));
  t.after(() => copy.close());
  assert.equal(copy.prepare('SELECT name FROM players').get().name, 'Ana');
});

test('manual backup', (t) => {
  const db = freshDb(t);
  const file = manualBackup(db, tmpDir(t), new Date('2026-12-16T14:30:00Z'));
  assert.match(path.basename(file), /^manual-2026-12-16-14-30-00\.db$/);
  const again = manualBackup(db, path.dirname(file), new Date('2026-12-16T14:30:00Z'));
  assert.match(path.basename(again), /^manual-2026-12-16-14-30-00-2\.db$/);
  assert.ok(fs.statSync(file).size > 0);
});
