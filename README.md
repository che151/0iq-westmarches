# 0iq Westmarches bot

Discord bot for our West Marches campaign: one downtime action per player per day (gather or craft), personal inventories, and a shared hub fund that players vote to spend on buildings and upgrades.

- Database design: https://claude.ai/artifact/F8VYx6QEAoey2uZXpABuxr
- Build plan: https://claude.ai/artifact/HePMtN2cS5xMGGuYR5JabT

## Running it

Needs Node.js 22.13 or newer (any later version, including 26, works). The database uses Node's built-in SQLite, so nothing needs compiling; on Node 22–24 you may see an "ExperimentalWarning: SQLite" line at startup, which is harmless.

1. `npm install`
2. Copy `.env.example` to `.env` and fill in `DISCORD_TOKEN`, `CLIENT_ID` and `GUILD_ID`. **Never commit `.env` or share the token.** On a hosting site, put these in its secrets/environment settings instead.
3. (Optional) `npm run build-db` creates `westmarches.db` with all items, gathering places, recipes and projects. `npm start` does this by itself the first time if there's no database yet. It never overwrites an existing one.
4. `npm run deploy-commands` registers the slash commands on your server (again whenever commands change).
5. `npm start`

`npm test` runs the tests. They need no Discord token.

## Commands

| Command | Who | What it does |
| --- | --- | --- |
| `/help` | Anyone | What the bot does and its commands (DMs also see the DM tools) |
| `/register` | Anyone | Join the game |
| `/character add / sheet / list / remove` | Players | Manage your characters: level, classes and subclasses (picked from lists, multiclassing too) and sheet links. Players set the level once; after that only DMs change it, and the bot only keeps the total, not the levels in each class |
| `/dm level-up <player>` | DMs, admins | A PC goes up a level and its player gets a message to update the sheet. Also on the player card, where the level can be corrected. When a quest is marked as played, ⬆️ Level up does it for everyone who came |
| `/inventory [search]` | Players | Your items and gold; search by type (`gem`, `ores`, `herb`...) or name |
| `/gather [where]` | Players | Use today's action: pick foraging or mining, then a place (with only one open, it rolls right away). A d100 on that place's table decides what you find and how many. A 100 pings the DMs for a secret discovery |
| `/recipes [search] [craftable]` | Players | Look up recipes by name, result, ingredient or category, with ✅/❌ for what you can make |
| `/craft [recipe]` | Players | Without a recipe: pick from the recipes you have every ingredient for. Use today's action: takes the ingredients and starts the craft. You're busy until it's done; the result arrives at the reset hour of the finish day, with a DM from the bot |
| `/contribute [item amount]` | Players | Give items or gold to the hub fund (`all` gives everything of that item). Without an item: a picker of your inventory (search or browse by type, pick several, say how many). Free, doesn't use your action |
| `/shop` | Players | The shops: buy from their stock, or sell what you have, for gold. Free, doesn't use your action |
| `/chat` | Players | Your conversations in character and your invitations. Start one from 🏪 Shop with 🗣️ Haggle or 🙋 Ask for help |
| `/trade [player]` | Players | Offer items and gold for other items and gold. The other player accepts or declines. An offer that asks for nothing is a gift and arrives right away. Free |
| `/hub [search]` | Anyone | What's in the hub fund, and the top contributors |
| `/projects [search] [status]` | Anyone | Hub buildings and upgrades: cost (✓ = the fund has enough), status, what has to be built first |
| `/propose project` | Players with a character | Posts a Yes/No poll to build that project (see "Hub projects" below) |
| `/vote-cancel project` | Players with a character | Posts a Yes/No poll to cancel the queued project, e.g. if gathering its materials takes too long. Not possible once it's under construction |
| `/status` | Players | Whether your action is free today, and how long until the next one. The day resets at `DAY_RESET_HOUR` (default 7:00) in `TIMEZONE`. Also here: ⏸️ pause, ▶️ resume or 🚫 cancel your craft, 📖 your action history, and the 🔔 evening reminder |
| `/dm reset-action` | DMs | Undo a player's action: a gather takes the item back, a running craft refunds the ingredients |
| `/dm finish-craft` | DMs | Finish a player's running craft now (testing, or story reasons) |
| `/admin` | DMs, admins | The staff menu: player card, give, take, contributions, quests, staff log, approve/cancel/finish projects, new/edit project, items, gathering places. Admins also get world, hub fund, settings, SQL, backup and the buttons to post the player and staff panels |
| `/admin` → 🛠️ SQL | Admins | Run one SQL statement: reads show a table, changes ask for confirmation and make a backup first |
| `/dm panel` | Admins | Post the welcome panel with buttons in the current channel |
| `/quest new` | DMs | A step-by-step quest form: title, quest giver, description, type, continent, players (a range like `3-5`), suggested level, reward, and a 📅 date picker (day, hour, minutes and your own time zone; everyone sees the time converted to theirs), all optional except the title. **Post** puts it in the announcements channel |
| `/quest list` / `/quest mine` | DMs | Every quest that is on now, or the ones you run. Open one to edit it, see sign-ups, plan rewards, add co-DMs, mark it as played or cancel it |
| `/dm player player` | DMs | A player's card: gold, items, PCs with sheet links and today's action. Buttons: 🎁 Give (search or browse items by type, pick up to 5 at a time, set how many, add gold, then give the whole list at once), ➖ Take (the same picker, over their inventory), ↩️ Undo action, ⏩ Finish craft. Admins also get ✏️ Rename, 🚫 Ban player, 📒 Log and a menu to ban or delete a PC |
| `/dm contributions [player]` | DMs | The last 10 contributions to the hub (filter by player from a dropdown). Revert one made by mistake: it goes back to the player, but only if the hub still has all of it, so nothing already spent on a project can be taken back |
| `/admin` → 🏦 Hub fund | Admins | The hub fund with ➕ Add and ➖ Take, both with the same picker |
| `/admin` → 📒 Staff log | DMs, admins | Every DM/admin action, newest first, filtered by player, dates or kind. ↩️ Undo for gives, takes, hub fund changes, bans and renames. Admins see everything; DMs see what they did and what happened to players in their quests or in quests in places they run |
| `/settings` | Admins | Change settings without a restart: time zone, reset hour, reminder hour, vote share, active days, channels (announcements, staff, quest events), quest event length, role names, backups kept. Stored in the database, they win over `.env` |
| `/admin` → 💾 Send me a backup | Admins | A fresh copy of the database as a private file |
| `/admin` → 📦 Items | DMs, admins | Search, create and edit items (name, type, rarity, description), where each comes from (a world place) and which hub project unlocks it and the recipe that makes it |
| `/admin` → 🤝 Trade | DMs, admins | Offer a player any items and gold for others, with or without a shop, and take offers back |
| `/admin` → 💬 Conversations | DMs, admins | Shop requests to take (one, or every one from a shop or player), and ✉️ writing to players in character: a letter, telepathy, a dream… Each gets a private channel, with 🛡️ DM tools in it: trades, adding or removing players, handing it over, closing |
| `/admin` → 🏪 Shops | DMs, admins | The shops, what they sell, how many are left and which project opens them, weekly restocking, price changes by item type, origin and shop (buying, selling or both, for some days or until ended), and the last sales. One item's own prices are on its card in 📦 Items |
| `/admin` → ✨ Discoveries | DMs, admins | Secret discoveries waiting for an answer: give items or gold, or just a text. The player gets a message |
| `/admin` → 🌍 Game-wide | Admins | An extra action for everyone today or for some days, a pause of the daily action, and shop-wide price changes. Players hear about it in the announcements channel |
| `/admin` → 🗺️ World → 🧙 Classes | Admins | The classes and subclasses players can pick |
| `/admin` → 🌿 Gathering | DMs, admins | The places to forage and mine: their d100 tables, name and description, which hub project opens them, and where they are in the world. Also new places and new activities (fishing…) |
| `/admin` → ➕ New / ✏️ Edit project | DMs, admins | Hub buildings and upgrades: name, level, days, description, effects (free text for now), costs, and which project unlocks it |
| `/admin` → 🗺️ World | Admins | Continents and the places inside them (any depth) with their type and DM. A place without its own DM is run by its parent's DM. Quests pick a continent, then a place |
| `/dm give` / `/dm take` | DMs | Give or take items or gold, e.g. session loot. Gold amounts: `3 gp 5 sp`, `250 cp`, or `3` for 3 gp |
| `/dm project form [project]` | DMs | A pop-up form to create or edit a project; then **💰 Set costs** opens the item picker (search, pick, set amounts, save) |
| `/dm project add / edit / cost / remove` | DMs | The same, one field at a time (`cost` with amount `0` removes a cost line) |
| `/dm project approve / cancel / finish` | DMs | Skip a vote, stop a vote/approval/build (a build refunds the hub), or finish a build now |

