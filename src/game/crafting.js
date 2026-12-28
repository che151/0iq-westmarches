import { GameError } from './errors.js';
import { addItem, getQty } from './inventory.js';
import { assertCanAct, dayStartsAt, getStatus } from './actions.js';
import { addDays, nextReset } from './time.js';
import { transaction } from '../db/index.js';
import { lockedText, unlockState } from './unlocks.js';

function recipeRows(db) {
  return db.prepare(`
    SELECT r.id, r.name, r.category, r.days, r.requires, r.output_qty, r.unlocked_by, o.name AS output_name,
           i.id AS input_id, i.name AS input_name, ri.qty AS input_qty
    FROM recipes r JOIN items o ON o.id = r.output_item_id
    JOIN recipe_inputs ri ON ri.recipe_id = r.id JOIN items i ON i.id = ri.item_id
    ORDER BY r.category, r.name, i.name`).all();
}

// All recipes players can see, with their inputs, grouped:
// [{ id, name, category, days, requires, output_name, output_qty, inputs: [...], locked: project|null }]
// A recipe waiting for a hub project is left out until that project starts construction, then
// it's listed with `locked` set until the project is built. `all` includes the hidden ones too.
export function listRecipes(db, { all = false } = {}) {
  const byId = new Map();
  for (const row of recipeRows(db)) {
    if (!byId.has(row.id)) {
      const u = unlockState(db, row.unlocked_by);
      byId.set(row.id, { id: row.id, name: row.name, category: row.category, days: row.days,
        requires: row.requires, output_name: row.output_name, output_qty: row.output_qty, inputs: [],
        unlocked_by: row.unlocked_by, hidden: u.state === 'hidden', locked: u.state === 'locked' ? u.project : null });
    }
    byId.get(row.id).inputs.push({ id: row.input_id, name: row.input_name, qty: row.input_qty });
  }
  return [...byId.values()].filter((r) => all || !r.hidden);
}

// Recipes matching a search (recipe name, what it makes, an ingredient, or a category),
// each marked with what the player is missing. `onlyCraftable` keeps the ones they can make now.
export function findRecipes(db, playerId, search = '', { onlyCraftable = false } = {}) {
  const s = search.trim().toLowerCase();
  return listRecipes(db)
    .filter((r) => !s || r.name.toLowerCase().includes(s) || r.output_name.toLowerCase().includes(s)
      || r.category.toLowerCase().replace('_', ' ').includes(s)
      || r.inputs.some((i) => i.name.toLowerCase().includes(s)))
    .map((r) => {
      const missing = playerId == null ? [] : r.inputs
        .map((i) => ({ ...i, have: getQty(db, playerId, i.id) }))
        .filter((i) => i.have < i.qty);
      return { ...r, missing, canCraft: playerId != null && missing.length === 0 && !r.locked };
    })
    .filter((r) => !onlyCraftable || r.canCraft);
}

export function findRecipe(db, name) {
  const clean = name.trim();
  const recipe = listRecipes(db).find((r) => r.name.toLowerCase() === clean.toLowerCase());
  if (recipe) return recipe;
  const close = listRecipes(db).filter((r) => r.name.toLowerCase().includes(clean.toLowerCase()))
    .slice(0, 5).map((r) => r.name);
  throw new GameError(close.length
    ? `There's no recipe called "${clean}". Did you mean: ${close.join(', ')}?`
    : `There's no recipe called "${clean}". Use \`/recipes\` to see them all.`);
}

export function getRecipe(db, id) {
  const recipe = listRecipes(db).find((r) => r.id === Number(id));
  if (!recipe) throw new GameError('That recipe no longer exists.');
  return recipe;
}

// One craft at a time: a paused one has to be resumed or cancelled before starting another.
export function assertNoPausedCraft(status) {
  if (status.craft) { // possible with an extra action left
    throw new GameError(`You're already crafting **${status.craft.recipe_name}**, and only one craft fits at a time. You can still gather.`);
  }
  if (status.paused) {
    throw new GameError(`You have a paused craft: **${status.paused.recipe_name}**. ` +
      'Resume or cancel it in `/status` before starting another.');
  }
}

// Checks a craft could start now, without changing anything (for the confirm screen).
export function prepareCraft(db, discordId, recipeName, { now = new Date(), timezone, resetHour } = {}) {
  const status = getStatus(db, discordId, { now, timezone, resetHour });
  assertCanAct(status);
  assertNoPausedCraft(status);
  const recipe = findRecipe(db, recipeName);
  if (recipe.locked) throw new GameError(`${lockedText(recipe.locked)}, so **${recipe.name}** can't be made yet.`);
  const pid = status.player.id;
  const inputs = recipe.inputs.map((i) => ({ ...i, have: getQty(db, pid, i.id) }));
  const missing = inputs.filter((i) => i.have < i.qty);
  if (missing.length) {
    throw new GameError(`You're missing ingredients for **${recipe.name}**: ` +
      missing.map((m) => `${m.qty - m.have} ${m.name}`).join(', ') + '.');
  }
  const finishesOn = addDays(status.today, recipe.days);
  return { status, recipe: { ...recipe, inputs }, finishesOn,
    readyAt: dayStartsAt(finishesOn, { now, timezone, resetHour }) };
}

