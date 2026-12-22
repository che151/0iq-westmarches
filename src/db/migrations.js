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
  {
    version: 4,
    name: 'quest board',
    sql: `
      CREATE TABLE quests (
        id          INTEGER PRIMARY KEY,
        dm_discord_id TEXT NOT NULL,           -- who wrote it
        status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','closed')),
        title       TEXT,
        giver       TEXT,                      -- the quest giver, in-world
        description TEXT,
        type        TEXT,
        continent   TEXT,
        min_players INTEGER, max_players INTEGER,
        min_level   INTEGER, max_level   INTEGER,
        session_at  TEXT,                      -- ISO time of the session, if set
        reward      TEXT,
        channel_id  TEXT, message_id TEXT,     -- the public post
        created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE quest_signups (
        quest_id     INTEGER NOT NULL REFERENCES quests(id) ON DELETE CASCADE,
        player_id    INTEGER NOT NULL REFERENCES players(id),
        character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL,
        status       TEXT NOT NULL DEFAULT 'in' CHECK (status IN ('in','denied')),
        signed_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (quest_id, player_id)
      );`,
  },
  {
    version: 5,
    name: 'quest time zone',
    // the time zone the DM picked the session time in, so the picker shows it back the same way
    sql: 'ALTER TABLE quests ADD COLUMN timezone TEXT;',
  },
  {
    version: 6,
    name: 'bans and the staff log',
    sql: `
      ALTER TABLE players ADD COLUMN banned_at TEXT;      -- set: can't use the bot as a player
      ALTER TABLE players ADD COLUMN ban_reason TEXT;
      ALTER TABLE characters ADD COLUMN banned_at TEXT;   -- set: can't sign up for quests or count as a PC
      ALTER TABLE characters ADD COLUMN ban_reason TEXT;
      CREATE TABLE staff_log (                            -- what DMs and admins did, newest last
        id        INTEGER PRIMARY KEY,
        at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        actor_id  TEXT NOT NULL,                          -- Discord id of the DM/admin
        action    TEXT NOT NULL,                          -- e.g. 'give', 'ban player'
        target_id TEXT,                                   -- Discord id of the player, if any
        details   TEXT
      );`,
  },
  {
    version: 7,
    name: 'quest events',
    sql: 'ALTER TABLE quests ADD COLUMN event_id TEXT;', // the Discord server event for the session
  },
  {
    version: 8,
    name: 'active players and over-full quests',
    sql: `
      ALTER TABLE players ADD COLUMN last_active_at TEXT;  -- ISO time of their last command or button
      ALTER TABLE players ADD COLUMN left_at TEXT;         -- ISO time we noticed they left the Discord server
      -- everyone who already plays starts out active, so the first votes after the update still work
      UPDATE players SET last_active_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
      ALTER TABLE quests ADD COLUMN over_cap_notified INTEGER NOT NULL DEFAULT 0;  -- DM told it went over max players
      ALTER TABLE quests ADD COLUMN cap_reminder_sent INTEGER NOT NULL DEFAULT 0;  -- the week-before reminder went out`,
  },
  {
    version: 9,
    name: 'settings and undo in the staff log',
    sql: `
      CREATE TABLE settings (               -- changed from the settings wizard; win over .env
        key   TEXT PRIMARY KEY,
        value TEXT                          -- as typed; NULL = deliberately empty (e.g. no channel)
      );
      ALTER TABLE staff_log ADD COLUMN undo TEXT;       -- JSON: how to reverse it, if it can be
      ALTER TABLE staff_log ADD COLUMN undone_at TEXT;  -- set once someone pressed Undo
      CREATE INDEX staff_log_target ON staff_log(target_id);`,
  },
  {
    version: 10,
    name: 'world locations, item origins and unlocks',
    sql: `
      CREATE TABLE world_locations (        -- continents, and the places inside them (any depth)
        id            INTEGER PRIMARY KEY,
        name          TEXT NOT NULL,
        type          TEXT NOT NULL,          -- Continent, City, Town, Settlement, Region, Dungeon…
        parent_id     INTEGER REFERENCES world_locations(id),  -- NULL for a continent
        dm_discord_id TEXT                    -- who runs it; NULL = the parent's DM
      );
      INSERT INTO world_locations (name, type) VALUES
        ('Drakmora', 'Continent'), ('Vaelthoria', 'Continent'), ('Veylmoor', 'Continent'), ('The Hub', 'Hub');
      ALTER TABLE items ADD COLUMN origin_id INTEGER REFERENCES world_locations(id);    -- where it comes from
      -- Hidden until this project starts construction, then shown as locked until it's built.
      ALTER TABLE items ADD COLUMN unlocked_by INTEGER REFERENCES hub_projects(id);
      ALTER TABLE recipes ADD COLUMN unlocked_by INTEGER REFERENCES hub_projects(id);
      ALTER TABLE hub_projects ADD COLUMN unlocked_by INTEGER REFERENCES hub_projects(id);
      ALTER TABLE hub_projects ADD COLUMN effects TEXT;  -- what it does once built (free text for now)
      ALTER TABLE quests ADD COLUMN location_id INTEGER REFERENCES world_locations(id);
      UPDATE quests SET location_id = (SELECT id FROM world_locations w WHERE lower(w.name) = lower(quests.continent))
        WHERE continent IS NOT NULL;`,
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