**Roles.** Admins are members with the `ADMIN_ROLE_NAME` role (default `Admin`), or server admins. They can do everything. DMs are members with the `DM_ROLE_NAME` role (default `DM`), for example players who start running sessions. They get the day-to-day tools: give/take, reset-action, finish-craft, and approve/cancel/finish projects. They can also create and edit projects. Only admins can post the panel, delete a project and use the SQL button.

**Staff channel.** Set one (`STAFF_CHANNEL_ID` or `/settings`) and the bot posts there when a command crashes, a background check fails or the daily backup fails, so you don't need to read the server console.

**Staff panel.** In a channel only DMs and admins can see, open `/admin` and press 📌 **Post staff panel here**. It posts the staff menu as a message there (and pins it, given Pin Messages). Anyone can press its buttons, but each one checks the role first, and the answers are private.

**Quests.** A posted quest has two buttons. **✋ Sign up / change** lets a player pick one of their PCs (or withdraw). **🛡️ Sign-ups (DMs)** shows DMs who signed up, with character names and sheet links, and lets them decline a player. A declined player gets a DM from the bot telling them to talk to the DM directly, and can't sign up again unless a DM allows them back. Everything a button shows is private to whoever pressed it, and the public post updates its sign-up list on its own. Closing a quest stops new sign-ups.

