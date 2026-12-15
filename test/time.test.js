import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, gameDate } from '../src/game/time.js';

test('game day follows the server timezone, not UTC', () => {
  // 23:30 UTC on Dec 15 is already 00:30 on Dec 16 in Madrid (UTC+1)
  const t = new Date('2026-12-15T23:30:00Z');
  assert.equal(gameDate(t, 'Europe/Madrid'), '2026-12-16');
  assert.equal(gameDate(t, 'UTC'), '2026-12-15');
});

test('addDays crosses months and years', () => {
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(addDays('2026-12-15', 1), '2026-12-16');
});
