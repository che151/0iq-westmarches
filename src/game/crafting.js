import { GameError } from './errors.js';
import { getQty } from './inventory.js';
import { assertCanAct, dayStartsAt, getStatus } from './actions.js';
import { addDays } from './time.js';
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

// Checks a craft could start now, without changing anything (for the confirm screen).
export function prepareCraft(db, discordId, recipeName, { now = new Date(), timezone, resetHour } = {}) {
  const status = getStatus(db, discordId, { now, timezone, resetHour });
  assertCanAct(status);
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
    db.prepare(`INSERT INTO actions (player_id, game_date, kind, recipe_id, finishes_on, done)
      VALUES (?, ?, 'craft', ?, ?, 0)`).run(pid, status.today, recipe.id, finishesOn);
    const after = getStatus(db, discordId, { now, timezone, resetHour });
    return { player: status.player, recipe, finishesOn, readyAt: after.craftReadyAt };
  });
}
