// Hub projects: building levels and one-off upgrades the players vote on.
// Life of a project: available -> voting -> waiting_funds -> building -> built.
// A failed vote (or a DM cancel) sends it back to available.
import { GameError } from './errors.js';
import { findItem } from './inventory.js';
import { formatCoins, parseCoins } from './money.js';
import { requirePlayer } from './players.js';
import { addDays, gameDate } from './time.js';
import { addToHub, removeFromHub } from './hub.js';
import { transaction } from '../db/index.js';
import { unlockState } from './unlocks.js';

export const POLL_HOURS = 48;
// How many projects can be in each stage at once.
export const LIMITS = { polls: 2, queue: 1, building: 1 };
export const STATUS_LABEL = {
  available: 'Available', voting: 'Voting', waiting_funds: 'Approved, waiting for funds',
  building: 'Under construction', built: 'Built',
};

export function getProject(db, id) {
  return db.prepare('SELECT * FROM hub_projects WHERE id = ?').get(id);
}

// Exact name (any case), or an error that suggests close matches.
export function findProject(db, name) {
  const clean = String(name).trim();
  const exact = db.prepare('SELECT * FROM hub_projects WHERE lower(name) = lower(?)').get(clean);
  if (exact) return exact;
  const close = db.prepare('SELECT name FROM hub_projects WHERE name LIKE ? ORDER BY name LIMIT 5')
    .all(`%${clean}%`).map((r) => r.name);
  throw new GameError(close.length
    ? `There's no project called "${clean}". Did you mean: ${close.join(', ')}?`
    : `There's no project called "${clean}". See \`/projects\`.`);
}

export function getCosts(db, projectId) {
  return db.prepare(`
    SELECT i.id AS item_id, i.name, c.qty, COALESCE(h.qty, 0) AS have
    FROM project_costs c JOIN items i ON i.id = c.item_id
    LEFT JOIN hub_inventory h ON h.item_id = c.item_id
    WHERE c.project_id = ? ORDER BY i.name = 'Coins' DESC, i.name`).all(projectId);
}

export function formatCost(c) {
  return c.name === 'Coins' ? formatCoins(c.qty) : `${c.qty} ${c.name}`;
}

// What has to be built before this one can be proposed: the project that unlocks it, or the level below.
export function missingPrerequisite(db, project) {
  const u = unlockState(db, project.unlocked_by);
  if (u.state !== 'open') return u.project;
  if (!project.building || !project.level || project.level <= 1) return null;
  const prev = db.prepare('SELECT * FROM hub_projects WHERE building = ? AND level = ?')
    .get(project.building, project.level - 1);
  return prev && prev.status !== 'built' ? prev : null;
}

// Hidden from players: what waits for a project that hasn't started construction. That's its
// "unlocked by" project, and for a building level, the level before it (Forge 2 shows up once
// Forge 1 is being built, as locked, and opens when Forge 1 is done).
export function isHiddenProject(db, project) {
  if (project.status !== 'available') return false;
  if (unlockState(db, project.unlocked_by).state === 'hidden') return true;
  if (!project.building || !project.level || project.level <= 1) return false;
  const prev = db.prepare('SELECT status FROM hub_projects WHERE building = ? AND level = ?').get(project.building, project.level - 1);
  return Boolean(prev) && !['building', 'built'].includes(prev.status);
}

// For /projects. `search` matches part of the name; `status` filters.
export function listProjects(db, { search = '', status = null } = {}) {
  const rows = db.prepare(`SELECT * FROM hub_projects
    WHERE name LIKE ? AND (? IS NULL OR status = ?)
    ORDER BY CASE status WHEN 'voting' THEN 0 WHEN 'waiting_funds' THEN 1 WHEN 'building' THEN 2
      WHEN 'available' THEN 3 ELSE 4 END, building IS NULL, building, level, name`)
    .all(`%${search.trim()}%`, status, status);
  // waiting for a project that hasn't started construction: not shown at all yet
  return rows.filter((p) => !isHiddenProject(db, p))
    .map((p) => ({ ...p, costs: getCosts(db, p.id), blockedBy: missingPrerequisite(db, p) }));
}

const countStatus = (db, status) =>
  db.prepare('SELECT count(*) AS n FROM hub_projects WHERE status = ?').get(status).n;
const firstWithStatus = (db, status) =>
  db.prepare('SELECT * FROM hub_projects WHERE status = ? ORDER BY approved_at, id LIMIT 1').get(status);