**Running a quest.** Whoever wrote a quest owns it. The owner, the co-DMs they add and admins can change it; other DMs can only look. **🎁 Planned rewards** (items and gold for each player) are only shown to staff. **🏁 It was played** has it all on one screen: who came, what each player gets (starting from the planned rewards, plus extras for one player) and what happened. Finishing gives the loot to the players, not their PCs, and puts the result on the quest board. Each gift can be undone from the staff log. **🚫 Cancel quest** asks for a reason and tells the players. A PC outside the quest's levels can still sign up, with a warning for them and the DM.

**Quest channels.** Each posted quest gets a private channel that only its players, its DM and co-DMs can see (and server administrators, who see everything). It follows the sign-ups by itself. The reminder 24 hours before the session is posted there. When the quest is played or cancelled, the channel becomes read-only, moves to the archive category and is deleted after `QUEST_ROOM_DAYS` days (default 10). The categories are "Quests" and "Quest archive" unless you pick others in `/settings`; the bot makes them if they don't exist. It needs **Manage Channels** and **Manage Roles** (Discord asks for the second to change who sees a channel; the bot never touches roles). Without them quests still work, only without a channel. Set `QUEST_BOARD_CHANNEL_ID` to post quests and results in their own read-only channel.

**Shops and prices.** Every item has a buying price (what players pay) and a selling price (what they get), or none if it isn't traded. The General Store is open from the start with common materials; hub projects open five more. Price changes go on top of the normal prices and add up, and a shop never pays more for something than it charges. Each item in a shop can have a limited stock (`shop_items.stock`; empty/NULL = unlimited, which is how everything starts). It also has a weekly change and a maximum: every Monday at the daily reset, `+5` restocks five (up to the maximum) and `-10` means other customers bought ten (down to 0). A stock above the maximum isn't thrown away, and Mondays the bot was off are made up for. DMs set all three on the shop's card, for one item or many at once; in the stock box `12` sets it, `+5` adds and `unlimited` stops counting. Players pick which shop they sell to, and what they sell there goes on its shelf. The starting prices are in `db/data/prices.tsv`, the shops in `shops.tsv` and `shop_items.tsv`.