// Uses today's action: takes the ingredients now, delivers the result on the finish day.
// The player can't act again until it's done.
export function startCraft(db, discordId, recipeName, { now = new Date(), timezone, resetHour } = {}) {
  return transaction(db, () => {
    const { status, recipe } = prepareCraft(db, discordId, recipeName, { now, timezone, resetHour });
    const pid = status.player.id;
    for (const i of recipe.inputs) {
      db.prepare('UPDATE player_inventory SET qty = qty - ? WHERE player_id = ? AND item_id = ?').run(i.qty, pid, i.id);
    }
    db.prepare('DELETE FROM player_inventory WHERE player_id = ? AND qty = 0').run(pid);
    const finishesOn = addDays(status.today, recipe.days);
    db.prepare(`INSERT INTO actions (player_id, game_date, kind, recipe_id, finishes_on, done,
      started_on, started_at, total_days) VALUES (?, ?, 'craft', ?, ?, 0, ?, ?, ?)`)
      .run(pid, status.today, recipe.id, finishesOn, status.today, now.toISOString(), recipe.days);
    const after = getStatus(db, discordId, { now, timezone, resetHour });
    return { player: status.player, recipe, finishesOn, readyAt: after.craftReadyAt };
  });
}

// The player's unfinished craft. `actionId` comes from the button they pressed: an old message
// must not pause or cancel a newer craft.
function openCraft(status, actionId) {
  const craft = status.craft ?? status.paused;
  if (!craft || (actionId != null && craft.id !== Number(actionId))) {
    throw new GameError("That craft isn't in progress any more. Check `/status`.");
  }
  return craft;
}

// Pausing gives today's action back, so today doesn't count towards the craft.
export function pauseCraft(db, discordId, actionId, { now = new Date(), timezone, resetHour } = {}) {
  return transaction(db, () => {
    const status = getStatus(db, discordId, { now, timezone, resetHour });
    const craft = openCraft(status, actionId);
    if (craft.paused_on) throw new GameError(`**${craft.recipe_name}** is already paused.`);
    db.prepare('UPDATE actions SET paused_on = ?, days_left = ? WHERE id = ?').run(status.today, craft.days_left, craft.id);
    return getStatus(db, discordId, { now, timezone, resetHour });
  });
}

// Resuming uses today's action, so it needs to be free.
export function resumeCraft(db, discordId, actionId, { now = new Date(), timezone, resetHour } = {}) {
  return transaction(db, () => {
    const status = getStatus(db, discordId, { now, timezone, resetHour });
    const craft = openCraft(status, actionId);
    if (!craft.paused_on) throw new GameError(`**${craft.recipe_name}** isn't paused.`);
    assertCanAct(status);
    db.prepare('UPDATE actions SET paused_on = NULL, days_left = NULL, game_date = ?, finishes_on = ? WHERE id = ?')
      .run(status.today, addDays(status.today, craft.days_left), craft.id);
    return getStatus(db, discordId, { now, timezone, resetHour });
  });
}

export const FULL_REFUND_HOURS = 6;
export const LATE_REFUND_PERCENT = 60;

// What cancelling gives back: everything on the game day it was started or within 6 hours of starting
// (whichever ends later); after that 60% of each ingredient, rounded up.
export function cancelPreview(db, discordId, actionId, { now = new Date(), timezone, resetHour } = {}) {
  const status = getStatus(db, discordId, { now, timezone, resetHour });
  const craft = openCraft(status, actionId);
  const graceEnds = craft.started_at ? Date.parse(craft.started_at) + FULL_REFUND_HOURS * 3600000 : 0;
  const dayEnds = craft.started_on === status.today ? nextReset(now, timezone, resetHour).getTime() : 0;
  const fullUntil = Math.max(graceEnds, dayEnds);
  const full = now.getTime() < fullUntil;
  const refund = db.prepare(`SELECT i.id, i.name, ri.qty AS used FROM recipe_inputs ri JOIN items i ON i.id = ri.item_id
    WHERE ri.recipe_id = ? ORDER BY i.name`).all(craft.recipe_id)
    .map((i) => ({ ...i, qty: full ? i.used : Math.ceil((i.used * LATE_REFUND_PERCENT) / 100) }));
  return { status, craft, full, fullUntil: full ? new Date(fullUntil) : null, refund };
}

// Stops the craft for good, gives the refund, and frees today's action. `expectFull`: what the confirm
// screen promised, so nobody gets less than they agreed to if the time ran out in between.
export function cancelCraft(db, discordId, actionId, { expectFull = false, now = new Date(), timezone, resetHour } = {}) {
  return transaction(db, () => {
    const p = cancelPreview(db, discordId, actionId, { now, timezone, resetHour });
    if (expectFull && !p.full) {
      throw new GameError('The time for a full refund has just run out. Press Cancel craft again to see what you would get now.');
    }
    for (const i of p.refund) addItem(db, p.status.player.id, i.id, i.qty);
    db.prepare('UPDATE actions SET done = 1, cancelled_on = ? WHERE id = ?').run(p.status.today, p.craft.id);
    return p;
  });
}
