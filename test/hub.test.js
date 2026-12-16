import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { freshDb } from './helpers.js';
import { registerPlayer } from '../src/game/players.js';
import { dmGive, getInventory } from '../src/game/inventory.js';
import { contribute, getHub, topContributors } from '../src/game/hub.js';
import { openDb } from '../src/db/index.js';
import { migrations } from '../src/db/migrations.js';

function setup(t) {
  const db = freshDb(t);
  registerPlayer(db, { discordId: '111', name: 'Ana' });
  registerPlayer(db, { discordId: '222', name: 'Bo' });
  dmGive(db, '111', 'gold', '10 gp');
  dmGive(db, '111', 'Limestone', '5');
  dmGive(db, '222', 'Limestone', '2');
  return db;
}

test('contributing moves items and gold from the player to the hub', (t) => {
  const db = setup(t);
  assert.equal(contribute(db, '111', 'gold', '3 gp 5 sp').hubTotal, 350);
  assert.equal(contribute(db, '111', 'limestone', '3').hubTotal, 3);
  assert.equal(contribute(db, '222', 'Limestone', 'all').hubTotal, 5);
  const hub = getHub(db);
  assert.equal(hub.coins, 350);
  assert.deepEqual(hub.items.map((i) => [i.name, i.qty]), [['Limestone', 5]]);
  const ana = getInventory(db, '111');
  assert.equal(ana.coins, 650);
  assert.equal(ana.items.find((i) => i.name === 'Limestone').qty, 2);
  assert.equal(getInventory(db, '222').items.length, 0);
});

test("you can't give what you don't have, and nothing moves", (t) => {
  const db = setup(t);
  assert.throws(() => contribute(db, '111', 'Limestone', '6'), /needs 6, has 5/);
  assert.throws(() => contribute(db, '111', 'Ruby', 'all'), /don't have any Ruby/);
  assert.throws(() => contribute(db, '111', 'gold', 'a lot'), /couldn't read/);
  assert.equal(getHub(db).items.length, 0);
});

test('top contributors', (t) => {
  const db = setup(t);
  contribute(db, '111', 'gold', '10 gp');
  contribute(db, '222', 'Limestone', '2');
  const top = topContributors(db);
  assert.deepEqual(top.map((r) => [r.name, r.coins, r.items]), [['Ana', 1000, 0], ['Bo', 0, 2]]);
});

test('an older database is upgraded automatically on startup', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-mig-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'old.db');
  const old = new DatabaseSync(file);
  old.exec(fs.readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8')); // version 0, no contributions table
  old.close();
  const db = openDb(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, migrations.at(-1).version);
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'contributions'").get());
  assert.ok(db.prepare('SELECT poll_ends_at, approved_at, poll_channel_id FROM hub_projects').all());
  db.close();
});
