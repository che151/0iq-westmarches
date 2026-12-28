import { GameError } from './errors.js';

// Gold is stored as the item "Coins", counted in copper pieces.
const VALUE = { pp: 1000, gp: 100, sp: 10, cp: 1 };

export function formatCoins(cp) {
  if (!cp) return '0 gp';
  const parts = [];
  let rest = cp;
  for (const unit of ['gp', 'sp', 'cp']) {
    const n = Math.floor(rest / VALUE[unit]);
    rest -= n * VALUE[unit];
    if (n) parts.push(`${n.toLocaleString('en-US')} ${unit}`);
  }
  return parts.join(' ');
}

// "3gp 5sp", "3 gp", "250 cp", "12" (a bare number means gp) -> copper pieces
export function parseCoins(text) {
  const s = String(text).trim().toLowerCase().replace(/(\d),(?=\d{3})/g, '$1'); // "1,250 gp" too
  if (/^\d+$/.test(s)) return Number(s) * VALUE.gp;
  const re = /(\d+)\s*(pp|gp|sp|cp)/g;
  let total = 0;
  let matched = '';
  for (const m of s.matchAll(re)) {
    total += Number(m[1]) * VALUE[m[2]];
    matched += m[0];
  }
  if (!total || matched.replace(/\s/g, '') !== s.replace(/\s/g, '')) {
    throw new GameError(`I couldn't read "${text}" as money. Try something like \`3 gp 5 sp\` or \`250 cp\`.`);
  }
  return total;
}