// Polls open right now: proposals plus votes to cancel.
export function openPolls(db) {
  return countStatus(db, 'voting') +
    db.prepare('SELECT count(*) AS n FROM hub_projects WHERE cancel_poll_message_id IS NOT NULL').get().n;
}

function assertPollRoom(db) {
  if (openPolls(db) >= LIMITS.polls) {
    throw new GameError(`There are already ${LIMITS.polls} polls open. Wait until one of them ends.`);
  }
}

export function queueIsFull(db) {
  return countStatus(db, 'waiting_funds') >= LIMITS.queue;
}

function queueFullMessage(db) {
  const queued = firstWithStatus(db, 'waiting_funds');
  return `The queue is full: **${queued.name}** is already approved and waiting to be built. ` +
    'New projects can be approved once its construction starts.';
}

// ---- Voting ---------------------------------------------------------------

// Who may vote: registered players with at least one character, still in the server
// (banned players and PCs don't count). With `activeDays`, only those who used the bot in that many days.
export function eligibleVoterIds(db, { activeDays = null, now = new Date() } = {}) {
  const since = activeDays ? new Date(now.getTime() - activeDays * 86400000).toISOString() : null;
  return new Set(db.prepare(`SELECT DISTINCT p.discord_id FROM players p
    JOIN characters c ON c.player_id = p.id AND c.banned_at IS NULL
    WHERE p.banned_at IS NULL AND p.left_at IS NULL
      AND (? IS NULL OR p.last_active_at >= ?)`).all(since, since).map((r) => r.discord_id));
}

// Yes votes a poll needs right now: a share of the ACTIVE players with a character.
export function votesNeededNow(db, { fraction = 0.5, activeDays = null, now = new Date() } = {}) {
  return votesNeeded(eligibleVoterIds(db, { activeDays, now }).size, fraction);
}

// Yes votes needed: at least `fraction` of the eligible players, rounded up (minimum 1).
export function votesNeeded(eligible, fraction = 0.5) {
  return Math.max(1, Math.ceil(eligible * fraction));
}

// Checks a player may propose this project now. Returns the project.
export function checkProposal(db, discordId, projectName) {
  const player = requirePlayer(db, discordId);
  if (!eligibleVoterIds(db).has(discordId)) {
    throw new GameError('You need at least one character to propose projects. Add one with `/character add`.');
  }
  const project = findProject(db, projectName);
  if (isHiddenProject(db, project)) {
    throw new GameError(`There's no project called "${String(projectName).trim()}". See \`/projects\`.`);
  }
  if (project.status !== 'available') {
    throw new GameError(`**${project.name}** can't be proposed: it's ${STATUS_LABEL[project.status].toLowerCase()}.`);
  }
  const prev = missingPrerequisite(db, project);
  if (prev) throw new GameError(`**${prev.name}** has to be built first.`);
  assertPollRoom(db);
  if (queueIsFull(db)) throw new GameError(queueFullMessage(db));
  return { player, project };
}

// After the poll message is posted.
export function startVote(db, projectId, { playerId, channelId, messageId, endsAt }) {
  db.prepare(`UPDATE hub_projects SET status = 'voting', proposed_by = ?, poll_channel_id = ?,
    poll_message_id = ?, poll_ends_at = ? WHERE id = ? AND status = 'available'`)
    .run(playerId, channelId, messageId, endsAt.toISOString(), projectId);
}

function backToAvailable(db, projectId) {
  db.prepare(`UPDATE hub_projects SET status = 'available', proposed_by = NULL, poll_channel_id = NULL,
    poll_message_id = NULL, poll_ends_at = NULL, approved_at = NULL, build_finishes_on = NULL,
    cancel_poll_channel_id = NULL, cancel_poll_message_id = NULL, cancel_poll_ends_at = NULL WHERE id = ?`)
    .run(projectId);
}

function clearCancelPoll(db, projectId) {
  db.prepare(`UPDATE hub_projects SET cancel_poll_channel_id = NULL, cancel_poll_message_id = NULL,
    cancel_poll_ends_at = NULL WHERE id = ?`).run(projectId);
}

// Puts an approved project back to available. A running build gives its costs back to the hub.
function cancelApproved(db, p) {
  const refunded = p.status === 'building' ? getCosts(db, p.id) : [];
  for (const c of refunded) addToHub(db, c.item_id, c.qty);
  backToAvailable(db, p.id);
  return refunded;
}

