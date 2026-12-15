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

test('with a 7:00 reset, early morning still counts as the previous day', async () => {
  const { gameDate, nextReset, formatWait } = await import('../src/game/time.js');
  assert.equal(gameDate(new Date('2026-12-16T05:59:00Z'), 'Europe/Madrid', 7), '2026-12-15'); // 06:59 local
  assert.equal(gameDate(new Date('2026-12-16T06:00:00Z'), 'Europe/Madrid', 7), '2026-12-16'); // 07:00 local
  assert.equal(gameDate(new Date('2027-01-01T05:00:00Z'), 'Europe/Madrid', 7), '2026-12-31'); // across the year
  assert.equal(nextReset(new Date('2026-12-15T18:34:00Z'), 'Europe/Madrid', 7).toISOString(), '2026-12-16T06:00:00.000Z');
  assert.equal(formatWait(11 * 3600e3 + 26 * 60e3), '11 h 26 min');
  assert.equal(formatWait(45 * 60e3), '45 min');
  assert.equal(formatWait(3 * 3600e3), '3 h');
  assert.equal(formatWait(20e3), 'less than a minute');
});