**Game-wide controls.** With an extra action, players can also gather while a craft is running, but only one craft fits at a time. During a pause nobody can gather, start or resume a craft; running crafts go on and are delivered on time.

**Bans.** A banned player can't use any player command or button (they see the reason, if you gave one); DMs can still manage them. A banned PC can't sign up for quests, doesn't count as a PC for voting, and only an admin can delete it. Bans are undone from the same card.

**Quest events.** When a quest with a session date is posted, the bot also creates a Discord server event (📅 Events at the top of the channel list) with the quest's title, details and a link to the post, so players can press "Interested" and get a reminder. Changing the quest or its date updates the event; removing the date deletes it. Closing sign-ups keeps it (the session still happens). Set `QUEST_EVENT_CHANNEL_ID` to a voice channel to put the events there; otherwise they're "somewhere else" events lasting `QUEST_SESSION_HOURS` (default 4).

**Pausing and cancelling a craft.** Pausing gives today's action back, so today doesn't count towards the craft; resuming uses that day's action. You can only have one craft, running or paused. Cancelling returns every ingredient on the game day it was started, or within 6 hours of starting if that ends later. After that it returns 60% of each ingredient, rounded up. Cancelling also frees today's action.

**Evening reminder.** Players can turn it on in `/status`. At `REMINDER_HOUR` (default 20:00) the bot sends them a DM if they haven't used that day's action.

**Conversations in character.** From a shop, a player can haggle or ask for help. The request is posted in the channel set as `CHAT_REQUESTS_CHANNEL_ID` (empty: the staff channel) with buttons for DMs: take it, or take every request from that shop or that player, now and in the future. Once a DM has it, the bot makes a private channel for that player, the DMs and the admins. DMs start the same kind of channel by writing to players (✉️ in `/admin` → 💬 Conversations).
- A player inside can invite others: a DM approves first, then the invited player says yes or no.
- 🛡️ DM tools → 🤝 Propose a trade sends a trade offer into the channel, e.g. after haggling. It's the DMs' trade wizard: they can offer and ask for anything, and if they pick a shop its stock follows. The player can only accept if they have what's asked.
- When the player who asked (or the last player in a letter) presses 🏁 I'm done, the players stop seeing the channel right away. The DM confirms, which deletes it, or brings them back.
- After 48 hours without messages the DM is asked to close it. 24 hours later without messages the bot deletes it. The bot only looks at when the last message was written, it never reads messages.
- The channels go in a "Conversations" category (or the one in `/settings`) and need the same permissions as quest channels.