// ---- Votes to cancel ----------------------------------------------------------------

// A player asks to cancel the queued project. Once it's paid and under construction it
// can't be cancelled by vote (only a DM can).
export function checkCancelProposal(db, discordId, projectName) {
  const player = requirePlayer(db, discordId);
  if (!eligibleVoterIds(db).has(discordId)) {
    throw new GameError('You need at least one character to start a vote. Add one with `/character add`.');
  }
  const project = findProject(db, projectName);
  if (project.status === 'building') {
    throw new GameError(`**${project.name}** is already paid for and under construction, so it can't be cancelled.`);
  }
  if (project.status !== 'waiting_funds') {
    throw new GameError(`Only the project in the queue can be cancelled. **${project.name}** is ` +
      `${STATUS_LABEL[project.status].toLowerCase()}.`);
  }
  if (project.cancel_poll_message_id) throw new GameError(`There's already a vote to cancel **${project.name}**.`);
  assertPollRoom(db);
  return { player, project };
}

export function startCancelVote(db, projectId, { channelId, messageId, endsAt }) {
  db.prepare(`UPDATE hub_projects SET cancel_poll_channel_id = ?, cancel_poll_message_id = ?, cancel_poll_ends_at = ?
    WHERE id = ? AND status = 'waiting_funds' AND cancel_poll_message_id IS NULL`)
    .run(channelId, messageId, endsAt.toISOString(), projectId);
}

// Same rules as a proposal. Outcomes: 'cancelled', 'kept', 'open', or 'gone' (the project
// was paid for and started, or was cancelled by a DM, while the vote ran).
export function countCancelVote(db, projectId, { yesVoterIds, closed = false, now = new Date(), fraction = 0.5, activeDays = null }) {
  return transaction(db, () => {
    const project = getProject(db, projectId);
    if (!project?.cancel_poll_message_id) return { outcome: 'gone', project };
    if (project.status !== 'waiting_funds') {
      clearCancelPoll(db, projectId);
      return { outcome: 'gone', project };
    }
    // Every player with a PC may vote; the threshold only counts the active ones.
    const voters = eligibleVoterIds(db, { now });
    const yes = [...new Set(yesVoterIds)].filter((id) => voters.has(id)).length;
    const eligible = eligibleVoterIds(db, { activeDays, now });
    const needed = votesNeeded(eligible.size, fraction);
    if (yes >= needed) {
      backToAvailable(db, projectId);
      return { outcome: 'cancelled', project, yes, needed };
    }
    if (closed || (project.cancel_poll_ends_at && now >= new Date(project.cancel_poll_ends_at))) {
      clearCancelPoll(db, projectId);
      return { outcome: 'kept', project, yes, needed };
    }
    return { outcome: 'open', project, yes, needed };
  });
}

export function approve(db, projectId, now = new Date()) {
  db.prepare(`UPDATE hub_projects SET status = 'waiting_funds', approved_at = ? WHERE id = ?`)
    .run(now.toISOString(), projectId);
}

// Counts a poll. `yesVoterIds` are the Discord ids that voted yes; only eligible ones count.
// `closed` is true when Discord says the poll is over. Returns the outcome:
// 'approved' (enough yes votes), 'rejected' (closed without enough), 'queue_full' (enough
// votes, but another project took the queue spot first; it can be proposed again), or 'open'.
export function countVote(db, projectId, { yesVoterIds, closed = false, now = new Date(), fraction = 0.5, activeDays = null }) {
  return transaction(db, () => {
    const project = getProject(db, projectId);
    if (project?.status !== 'voting') return { outcome: 'gone', project };
    // Every player with a PC may vote; the threshold only counts the active ones.
    const voters = eligibleVoterIds(db, { now });
    const yes = [...new Set(yesVoterIds)].filter((id) => voters.has(id)).length;
    const eligible = eligibleVoterIds(db, { activeDays, now });
    const needed = votesNeeded(eligible.size, fraction);
    let outcome = 'open';
    if (yes >= needed && queueIsFull(db)) {
      backToAvailable(db, projectId);
      outcome = 'queue_full';
    } else if (yes >= needed) {
      approve(db, projectId, now);
      outcome = 'approved';
    } else if (closed || (project.poll_ends_at && now >= new Date(project.poll_ends_at))) {
      backToAvailable(db, projectId);
      outcome = 'rejected';
    }
    return { outcome, project, yes, needed, eligible: eligible.size };
  });
}

