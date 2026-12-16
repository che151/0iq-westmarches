// Changes to the database after the first version. Each runs once, in order, on startup
// (and on a fresh build), tracked by SQLite's user_version. Never edit an old entry: add a new one.
export const migrations = [
  {
    version: 1,
    name: 'contributions log',
    sql: `
      CREATE TABLE IF NOT EXISTS contributions (
        id        INTEGER PRIMARY KEY,
        player_id INTEGER NOT NULL REFERENCES players(id),
        item_id   INTEGER NOT NULL REFERENCES items(id),   -- Coins for gold
        qty       INTEGER NOT NULL CHECK (qty > 0),
        at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS contributions_player ON contributions(player_id);`,
  },
  {
    version: 2,
    name: 'project polls',
    sql: `
      ALTER TABLE hub_projects ADD COLUMN poll_channel_id TEXT;  -- where the poll was posted
      ALTER TABLE hub_projects ADD COLUMN poll_ends_at TEXT;     -- ISO time the poll closes
      ALTER TABLE hub_projects ADD COLUMN approved_at TEXT;      -- ISO time; funds are spent in this order`,
  },
  {
    version: 3,
    name: 'cancel polls',
    sql: `
      ALTER TABLE hub_projects ADD COLUMN cancel_poll_channel_id TEXT;  -- a players' vote to cancel an
      ALTER TABLE hub_projects ADD COLUMN cancel_poll_message_id TEXT;  -- approved project (queued or
      ALTER TABLE hub_projects ADD COLUMN cancel_poll_ends_at TEXT;     -- under construction)`,
  },
];

export function migrate(db) {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  for (const m of migrations) {
    if (m.version <= current) continue;
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.version}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Database update ${m.version} (${m.name}) failed: ${err.message}`);
    }
  }
}
