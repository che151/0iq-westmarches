import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCoins, parseCoins } from '../src/game/money.js';

test('formats copper as gp/sp/cp', () => {
  assert.equal(formatCoins(350), '3 gp 5 sp');
  assert.equal(formatCoins(0), '0 gp');
  assert.equal(formatCoins(123456), '1,234 gp 5 sp 6 cp');
});

test('parses money in several forms', () => {
  assert.equal(parseCoins('3gp 5sp'), 350);
  assert.equal(parseCoins('3 GP'), 300);
  assert.equal(parseCoins('250 cp'), 250);
  assert.equal(parseCoins('12'), 1200); // bare number = gp
  assert.equal(parseCoins('1 pp'), 1000);
});

test('rejects things that are not money', () => {
  assert.throws(() => parseCoins('lots'), /couldn't read/);
  assert.throws(() => parseCoins('3 gp and a cow'), /couldn't read/);
  assert.throws(() => parseCoins('0 gp'), /couldn't read/);
});