**Unlocked by.** Items, recipes, shops, gathering places and projects can wait for a hub project. Until that project starts construction they are hidden; while it's being built they show as "🔒 unlocks when X is built"; once it's built they are available. (An item's own unlock hides it from the shops. When gathering, what counts is the place.) Shops work the same way.

**Gathering places.** Each activity has places, and each place has its own d100 table where a range of rolls gives an item and an amount, e.g. `1-10 Copper Ore x1-3`. Green Coast and Mine level 1 are open from the start. The Ranger's Lodge opens Mistwood (level 1) and Dragonwild (level 2), and the Mine projects open mine levels 2 and 3. 🎲 **Edit table** shows the whole table as text, one line per result; it's only saved if every roll from 1 to 100 has exactly one result. To change just an item or an amount, pick its line from the list.

**Running SQL.** The database is one SQLite file, so you can open a copy with DB Browser for SQLite, or run `sqlite3 westmarches.db` on the server. From Discord, admins can use `/admin` → 🛠️ **SQL**. Reads show a table right away. Anything that would change data shows the statement with a **Run it** button first, and a backup is saved just before it runs.

**The panel:** run `/dm panel` in a channel made for the bot. It posts a welcome card with buttons (👋 Join, 🎲 Actions, 👤 PCs, 🎒 Inventory, 📜 Recipes, 🏪 Shop, 🔁 Trade, 🏦 Hub, 🏛️ Projects, ❓ Help; contributing is under 🏦 Hub) and pins it if it has the Pin Messages permission. Players can do everything from there without learning a single command. Each button opens a private screen for whoever pressed it. The panel keeps working forever, even after the bot restarts.

Most answers are cards with buttons: page arrows, a 🔍 search form, type and status filters, and shortcuts between screens (e.g. 🎒 Inventory under a gathering result, 🏛️ Projects under the hub fund). `/craft` and the 🔨 button in `/recipes` ask for confirmation before using your action. `/status` has Forage / Mine / Craft buttons when your action is free.

Command answers are always private: they appear in the chat where the command was used, and only that person sees them. Public messages go to the channel in `ANNOUNCEMENTS_CHANNEL_ID`: polls, approved, funded, built and cancelled projects, game-wide events, and quests (unless they have their own board). A secret discovery is sent to the DM who runs that place in 🗺️ World; if nobody does, the DM role is pinged there. While that setting is empty (testing), they go to the chat where the command was used.

## Hub projects

1. A player with at least one character runs `/propose`. The bot posts a Discord poll that lasts 48 hours.
2. Only registered players with a character count. The project is approved as soon as the "Yes" votes reach half of those players, rounded up (`VOTE_FRACTION`, default `0.5`), and the poll closes early. If the poll ends without enough votes, the project can be proposed again.
3. An approved project goes into the queue. When the fund has everything it needs and nothing else is under construction, it's paid from the fund and construction starts, right after the `/contribute` that completes it.
4. Limits (`LIMITS` in `src/game/projects.js`): at most **2 polls** open, **1 project in the queue** and **1 under construction**. While the queue spot is taken, nothing new can be proposed or approved. If two polls pass, only the first gets the spot, and the other can be proposed again later.
5. If the queued project is taking too long to fund, players can `/vote-cancel` it with the same voting rules. That poll counts toward the 2-poll limit. Once a project is paid for and under construction, only a DM can cancel it (`/dm project cancel`, which refunds the hub).
6. Construction takes the project's build days. It finishes at the daily reset hour, and the bot announces it.

The bot checks polls, funds and builds once a minute. A building's level 2 can only be proposed once level 1 is built.

The starting list is in `db/data/projects.tsv`. Edit it in a spreadsheet, then run `npm run load-projects` to add the new rows to an existing database. Projects already in the database are skipped, so changes made with `/dm project` are never overwritten.

## Backups

Once a day the bot saves a copy of the database in `BACKUP_DIR` (default `./backups`), named `westmarches-YYYY-MM-DD.db`. It keeps the last `BACKUP_KEEP` days (default 14). `npm run backup` makes an extra copy right away, named `manual-…`, and those are never deleted automatically. Copies are safe to take while the bot is running.

Backups on the same disk don't help if that disk is lost, so now and then download one to your own computer.

To restore a backup:
1. Stop the bot.
2. Delete `westmarches.db`, `westmarches.db-wal` and `westmarches.db-shm`.
3. Copy the backup in its place, named `westmarches.db`.
4. Start the bot.

## Hosting

The host needs:
- **Node.js 22.13 or newer.**
- **To be always on.** The bot keeps a connection to Discord open and checks crafts, polls and builds every minute. Free tiers that put apps to sleep won't work.
- **A disk that survives restarts and redeploys.** The game is one SQLite file. On many app platforms the disk is wiped on every deploy, unless you attach a "volume" or "persistent disk". Point `DB_PATH` and `BACKUP_DIR` into that volume, for example `DB_PATH=/data/westmarches.db` and `BACKUP_DIR=/data/backups`.
- **Settings as secrets.** Put the values from `.env.example` in the host's environment/secrets settings, never in the repo.

It's small: about 100 MB of memory is plenty.

**Option A: a small VPS** (a cheap Linux server from any provider). This is the most control for the least money.
```
# once
sudo apt install -y git && curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
git clone https://github.com/che151/0iq-westmarches.git && cd 0iq-westmarches
npm ci --omit=dev
nano .env                      # paste the settings
npm run deploy-commands
sudo npm install -g pm2
pm2 start npm --name westmarches -- start
pm2 save && pm2 startup        # restart it when the server reboots

# updating
git pull && npm ci --omit=dev && npm run deploy-commands && pm2 restart westmarches
```
`pm2 logs westmarches` shows the console.

**Option B: an app platform** (any host that runs a Node app from GitHub and offers a persistent volume). Set the start command to `npm start`, add the settings as environment variables, attach a volume, and point `DB_PATH` and `BACKUP_DIR` into it. Run `npm run deploy-commands` once from your own computer, with the same `.env`, whenever commands change.

Either way, after the first start, run `npm run load-projects` only if you change `db/data/projects.tsv` later. A new database already includes the projects.

## Database updates

New tables or columns go in `src/db/migrations.js`, never by editing `db/schema.sql` alone. The bot applies them automatically on startup, so an existing `westmarches.db` keeps its players and items.

New items, recipes, projects, gathering places, prices, shops and classes from `db/data/` are added once per update, also on startup (`src/db/catalog.js`; add a step to `UPDATES` there to send out another one). It only adds what's missing and corrects values nobody has changed, so DM edits are kept. Projects already being voted on, approved or built keep their costs. The console lists what it did.

## How the code is laid out

```
db/schema.sql         the tables
db/data/*.tsv         items, gathering places and their d100 tables, recipes, hub projects, prices, shops and classes (open in any spreadsheet)
scripts/build-db.js   builds the database from db/
scripts/load-projects.js  adds new rows of projects.tsv to an existing database
scripts/backup.js     npm run backup
scripts/deploy-commands.js
src/index.js          starts the bot
src/projectWatch.js   the once-a-minute check of polls, funds and builds
src/questRooms.js     the private quest channels
src/chatRooms.js      the private channels for conversations in character
src/rooms.js          what both kinds of channels share
src/questWatch.js     the once-a-minute check of quests: reminders and channels
src/commands/         one file per slash command: reads input, calls src/game, replies. No rules here.
                      Each also handles its own buttons/forms (handleWidget), by customId "<command>:<action>:..."
src/ui/kit.js         cards, tables, buttons and page helpers for the replies
src/game/             all game rules (one action a day, crafting, the hub...)
src/db/               database connection
test/                 tests against a temporary database
```

## Inviting the bot

Open this link (put your `CLIENT_ID` in it) and pick your server:

`https://discord.com/oauth2/authorize?client_id=YOUR_CLIENT_ID&scope=bot%20applications.commands&permissions=580550997904400`

That grants View Channels, Send Messages, Read Message History, Send Polls, Create/Manage Events (for quest events), and Manage Channels and Manage Roles (for quest channels). A bot that's already in the server can be given **Create Events**, **Manage Events**, **Manage Channels** and **Manage Roles** in Server Settings > Roles instead of being invited again. If `npm run deploy-commands` says "Missing Access", the bot isn't in the server yet or was invited without `applications.commands`.
