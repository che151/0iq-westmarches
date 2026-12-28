// The classes screen (admins): the classes and subclasses players pick from for their PCs.
// Widgets: "admin:c:<action>:<arg>" (routed here from admin.js).
import { StringSelectMenuBuilder } from 'discord.js';
import { ButtonStyle, button, card, cid, COLORS, row, text, view } from '../ui/kit.js';
import { addClass, deleteClass, getClass, listClasses } from '../game/classes.js';
import { logAction } from '../game/staff.js';
import { form } from './staff-ui.js';
import { requireAdmin } from './util.js';

const c = (action, arg) => cid('admin', 'c', action, arg);

// All classes, or one class with its subclasses.
function classesView(db, parentId = null, notice = null) {
  const parent = parentId == null ? null : getClass(db, parentId);
  const list = listClasses(db, parent?.id);
  const kind = parent ? 'subclass' : 'class';
  return view(
    card(COLORS.blue, text(`## 🧙 ${parent ? parent.name : 'Classes'}${notice ? `\n${notice}` : ''}\n` +
      (list.map((x) => x.name).join(', ') || '*None yet.*') + `\n-# Players pick these for their PCs in 👤 PCs.`)),
    list.length && !parent && row(new StringSelectMenuBuilder().setCustomId(c('open')).setPlaceholder('Open a class…')
      .addOptions(list.map((x) => ({ label: x.name, value: String(x.id) })))),
    list.length && parent && row(new StringSelectMenuBuilder().setCustomId(c('del')).setPlaceholder('Delete a subclass…')
      .addOptions(list.map((x) => ({ label: x.name, value: String(x.id) })))),
    row(button(c('new', parent?.id ?? 0), `➕ New ${kind}`, ButtonStyle.Success),
      parent && button(c('delclass', parent.id), '🗑️ Delete this class', ButtonStyle.Danger, list.length > 0),
      parent ? button(c('home'), '◀ Classes') : button(cid('admin', 'w', 'home'), '◀ World')),
  );
}

export async function classesWidget(interaction, { db, config }) {
  requireAdmin(interaction, config);
  const [, , action, arg] = interaction.customId.split(':');
  const parent = Number(arg) || null;
  const remove = (id) => {
    const x = deleteClass(db, id);
    logAction(db, interaction.user.id, 'class delete', { details: x.name });
    return interaction.update(classesView(db, x.parent_id, `🗑️ Deleted **${x.name}**.`));
  };
  switch (action) {
    case 'home': return interaction.update(classesView(db));
    case 'open': return interaction.update(classesView(db, interaction.values[0]));
    case 'new': return interaction.showModal(form(c('newform', arg), parent ? 'New subclass' : 'New class', [['name', 'Name', { max: 60 }]]));
    case 'newform': {
      const x = addClass(db, interaction.fields.getTextInputValue('name'), parent);
      logAction(db, interaction.user.id, 'class add', { details: x.name });
      return interaction.update(classesView(db, parent, `✅ Added **${x.name}**.`));
    }
    case 'del': return remove(interaction.values[0]);
    case 'delclass': return remove(arg);
    default:
  }
}
