// Gathering: an activity (foraging, mining…) has places, and each place has its own d100 table:
// a range of rolls gives an item and how many (from–to). A line without an item is a secret discovery.
// Places can wait for a hub project ("unlocked by"), like recipes do.
import { GameError } from './errors.js';
import { addItem, findItem } from './inventory.js';
import { assertCanAct, getStatus } from './actions.js';
import { getLocation, locationLabel } from './world.js';
import { lockedText, unlockState } from './unlocks.js';
import { transaction } from '../db/index.js';

export const d100 = () => 1 + Math.floor(Math.random() * 100);
export const between = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const MAX_QTY = 100;
export const SECRET = 'Secret discovery'; // how a line without an item is written in the table text

export const listActivities = (db) => db.prepare('SELECT * FROM activities ORDER BY rowid').all().map((a) => ({ ...a }));

export function getActivity(db, key) {
  const a = db.prepare('SELECT * FROM activities WHERE key = ?').get(String(key));
  if (!a) throw new GameError(`You can gather by ${listActivities(db).map((x) => x.key).join(' or ')}.`);
  return { ...a };
}

const withState = (db, a) => {
  const u = unlockState(db, a.unlocked_by);
  return { ...a, state: u.state, project: u.project };
};

// The places of an activity (or all). Players don't see the hidden ones, or new ones without a table
// yet; `all` includes them.
export function listAreas(db, { activity = null, all = false } = {}) {
  return db.prepare('SELECT * FROM areas WHERE ? IS NULL OR activity = ? ORDER BY activity, id').all(activity, activity)
    .map((a) => withState(db, a)).filter((a) => all || (a.state !== 'hidden' && getAreaRolls(db, a.id).length));
}

export function getArea(db, id) {
  const a = db.prepare('SELECT * FROM areas WHERE id = ?').get(Number(id));
  if (!a) throw new GameError('That gathering place no longer exists.');
  return withState(db, a);
}

export function getAreaRolls(db, areaId) {
  return db.prepare(`SELECT r.*, i.name AS item_name, i.rarity FROM area_rolls r LEFT JOIN items i ON i.id = r.item_id
    WHERE r.area_id = ? ORDER BY r.roll_from`).all(Number(areaId)).map((r) => ({ ...r }));
}

// Uses today's action to roll on a place's table. Without `areaId`: the activity's first open place.
// Returns what was found.
export function gather(db, discordId, activityKey, {
  areaId = null, now = new Date(), timezone, resetHour, roll = d100, amount = between } = {}) {
  const activity = getActivity(db, activityKey);
  return transaction(db, () => {
    const status = getStatus(db, discordId, { now, timezone, resetHour });
    assertCanAct(status);
    const area = areaId != null ? getArea(db, areaId) : listAreas(db, { activity: activity.key }).find((a) => a.state === 'open');
    if (!area || area.state === 'hidden' || area.activity !== activity.key) throw new GameError(`There's nowhere open for ${activity.name.toLowerCase()} there.`);
    if (area.state === 'locked') throw new GameError(`**${area.name}**: ${lockedText(area.project)}.`);
    const n = roll();
    const entry = getAreaRolls(db, area.id).find((r) => n >= r.roll_from && n <= r.roll_to);
    if (!entry) throw new GameError(`**${area.name}** isn't ready yet: its table has no result for some rolls. Your action wasn't used. Please tell a DM.`);
    const item = entry.item_id ? db.prepare('SELECT id, name, rarity, category, description FROM items WHERE id = ?').get(entry.item_id) : null;
    const qty = item ? amount(entry.qty_min, entry.qty_max) : 0;
    const actionId = db.prepare(`INSERT INTO actions (player_id, game_date, kind, source, area_id, item_id, qty)
      VALUES (?, ?, 'gather', ?, ?, ?, ?)`).run(status.player.id, status.today, activity.key, area.id, item?.id ?? null, qty).lastInsertRowid;
    if (item) addItem(db, status.player.id, item.id, qty);
    const discovery = item ? null : db.prepare('INSERT INTO discoveries (player_id, action_id, area_id, found_at) VALUES (?, ?, ?, ?)')
      .run(status.player.id, actionId, area.id, now.toISOString()).lastInsertRowid;
    return { player: status.player, activity, area, discoveryId: discovery, roll: n, qty, resetAt: status.resetAt, item: item && { ...item }, secret: !item };
  });
}

// ---- Editing (DMs and admins) -------------------------------------------------------

const cleanText = (value, max) => String(value ?? '').trim().slice(0, max);

export function addActivity(db, { name, verb, emoji }) {
  const n = cleanText(name, 30);
  const v = cleanText(verb, 20) || n;
  if (!n) throw new GameError('The activity needs a name.');
  const key = n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!key) throw new GameError('Use some letters in the name.');
  if (db.prepare('SELECT 1 FROM activities WHERE key = ? OR lower(name) = lower(?)').get(key, n)) throw new GameError(`There's already an activity called "${n}".`);
  if (listActivities(db).length >= 10) throw new GameError('There can be at most 10 activities.');
  db.prepare('INSERT INTO activities (key, name, emoji, verb) VALUES (?, ?, ?, ?)').run(key, n, cleanText(emoji, 8) || '🧺', v);
  return getActivity(db, key);
}

function cleanAreaName(db, name, exceptId = null) {
  const n = cleanText(name, 60);
  if (!n) throw new GameError('The place needs a name.');
  if (db.prepare('SELECT 1 FROM areas WHERE lower(name) = lower(?) AND id IS NOT ?').get(n, exceptId)) throw new GameError(`There's already a gathering place called "${n}".`);
  return n;
}

