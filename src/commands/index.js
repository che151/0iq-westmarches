// Every slash command, one module each. Add new commands to this list.
import * as admin from './admin.js';
import * as character from './character.js';
import * as chat from './chat.js';
import * as contribute from './contribute.js';
import * as craft from './craft.js';
import * as dm from './dm.js';
import * as gather from './gather.js';
import * as help from './help.js';
import * as hub from './hub.js';
import * as inventory from './inventory.js';
import * as ping from './ping.js';
import * as projects from './projects.js';
import * as propose from './propose.js';
import * as quest from './quest.js';
import * as recipes from './recipes.js';
import * as register from './register.js';
import * as settings from './settings.js';
import * as shop from './shop.js';
import * as status from './status.js';
import * as trade from './trade.js';
import * as voteCancel from './vote-cancel.js';

export const commands = [help, ping, register, character, inventory, gather, recipes, craft, status, contribute, shop, chat, trade, hub, projects, propose, voteCancel, quest, dm, admin, settings];
