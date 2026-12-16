import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildDb } from '../scripts/build-db.js';
import { openDb } from '../src/db/index.js';
import { runWrite, tryRead } from '../src/db/sql.js';
import { isAdmin, isDm, requireAdmin } from '../src/commands/util.js';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-sql-'));
  const file = path.join(dir, 'w.db');
  buildDb(file);
  const db = openDb(file);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, file };
}

test('reads return rows; writes are detected without changing anything', (t) => {
  const { db, file } = setup(t);
  const r = tryRead(file, "SELECT name, category FROM items WHERE name LIKE 'Iron %' ORDER BY name;");
  assert.deepEqual(r.columns, ['name', 'category']);
  assert.deepEqual(r.rows.map((x) => x.name), ['Iron Ingot', 'Iron Ore']);
  const w = tryRead(file, "UPDATE items SET rarity = 'rare' WHERE name = 'Iron Ore'");
  assert.equal(w.write, true);
  assert.equal(db.prepare("SELECT rarity FROM items WHERE name = 'Iron Ore'").get().rarity, 'common');
  assert.deepEqual(runWrite(db, w.statement), { changes: 1 });
  assert.equal(db.prepare("SELECT rarity FROM items WHERE name = 'Iron Ore'").get().rarity, 'rare');
});

test('bad SQL and several statements are refused clearly', (t) => {
  const { db, file } = setup(t);
  assert.throws(() => tryRead(file, 'SELEC nope'), /SQL error: .*syntax error/);
  assert.throws(() => tryRead(file, 'SELECT 1; DELETE FROM items'), /One statement at a time/);
  assert.deepEqual(tryRead(file, "SELECT 'a;b' AS x").rows.map((r) => r.x), ['a;b']);
  assert.throws(() => runWrite(db, 'DELETE FROM items'), /SQL error: .*FOREIGN KEY/); // gather_rolls still point at items
  assert.ok(db.prepare('SELECT count(*) n FROM items').get().n > 200); // nothing deleted
});

test('admins can do everything DMs can; DMs are not admins', () => {
  const config = { dmRoleName: 'DM', adminRoleName: 'Admin' };
  const member = (roles, admin = false) => ({ member: {
    permissions: { has: () => admin }, roles: { cache: { some: (fn) => roles.some((name) => fn({ name })) } } } });
  assert.deepEqual([isDm(member(['DM']), config), isAdmin(member(['DM']), config)], [true, false]);
  assert.deepEqual([isDm(member(['Admin']), config), isAdmin(member(['Admin']), config)], [true, true]);
  assert.deepEqual([isDm(member([], true), config), isAdmin(member([], true), config)], [true, true]);
  assert.deepEqual([isDm(member([]), config), isAdmin(member([]), config)], [false, false]);
  assert.throws(() => requireAdmin(member(['DM']), config), /Only admins \(the "Admin" role\)/);
});
