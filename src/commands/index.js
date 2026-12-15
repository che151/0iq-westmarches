// Every slash command, one module each. Add new commands to this list.
import * as character from './character.js';
import * as dm from './dm.js';
import * as inventory from './inventory.js';
import * as ping from './ping.js';
import * as register from './register.js';

export const commands = [ping, register, character, inventory, dm];
