// Every slash command, one module each. Add new commands to this list.
import * as character from './character.js';
import * as contribute from './contribute.js';
import * as craft from './craft.js';
import * as dm from './dm.js';
import * as gather from './gather.js';
import * as hub from './hub.js';
import * as inventory from './inventory.js';
import * as ping from './ping.js';
import * as recipes from './recipes.js';
import * as register from './register.js';
import * as status from './status.js';

export const commands = [ping, register, character, inventory, gather, recipes, craft, status, contribute, hub, dm];
