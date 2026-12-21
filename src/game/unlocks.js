// "Unlocked by": recipes, items, projects (and later gathering places and shops) can wait for a hub project.
// Until that project starts construction, the thing is hidden. While it's being built, it shows as
// locked ("unlocks when X is built"). Once built, it's available.

// 'open' | 'locked' | 'hidden', and the project it waits for.
export function unlockState(db, projectId) {
  if (projectId == null) return { state: 'open', project: null };
  const project = db.prepare('SELECT id, name, status FROM hub_projects WHERE id = ?').get(projectId);
  if (!project || project.status === 'built') return { state: 'open', project };
  return { state: project.status === 'building' ? 'locked' : 'hidden', project };
}

export const lockedText = (project) => `🔒 Unlocks when **${project.name}** is built`;