// A new place starts with an empty table. Players see it once it has one.
export function addArea(db, { activity, name, description }) {
  const a = getActivity(db, activity);
  if (listAreas(db, { all: true }).length >= 25) throw new GameError('There can be at most 25 gathering places.');
  const id = db.prepare('INSERT INTO areas (activity, name, description) VALUES (?, ?, ?)')
    .run(a.key, cleanAreaName(db, name), cleanText(description, 300) || null).lastInsertRowid;
  return getArea(db, id);
}

export function updateArea(db, id, { name, description }) {
  const a = getArea(db, id);
  db.prepare('UPDATE areas SET name = ?, description = ? WHERE id = ?').run(cleanAreaName(db, name, a.id), cleanText(description, 300) || null, a.id);
  return getArea(db, id);
}

export function setAreaLocation(db, id, locationId) {
  const a = getArea(db, id);
  if (locationId != null) getLocation(db, locationId);
  db.prepare('UPDATE areas SET location_id = ? WHERE id = ?').run(locationId ?? null, a.id);
  return getArea(db, id);
}

export const areaLocation = (db, area) => locationLabel(db, area.location_id);

// Past actions keep what was found; they only forget the place.
export function deleteArea(db, id) {
  return transaction(db, () => {
    const a = getArea(db, id);
    db.prepare('UPDATE actions SET area_id = NULL WHERE area_id = ?').run(a.id);
    db.prepare('DELETE FROM areas WHERE id = ?').run(a.id);
    return a;
  });
}

const range = (a, b) => (a === b ? `${a}` : `${a}-${b}`);

// The table as text, one line per result: "1-10 Copper Ore x1-3". This is what the edit form shows.
export function tableText(db, areaId) {
  return getAreaRolls(db, areaId).map((r) => `${range(r.roll_from, r.roll_to)} ` +
    (r.item_id ? `${r.item_name} x${range(r.qty_min, r.qty_max)}` : SECRET)).join('\n');
}

// Reads that text back. Every roll from 1 to 100 must appear exactly once.
export function parseTable(db, text) {
  const problems = [];
  const rows = [];
  for (const raw of String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean)) {
    const m = raw.match(/^(\d+)(?:\s*[-–]\s*(\d+))?\s*[:.]?\s+(.+?)(?:\s+[x×]\s*(\d+)(?:\s*[-–]\s*(\d+))?)?$/i);
    if (!m) { problems.push(`I can't read "${raw}". Write it like \`1-10 Copper Ore x1-3\`.`); continue; }
    const from = Number(m[1]);
    const to = Number(m[2] ?? m[1]);
    const min = Number(m[4] ?? 1);
    const max = Number(m[5] ?? m[4] ?? 1);
    if (from < 1 || to > 100 || from > to) { problems.push(`"${raw}": the rolls go from 1 to 100, lowest first.`); continue; }
    if (min < 1 || max < min || max > MAX_QTY) { problems.push(`"${raw}": the amounts go from 1 to ${MAX_QTY}, lowest first.`); continue; }
    let itemId = null;
    if (m[3].toLowerCase() !== SECRET.toLowerCase()) {
      try {
        const item = findItem(db, m[3]);
        if (item.name === 'Coins') throw new GameError(`"${raw}": gold can't be gathered.`);
        itemId = item.id;
      } catch (err) {
        if (!(err instanceof GameError)) throw err;
        problems.push(err.message);
        continue;
      }
    }
    rows.push({ from, to, itemId, min: itemId ? min : 1, max: itemId ? max : 1 });
  }
  if (!problems.length) {
    const count = Array(101).fill(0);
    for (const r of rows) for (let n = r.from; n <= r.to; n++) count[n]++;
    const list = (test) => {
      const out = [];
      for (let n = 1; n <= 100; n++) {
        if (!test(count[n])) continue;
        const start = n;
        while (n < 100 && test(count[n + 1])) n++;
        out.push(range(start, n));
      }
      return out.join(', ');
    };
    const none = list((c) => c === 0);
    const twice = list((c) => c > 1);
    if (none) problems.push(`Nothing for these rolls: ${none}.`);
    if (twice) problems.push(`More than one result for these rolls: ${twice}.`);
  }
  if (problems.length) {
    throw new GameError(problems.slice(0, 5).join('\n') + (problems.length > 5 ? `\n…and ${problems.length - 5} more.` : ''));
  }
  return rows.sort((a, b) => a.from - b.from);
}

export function setTable(db, areaId, text) {
  return transaction(db, () => {
    const area = getArea(db, areaId);
    const rows = parseTable(db, text);
    db.prepare('DELETE FROM area_rolls WHERE area_id = ?').run(area.id);
    const insert = db.prepare('INSERT INTO area_rolls (area_id, roll_from, roll_to, item_id, qty_min, qty_max) VALUES (?, ?, ?, ?, ?, ?)');
    for (const r of rows) insert.run(area.id, r.from, r.to, r.itemId, r.min, r.max);
    return area;
  });
}

// One line of the table: another item, or another amount. Its rolls stay the same.
export function setTableLine(db, areaId, rollFrom, { item, amount }) {
  const area = getArea(db, areaId);
  const lines = getAreaRolls(db, area.id);
  const line = lines.find((r) => r.roll_from === Number(rollFrom));
  if (!line) throw new GameError('That line of the table has changed. Open the place again.');
  const changed = `${range(line.roll_from, line.roll_to)} ${cleanText(item, 60)}${cleanText(amount, 12) ? ` x${cleanText(amount, 12).replace(/^[x×]\s*/i, '')}` : ''}`;
  const text = tableText(db, area.id).split('\n').map((l, i) => (lines[i] === line ? changed : l)).join('\n');
  return setTable(db, area.id, text);
}