// ---- Funding and building ---------------------------------------------------

// The queued project is paid from the hub fund and starts construction as soon as the fund
// has everything it needs and nothing else is under construction.
export function startFundedProjects(db, { now = new Date(), timezone, resetHour } = {}) {
  return transaction(db, () => {
    const started = [];
    let free = LIMITS.building - countStatus(db, 'building');
    const waiting = db.prepare(`SELECT * FROM hub_projects WHERE status = 'waiting_funds'
      ORDER BY approved_at, id`).all();
    for (const p of waiting) {
      if (free <= 0) break;
      const costs = getCosts(db, p.id);
      if (costs.some((c) => c.have < c.qty)) continue;
      for (const c of costs) removeFromHub(db, c.item_id, c.qty);
      const finishesOn = addDays(gameDate(now, timezone, resetHour), p.build_days);
      db.prepare(`UPDATE hub_projects SET status = 'building', build_finishes_on = ? WHERE id = ?`)
        .run(finishesOn, p.id);
      started.push({ ...p, status: 'building', build_finishes_on: finishesOn, costs });
      free--;
    }
    return started;
  });
}

// Builds whose finish day has come become built.
export function finishBuilds(db, { now = new Date(), timezone, resetHour } = {}) {
  const today = gameDate(now, timezone, resetHour);
  return transaction(db, () => {
    const done = db.prepare(`SELECT * FROM hub_projects WHERE status = 'building' AND build_finishes_on <= ?`)
      .all(today);
    for (const p of done) db.prepare(`UPDATE hub_projects SET status = 'built' WHERE id = ?`).run(p.id);
    // a vote to cancel it, if any, is left for the watcher to close
    return done;
  });
}

// What's under construction right now, if anything.
export function currentBuild(db) {
  return firstWithStatus(db, 'building') ?? null;
}

// What's missing for the first project in the funding queue (for messages).
export function fundingShortfall(db, projectId) {
  return getCosts(db, projectId).filter((c) => c.have < c.qty)
    .map((c) => ({ ...c, missing: c.qty - c.have }));
}

// ---- DM tools -----------------------------------------------------------------

export function addProject(db, { name, building = null, level = null, buildDays = 1, description = null }) {
  const clean = String(name).trim();
  if (!clean) throw new GameError('The project needs a name.');
  if ((building == null) !== (level == null)) {
    throw new GameError('A building level needs both a building and a level. Leave both empty for a one-off upgrade.');
  }
  if (!Number.isInteger(buildDays) || buildDays < 1) throw new GameError('Build days must be a whole number of 1 or more.');
  if (db.prepare('SELECT 1 FROM hub_projects WHERE lower(name) = lower(?)').get(clean)) {
    throw new GameError(`There's already a project called "${clean}".`);
  }
  if (building != null && db.prepare('SELECT 1 FROM hub_projects WHERE building = ? AND level = ?').get(building, level)) {
    throw new GameError(`${building} level ${level} already exists.`);
  }
  db.prepare(`INSERT INTO hub_projects (name, building, level, description, build_days)
    VALUES (?, ?, ?, ?, ?)`).run(clean, building, level, description, buildDays);
  return findProject(db, clean);
}

export function editProject(db, name, { description, buildDays } = {}) {
  const p = findProject(db, name);
  if (buildDays != null && (!Number.isInteger(buildDays) || buildDays < 1)) {
    throw new GameError('Build days must be a whole number of 1 or more.');
  }
  db.prepare(`UPDATE hub_projects SET description = COALESCE(?, description),
    build_days = COALESCE(?, build_days) WHERE id = ?`).run(description ?? null, buildDays ?? null, p.id);
  return getProject(db, p.id);
}

// Sets one cost line. qty 0 removes it. Gold amounts accept money text ("50 gp").
export function setCost(db, projectName, itemName, amount) {
  return transaction(db, () => {
    const p = findProject(db, projectName);
    if (['building', 'built'].includes(p.status)) {
      throw new GameError(`**${p.name}** is already ${p.status === 'built' ? 'built' : 'paid for'}; its costs can't change.`);
    }
    const item = findItem(db, itemName);
    const text = String(amount).trim();
    let qty;
    if (text === '0') qty = 0;
    else if (item.name === 'Coins') qty = parseCoins(text);
    else {
      qty = Number(text);
      if (!Number.isInteger(qty) || qty < 0) throw new GameError('The amount must be a whole number (0 removes the cost).');
    }
    if (qty === 0) db.prepare('DELETE FROM project_costs WHERE project_id = ? AND item_id = ?').run(p.id, item.id);
    else {
      db.prepare(`INSERT INTO project_costs (project_id, item_id, qty) VALUES (?, ?, ?)
        ON CONFLICT (project_id, item_id) DO UPDATE SET qty = excluded.qty`).run(p.id, item.id, qty);
    }
    return { project: p, item, qty, costs: getCosts(db, p.id) };
  });
}

