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
  {
    version: 11,
    name: 'pause and cancel crafts, evening reminder',
    // The table is rebuilt because "one action per day" has to skip paused and cancelled crafts
    // (they give the day back), and SQLite can't change a UNIQUE rule in place.
    sql: `
      CREATE TABLE actions_new (
        id           INTEGER PRIMARY KEY,
        player_id    INTEGER NOT NULL REFERENCES players(id),
        game_date    TEXT NOT NULL,                     -- the day it used; for a craft, when it (re)started
        kind         TEXT NOT NULL CHECK (kind IN ('gather','craft')),
        source       TEXT,                              -- gather: forage or mining
        item_id      INTEGER REFERENCES items(id),      -- gather: what was found
        qty          INTEGER,
        recipe_id    INTEGER REFERENCES recipes(id),    -- craft: what is being made
        finishes_on  TEXT,                              -- craft: the day it's delivered (out of date while paused)
        done         INTEGER NOT NULL DEFAULT 1,        -- craft: 0 until delivered or cancelled
        started_on   TEXT,                              -- craft: game day it was first started
        started_at   TEXT,                              -- craft: the exact moment (ISO), for the refund rule
        total_days   INTEGER,                           -- craft: days it takes in all
        paused_on    TEXT,                              -- craft: game day it was paused; NULL = running
        days_left    INTEGER,                           -- craft: days still to go, while paused
        cancelled_on TEXT,                              -- craft: game day the player cancelled it
        CHECK (kind = 'gather' OR (recipe_id IS NOT NULL AND finishes_on IS NOT NULL)),
        CHECK (paused_on IS NULL OR days_left IS NOT NULL)
      );
      INSERT INTO actions_new (id, player_id, game_date, kind, item_id, qty, recipe_id, finishes_on, done, started_on, total_days)
        SELECT id, player_id, game_date, kind, item_id, qty, recipe_id, finishes_on, done,
          CASE kind WHEN 'craft' THEN game_date END,
          CASE kind WHEN 'craft' THEN (SELECT days FROM recipes r WHERE r.id = recipe_id) END
        FROM actions;
      DROP TABLE actions;
      ALTER TABLE actions_new RENAME TO actions;
      -- at most one unfinished craft per player, running or paused
      CREATE UNIQUE INDEX one_open_craft ON actions(player_id) WHERE done = 0;
      CREATE UNIQUE INDEX one_action_per_day ON actions(player_id, game_date)
        WHERE paused_on IS NULL AND cancelled_on IS NULL;
      ALTER TABLE players ADD COLUMN remind INTEGER NOT NULL DEFAULT 0;  -- wants the evening reminder
      ALTER TABLE players ADD COLUMN reminded_on TEXT;                   -- last game day it was handled`,
  },
  {
    version: 12,
    name: 'gathering places',
    // The places and their tables are filled in from db/data/ (see src/db/catalog.js).
    sql: `
      CREATE TABLE activities (             -- ways to gather: foraging, mining…
        key   TEXT PRIMARY KEY,             -- kept in actions.source
        name  TEXT NOT NULL UNIQUE,         -- 'Foraging'
        emoji TEXT NOT NULL,
        verb  TEXT NOT NULL                 -- the button: 'Forage'
      );
      INSERT INTO activities (key, name, emoji, verb) VALUES
        ('forage', 'Foraging', '🌿', 'Forage'), ('mining', 'Mining', '⛏️', 'Mine');
      CREATE TABLE areas (                  -- where to do it, each with its own d100 table
        id          INTEGER PRIMARY KEY,
        activity    TEXT NOT NULL REFERENCES activities(key),
        name        TEXT NOT NULL UNIQUE,
        description TEXT,
        unlocked_by INTEGER REFERENCES hub_projects(id),
        location_id INTEGER REFERENCES world_locations(id)
      );
      CREATE TABLE area_rolls (
        area_id   INTEGER NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
        roll_from INTEGER NOT NULL CHECK (roll_from BETWEEN 1 AND 100),
        roll_to   INTEGER NOT NULL CHECK (roll_to BETWEEN roll_from AND 100),
        item_id   INTEGER REFERENCES items(id),   -- NULL = secret discovery, ping a DM
        qty_min   INTEGER NOT NULL DEFAULT 1 CHECK (qty_min >= 1),
        qty_max   INTEGER NOT NULL DEFAULT 1 CHECK (qty_max >= qty_min),
        PRIMARY KEY (area_id, roll_from)
      );
      ALTER TABLE actions ADD COLUMN area_id INTEGER REFERENCES areas(id);
      DROP TABLE gather_rolls;              -- the old one-table-per-activity version
      CREATE TABLE catalog_updates (        -- which updates from db/data/ this database already has
        version INTEGER PRIMARY KEY,
        at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );`,
  },
  {
    version: 13,
    name: 'shops and prices',
    // Prices, shops and what they stock are filled in from db/data/ (see src/db/catalog.js).
    sql: `
      ALTER TABLE items ADD COLUMN buy_price INTEGER CHECK (buy_price > 0);    -- copper a player pays a shop for one; NULL = never for sale
      ALTER TABLE items ADD COLUMN sell_price INTEGER CHECK (sell_price > 0);  -- copper a shop pays for one; NULL = shops don't want it
      CREATE TABLE shops (
        id          INTEGER PRIMARY KEY,
        name        TEXT NOT NULL UNIQUE,
        description TEXT,
        unlocked_by INTEGER REFERENCES hub_projects(id)
      );
      CREATE TABLE shop_items (             -- what each shop has for sale (unlimited stock)
        shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
        item_id INTEGER NOT NULL REFERENCES items(id),
        PRIMARY KEY (shop_id, item_id)
      );
      CREATE TABLE price_changes (          -- "Drakmora herbs +20%": on top of the item prices while it lasts
        id         INTEGER PRIMARY KEY,
        reason     TEXT,                    -- shown to players
        side       TEXT NOT NULL CHECK (side IN ('buy','sell','both')),
        percent    INTEGER NOT NULL,        -- +20, -10
        category   TEXT,                    -- only this item type; NULL = every type
        origin_id  INTEGER REFERENCES world_locations(id),  -- only items from there (or inside it); NULL = anywhere
        ends_at    TEXT,                    -- ISO; NULL = until a DM removes it
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE shop_sales (             -- who traded what with the shops
        id        INTEGER PRIMARY KEY,
        at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        player_id INTEGER NOT NULL REFERENCES players(id),
        side      TEXT NOT NULL CHECK (side IN ('buy','sell')),
        shop_id   INTEGER REFERENCES shops(id) ON DELETE SET NULL,
        item_id   INTEGER NOT NULL REFERENCES items(id),
        qty       INTEGER NOT NULL CHECK (qty > 0),
        total     INTEGER NOT NULL          -- copper
      );`,
  },
  {
    version: 14,
    name: 'trades between players',
    sql: `
      CREATE TABLE trades (
        id         INTEGER PRIMARY KEY,
        from_id    INTEGER NOT NULL REFERENCES players(id),
        to_id      INTEGER NOT NULL REFERENCES players(id),
        status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','declined','cancelled','expired')),
        note       TEXT,
        created_at TEXT NOT NULL,           -- ISO
        ended_at   TEXT                     -- ISO
      );
      CREATE TABLE trade_items (            -- nothing moves until the other player accepts
        trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
        side     TEXT NOT NULL CHECK (side IN ('give','want')),  -- seen by whoever made the offer
        item_id  INTEGER NOT NULL REFERENCES items(id),
        qty      INTEGER NOT NULL CHECK (qty > 0),
        PRIMARY KEY (trade_id, side, item_id)
      );
      CREATE INDEX trades_open ON trades(status, to_id);`,
  },
  {
    version: 15,
    name: 'classes, quest results and channels, secret discoveries',
    // The classes are filled in from db/data/ (see src/db/catalog.js).
    sql: `
      CREATE TABLE classes (                -- classes, and their subclasses (parent_id = the class)
        id        INTEGER PRIMARY KEY,
        name      TEXT NOT NULL,
        parent_id INTEGER REFERENCES classes(id)
      );
      CREATE UNIQUE INDEX classes_name ON classes(lower(name), ifnull(parent_id, 0));
      ALTER TABLE characters ADD COLUMN level INTEGER CHECK (level BETWEEN 1 AND 20);
      ALTER TABLE characters ADD COLUMN class_id INTEGER REFERENCES classes(id);
      ALTER TABLE characters ADD COLUMN subclass_id INTEGER REFERENCES classes(id);

      ALTER TABLE quests ADD COLUMN ended TEXT CHECK (ended IN ('played','cancelled'));  -- NULL = still on
      ALTER TABLE quests ADD COLUMN ended_at TEXT;            -- ISO
      ALTER TABLE quests ADD COLUMN cancel_reason TEXT;
      ALTER TABLE quests ADD COLUMN outcome TEXT;             -- what happened, shown on the quest
      ALTER TABLE quests ADD COLUMN day_reminder_sent INTEGER NOT NULL DEFAULT 0;  -- the 24-hour reminder went out
      ALTER TABLE quests ADD COLUMN room_id TEXT;             -- its private channel
      ALTER TABLE quests ADD COLUMN room_access TEXT;         -- who can see it now: Discord ids, comma-separated
      ALTER TABLE quests ADD COLUMN room_delete_at TEXT;      -- ISO; set once it's in the archive
      -- quests whose session is already past or within a day don't get a late reminder after the update
      UPDATE quests SET day_reminder_sent = 1 WHERE session_at IS NOT NULL
        AND session_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 day');
      ALTER TABLE quest_signups ADD COLUMN attended INTEGER;  -- 1 played, 0 didn't come; NULL = not said yet
      CREATE TABLE quest_dms (              -- co-DMs: they manage the quest like its owner
        quest_id   INTEGER NOT NULL REFERENCES quests(id) ON DELETE CASCADE,
        discord_id TEXT NOT NULL,
        PRIMARY KEY (quest_id, discord_id)
      );
      CREATE TABLE quest_rewards (          -- planned until it's played, then what was given
        quest_id  INTEGER NOT NULL REFERENCES quests(id) ON DELETE CASCADE,
        player_id INTEGER REFERENCES players(id),   -- NULL = everyone who came gets this
        item_id   INTEGER NOT NULL REFERENCES items(id),
        qty       INTEGER NOT NULL CHECK (qty > 0)
      );
      CREATE UNIQUE INDEX quest_rewards_line ON quest_rewards(quest_id, ifnull(player_id, 0), item_id);

      CREATE TABLE discoveries (            -- secret discoveries (a 100 while gathering) for a DM to resolve
        id          INTEGER PRIMARY KEY,
        player_id   INTEGER NOT NULL REFERENCES players(id),
        action_id   INTEGER REFERENCES actions(id) ON DELETE SET NULL,
        area_id     INTEGER REFERENCES areas(id) ON DELETE SET NULL,
        found_at    TEXT NOT NULL,          -- ISO
        resolved_at TEXT,                   -- ISO; NULL = open
        resolved_by TEXT,                   -- Discord id
        result      TEXT                    -- what they got, or were told
      );`,
  },
  {
    version: 16,
    name: 'game-wide events',
    sql: `
      CREATE TABLE game_events (            -- for everyone: extra actions, or no actions at all
        id         INTEGER PRIMARY KEY,
        kind       TEXT NOT NULL CHECK (kind IN ('extra','pause')),
        amount     INTEGER NOT NULL DEFAULT 1 CHECK (amount > 0),  -- extra: how many more a day
        from_day   TEXT NOT NULL,           -- game days, both included
        to_day     TEXT,                    -- NULL = until an admin ends it
        reason     TEXT,                    -- shown to players
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      -- "one action a day" now depends on the events, so the rule lives in src/game/actions.js
      DROP INDEX one_action_per_day;
      CREATE INDEX actions_day ON actions(player_id, game_date);`,
  },
  {
    version: 17,
    name: 'limited stock, conversations and trades with DMs',
    sql: `
      ALTER TABLE shop_items ADD COLUMN stock INTEGER CHECK (stock >= 0);  -- how many are left; NULL = unlimited, 0 = sold out
      ALTER TABLE shop_items ADD COLUMN weekly INTEGER NOT NULL DEFAULT 0;  -- every Monday the stock changes by this: +5 restocks, -10 other customers buy
      ALTER TABLE shop_items ADD COLUMN max_stock INTEGER CHECK (max_stock >= 0);  -- the weekly change never fills it above this; NULL = no maximum

      CREATE TABLE chats (                  -- a private in-character conversation between players and a DM
        id           INTEGER PRIMARY KEY,
        kind         TEXT NOT NULL CHECK (kind IN ('haggle','help','letter')),  -- asked at a shop, or started by a DM
        shop_id      INTEGER REFERENCES shops(id) ON DELETE SET NULL,
        player_id    INTEGER NOT NULL REFERENCES players(id),  -- who asked, or who the DM wrote to
        title        TEXT NOT NULL,         -- "Haggling at General Store", "A moldy letter"
        opening      TEXT NOT NULL,         -- what they asked, or what the letter says
        dm_id        TEXT,                  -- Discord id of the assigned DM; NULL = nobody took it yet
        status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','closed')),
                                            -- resolved: the players are done, the DM still has to confirm
        created_by   TEXT NOT NULL,         -- Discord id
        created_at   TEXT NOT NULL,         -- ISO
        active_at    TEXT NOT NULL,         -- ISO: the last message we know of
        warned_at    TEXT,                  -- ISO: when the DM was told nobody is writing
        room_id      TEXT,                  -- the Discord channel
        room_access  TEXT,                  -- who it was last opened to
        bot_message  TEXT,                  -- the bot's own last message there: it doesn't count as activity
        post_channel TEXT,                  -- the request post in the DMs' channel
        post_message TEXT,
        closed_at    TEXT,                  -- ISO
        closed_why   TEXT
      );
      CREATE TABLE chat_members (           -- its players
        chat_id   INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        player_id INTEGER NOT NULL REFERENCES players(id),
        status    TEXT NOT NULL CHECK (status IN ('asked','invited','in','out')),
                                            -- asked: a DM has to approve; invited: the player has to say yes
        PRIMARY KEY (chat_id, player_id)
      );
      CREATE TABLE chat_defaults (          -- this DM takes every request from a shop, or from a player
        id        INTEGER PRIMARY KEY,
        dm_id     TEXT NOT NULL,
        shop_id   INTEGER UNIQUE REFERENCES shops(id) ON DELETE CASCADE,
        player_id INTEGER UNIQUE REFERENCES players(id),
        CHECK ((shop_id IS NULL) != (player_id IS NULL))
      );
      ALTER TABLE price_changes ADD COLUMN shop_id INTEGER REFERENCES shops(id) ON DELETE CASCADE;  -- only in this shop; NULL = in all

      CREATE TABLE restocks (               -- the weekly change was made for the week starting that Monday
        week    TEXT PRIMARY KEY,           -- 'YYYY-MM-DD'
        changed INTEGER NOT NULL            -- how many items' stock moved
      );

      -- trades can also come from a DM, who has no inventory, for a shop or not. The table is made again
      -- because a column can't become optional.
      CREATE TABLE new_trades (
        id         INTEGER PRIMARY KEY,
        from_id    INTEGER REFERENCES players(id),   -- the player who offers, or…
        dm_id      TEXT,                             -- …the Discord id of the DM who does
        to_id      INTEGER NOT NULL REFERENCES players(id),
        shop_id    INTEGER REFERENCES shops(id) ON DELETE SET NULL,  -- a DM's trade that moves this shop's stock
        chat_id    INTEGER REFERENCES chats(id) ON DELETE SET NULL,  -- the conversation it was agreed in
        status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','declined','cancelled','expired')),
        note       TEXT,
        created_at TEXT NOT NULL,           -- ISO
        ended_at   TEXT,                    -- ISO
        CHECK ((from_id IS NULL) != (dm_id IS NULL))
      );
      INSERT INTO new_trades (id, from_id, to_id, status, note, created_at, ended_at)
        SELECT id, from_id, to_id, status, note, created_at, ended_at FROM trades;
      CREATE TABLE new_trade_items (
        trade_id INTEGER NOT NULL REFERENCES new_trades(id) ON DELETE CASCADE,
        side     TEXT NOT NULL CHECK (side IN ('give','want')),  -- seen by whoever made the offer
        item_id  INTEGER NOT NULL REFERENCES items(id),
        qty      INTEGER NOT NULL CHECK (qty > 0),
        PRIMARY KEY (trade_id, side, item_id)
      );
      INSERT INTO new_trade_items SELECT trade_id, side, item_id, qty FROM trade_items;
      DROP TABLE trade_items;
      DROP TABLE trades;
      ALTER TABLE new_trades RENAME TO trades;
      ALTER TABLE new_trade_items RENAME TO trade_items;
      CREATE INDEX trades_open ON trades(status, to_id);`,
  },
  {
    version: 18,
    name: 'multiclassing and level ups',
    sql: `
      CREATE TABLE character_classes (      -- a PC's classes, with the levels in each
        character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
        class_id     INTEGER NOT NULL REFERENCES classes(id),
        subclass_id  INTEGER REFERENCES classes(id),
        level        INTEGER NOT NULL CHECK (level > 0),
        PRIMARY KEY (character_id, class_id)
      );
      -- characters.level is the total. Levels not in a class yet are waiting for the player to pick one
      UPDATE characters SET level = 1 WHERE level IS NULL AND class_id IS NOT NULL;
      INSERT INTO character_classes (character_id, class_id, subclass_id, level)
        SELECT id, class_id, subclass_id, level FROM characters WHERE class_id IS NOT NULL;
      ALTER TABLE characters DROP COLUMN subclass_id;
      ALTER TABLE characters DROP COLUMN class_id;
      ALTER TABLE quests ADD COLUMN level_up INTEGER NOT NULL DEFAULT 0;  -- 1: everyone who came goes up a level when it's played`,
  },
  {
    version: 19,
    name: 'only a total level',
    // the character sheets say how many levels each class has; the bot only needs the total
    sql: 'ALTER TABLE character_classes DROP COLUMN level;',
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
