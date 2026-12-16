-- Westmarches bot: simple database v1
-- Design doc: https://claude.ai/artifact/F8VYx6QEAoey2uZXpABuxr
-- Built by scripts/build-db.js from the files in db/data/
-- Later changes (new tables or columns) live in src/db/migrations.js and are applied on startup.
-- Rule: actions, inventory and gold belong to the PLAYER, never to a character.
-- Gold is the item 'Coins', counted in copper pieces (100 cp = 1 gp).

PRAGMA foreign_keys = ON;

-- Catalog (the DMs fill these in) -------------------------------------------

CREATE TABLE items (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,     -- includes one row named 'Coins'
  category    TEXT,                     -- herb, ore, gem, ingot, component, currency... (players can filter by it)
  rarity      TEXT CHECK (rarity IN ('common','uncommon','rare','very rare','legendary')),
  description TEXT
);

CREATE TABLE gather_rolls (
  source  TEXT NOT NULL CHECK (source IN ('forage','mining')),
  roll    INTEGER NOT NULL CHECK (roll BETWEEN 1 AND 100),
  item_id INTEGER REFERENCES items(id), -- NULL = secret discovery, ping a DM
  PRIMARY KEY (source, roll)
);

CREATE TABLE recipes (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL UNIQUE,
  category       TEXT,                  -- smelting, alloy, processing, monster, gem_cutting, crystal, component
  output_item_id INTEGER NOT NULL REFERENCES items(id),
  output_qty     INTEGER NOT NULL DEFAULT 1 CHECK (output_qty > 0),
  days           INTEGER NOT NULL DEFAULT 1 CHECK (days > 0),
  requires       TEXT                   -- shown to the player, not enforced yet
);

CREATE TABLE recipe_inputs (            -- n:n between recipes and items
  recipe_id INTEGER NOT NULL REFERENCES recipes(id),
  item_id   INTEGER NOT NULL REFERENCES items(id),
  qty       INTEGER NOT NULL CHECK (qty > 0),
  PRIMARY KEY (recipe_id, item_id)
);

-- Players --------------------------------------------------------------------

CREATE TABLE players (
  id         INTEGER PRIMARY KEY,
  discord_id TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  is_dm      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE characters (               -- who plays which PC; owns nothing
  id        INTEGER PRIMARY KEY,
  player_id INTEGER NOT NULL REFERENCES players(id),
  name      TEXT NOT NULL,
  sheet_url TEXT                        -- Roll20 or D&D Beyond character sheet
);

CREATE TABLE player_inventory (
  player_id INTEGER NOT NULL REFERENCES players(id),
  item_id   INTEGER NOT NULL REFERENCES items(id),
  qty       INTEGER NOT NULL CHECK (qty >= 0),  -- for Coins: copper pieces
  PRIMARY KEY (player_id, item_id)
);

CREATE TABLE actions (
  id          INTEGER PRIMARY KEY,
  player_id   INTEGER NOT NULL REFERENCES players(id),
  game_date   TEXT NOT NULL,                     -- 'YYYY-MM-DD', server timezone
  kind        TEXT NOT NULL CHECK (kind IN ('gather','craft')),
  item_id     INTEGER REFERENCES items(id),      -- gather: what was found
  qty         INTEGER,
  recipe_id   INTEGER REFERENCES recipes(id),    -- craft: what is being made
  finishes_on TEXT,                              -- craft: game_date + days
  done        INTEGER NOT NULL DEFAULT 1,        -- craft: 0 until delivered
  UNIQUE (player_id, game_date),                 -- one action per day
  CHECK (kind = 'gather' OR (recipe_id IS NOT NULL AND finishes_on IS NOT NULL))
);
-- at most one unfinished craft per player (the crafting lock)
CREATE UNIQUE INDEX one_open_craft ON actions(player_id) WHERE done = 0;

-- Hub ------------------------------------------------------------------------

CREATE TABLE hub_inventory (            -- the common fund
  item_id INTEGER PRIMARY KEY REFERENCES items(id),
  qty     INTEGER NOT NULL CHECK (qty >= 0)     -- for Coins: copper pieces
);

CREATE TABLE hub_projects (             -- building levels and one-off upgrades
  id                INTEGER PRIMARY KEY,
  name              TEXT NOT NULL UNIQUE,  -- 'Forge level 2', 'Lighthouse'
  building          TEXT,                  -- 'Forge' for building levels, NULL for upgrades
  level             INTEGER,
  description       TEXT,
  build_days        INTEGER NOT NULL DEFAULT 1,
  status            TEXT NOT NULL DEFAULT 'available'
                    CHECK (status IN ('available','voting','waiting_funds','building','built')),
  proposed_by       INTEGER REFERENCES players(id),
  poll_message_id   TEXT,                  -- the native Discord poll; Discord stores the votes
  build_finishes_on TEXT,
  UNIQUE (building, level)
);

CREATE TABLE project_costs (
  project_id INTEGER NOT NULL REFERENCES hub_projects(id),
  item_id    INTEGER NOT NULL REFERENCES items(id),  -- Coins for gold
  qty        INTEGER NOT NULL CHECK (qty > 0),
  PRIMARY KEY (project_id, item_id)
);