export function removeProject(db, name) {
  return transaction(db, () => {
    const p = findProject(db, name);
    if (p.status !== 'available') {
      throw new GameError(`Only available projects can be removed. Use \`/dm project cancel\` first.`);
    }
    const waiting = ['items', 'recipes', 'areas', 'shops', 'hub_projects'].flatMap((t) =>
      db.prepare(`SELECT name FROM ${t} WHERE unlocked_by = ? ORDER BY name`).all(p.id).map((r) => r.name));
    if (waiting.length) {
      throw new GameError(`**${p.name}** unlocks ${waiting.slice(0, 5).join(', ')}${waiting.length > 5 ? ` and ${waiting.length - 5} more` : ''}. ` +
        'Change what unlocks them first.');
    }
    db.prepare('DELETE FROM project_costs WHERE project_id = ?').run(p.id);
    db.prepare('DELETE FROM hub_projects WHERE id = ?').run(p.id);
    return p;
  });
}

// Skip the vote. `channelId` is where to announce it if there was no poll.
export function dmApprove(db, name, { now = new Date(), channelId = null } = {}) {
  const p = findProject(db, name);
  if (!['available', 'voting'].includes(p.status)) {
    throw new GameError(`**${p.name}** is already ${STATUS_LABEL[p.status].toLowerCase()}.`);
  }
  if (queueIsFull(db)) throw new GameError(queueFullMessage(db));
  approve(db, p.id, now);
  db.prepare('UPDATE hub_projects SET poll_channel_id = COALESCE(poll_channel_id, ?) WHERE id = ?').run(channelId, p.id);
  return { ...p, wasVoting: p.status === 'voting' };
}

// Stop a vote, an approval or a build. A running build gives its costs back to the hub.
export function dmCancel(db, name) {
  return transaction(db, () => {
    const p = findProject(db, name);
    if (p.status === 'available' || p.status === 'built') {
      throw new GameError(`**${p.name}** is ${p.status}; there's nothing to cancel.`);
    }
    if (p.status === 'voting') {
      backToAvailable(db, p.id);
      return { project: p, refunded: [] };
    }
    return { project: p, refunded: cancelApproved(db, p) };
  });
}

// Finish a build now.
export function dmFinish(db, name) {
  const p = findProject(db, name);
  if (p.status !== 'building') throw new GameError(`**${p.name}** isn't under construction.`);
  db.prepare(`UPDATE hub_projects SET status = 'built' WHERE id = ?`).run(p.id);
  return p;
}

// "50 gp; 10 Granite; 5 Iron Ingot" -> [{ itemName, amount }]. Used by the catalog file and the DM form.
export function parseCostList(text) {
  return String(text ?? '').split(/[;\n]/).map((s) => s.trim()).filter(Boolean).map((part) => {
    if (/^\d+\s*(pp|gp|sp|cp)\b/i.test(part)) return { itemName: 'Coins', amount: part };
    const m = part.match(/^(\d+)\s*x?\s+(.+)$/i);
    if (!m) throw new GameError(`I couldn't read the cost "${part}". Write it like \`50 gp; 10 Granite; 5 Iron Ingot\`.`);
    return { itemName: m[2], amount: m[1] };
  });
}

// "Forge 2" -> { building: 'Forge', level: 2 }; "" -> one-off upgrade
export function parseBuildingLevel(text) {
  const t = String(text ?? '').trim();
  if (!t) return { building: null, level: null };
  const m = t.match(/^(.+?)\s+(?:level\s+|lvl\s*|l)?(\d+)$/i);
  if (!m) throw new GameError(`Write the building and level like \`Forge 2\`, or leave it empty for a one-off upgrade.`);
  return { building: m[1].trim(), level: Number(m[2]) };
}

// The DM form: creates a project (id null) or updates one, costs included, all or nothing.
export function saveProjectForm(db, id, { name, buildingLevel, days, description, effects, costs }) {
  return transaction(db, () => {
    const { building, level } = parseBuildingLevel(buildingLevel);
    const buildDays = Number(String(days).trim());
    if (!Number.isInteger(buildDays) || buildDays < 1) throw new GameError('Build days must be a whole number of 1 or more.');
    const lines = costs === undefined ? null : parseCostList(costs); // undefined: leave the costs as they are
    let p;
    if (id == null) {
      p = addProject(db, { name, building, level, buildDays, description: description?.trim() || null });
    } else {
      p = getProject(db, id);
      if (!p) throw new GameError('That project no longer exists.');
      const clean = String(name).trim();
      if (!clean) throw new GameError('The project needs a name.');
      if (db.prepare('SELECT 1 FROM hub_projects WHERE lower(name) = lower(?) AND id != ?').get(clean, id)) {
        throw new GameError(`There's already a project called "${clean}".`);
      }
      if (building != null && db.prepare('SELECT 1 FROM hub_projects WHERE building = ? AND level = ? AND id != ?')
        .get(building, level, id)) throw new GameError(`${building} level ${level} already exists.`);
      db.prepare(`UPDATE hub_projects SET name = ?, building = ?, level = ?, build_days = ?, description = ?
        WHERE id = ?`).run(clean, building, level, buildDays, description?.trim() || null, id);
    }
    if (effects !== undefined) {
      db.prepare('UPDATE hub_projects SET effects = ? WHERE id = ?').run(String(effects ?? '').trim().slice(0, 1000) || null, p.id);
    }
    const current = getProject(db, p.id);
    if (lines === null) {
      // costs are set separately (the cost picker)
    } else if (['building', 'built'].includes(current.status)) {
      // Already paid: the cost lines must stay exactly the same
      const key = (list) => JSON.stringify(list.map((c) => [c.item_id, c.qty]).sort());
      const wanted = lines.map((c) => {
        const item = findItem(db, c.itemName);
        return { item_id: item.id, qty: item.name === 'Coins' ? parseCoins(c.amount) : Number(c.amount) };
      });
      if (key(wanted) !== key(getCosts(db, p.id))) {
        throw new GameError(`**${current.name}** is already paid for; its costs can't change.`);
      }
    } else {
      db.prepare('DELETE FROM project_costs WHERE project_id = ?').run(p.id);
      for (const c of lines) setCost(db, current.name, c.itemName, c.amount);
    }
    const after = getCosts(db, p.id);
    return { project: getProject(db, p.id), costs: after };
  });
}

// Replaces all the costs of a project at once (the cost picker). `list`: [{ item_id, qty }].
export function replaceCosts(db, projectId, list) {
  return transaction(db, () => {
    const p = getProject(db, projectId);
    if (!p) throw new GameError('That project no longer exists.');
    if (['building', 'built'].includes(p.status)) {
      throw new GameError(`**${p.name}** is already ${p.status === 'built' ? 'built' : 'paid for'}; its costs can't change.`);
    }
    db.prepare('DELETE FROM project_costs WHERE project_id = ?').run(p.id);
    for (const c of list) {
      if (!Number.isInteger(c.qty) || c.qty <= 0) throw new GameError('Every cost needs an amount above 0.');
      db.prepare('INSERT INTO project_costs (project_id, item_id, qty) VALUES (?, ?, ?)').run(p.id, c.item_id, c.qty);
    }
    return { project: p, costs: getCosts(db, p.id) };
  });
}

// ---- Loading the catalog file -----------------------------------------------------

// Adds the projects from db/data/projects.tsv that the database doesn't have yet.
// Existing projects (matched by name) are left alone, so DM edits are never overwritten.
export function loadProjects(db, rows) {
  return transaction(db, () => {
    const added = [];
    for (const r of rows) {
      if (db.prepare(`SELECT 1 FROM hub_projects WHERE lower(name) = lower(?) OR (building = ? AND level = ?)`)
        .get(r.name, r.building || null, r.level ? Number(r.level) : null)) continue;
      const p = addProject(db, {
        name: r.name, building: r.building || null, level: r.level ? Number(r.level) : null,
        buildDays: Number(r.build_days || 1), description: r.description || null,
      });
      for (const c of parseCostList(r.costs)) setCost(db, p.name, c.itemName, c.amount);
      if (r.effects) db.prepare('UPDATE hub_projects SET effects = ? WHERE id = ?').run(r.effects, p.id);
      added.push(p.name);
    }
    return added;
  });
}

