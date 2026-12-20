import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';
import { createDraft, getQuest, markPosted, updateQuest } from '../src/game/quests.js';
import { syncQuestEvent } from '../src/questEvents.js';

// A fake Discord guild that records what happens to its events.
function fakeGuild({ fail = null } = {}) {
  const events = new Map();
  const log = [];
  let n = 0;
  return {
    log, events,
    guild: { id: 'g', scheduledEvents: {
      fetch: async (id) => events.get(id) ?? Promise.reject(new Error('Unknown event')),
      create: async (data) => {
        if (fail) throw Object.assign(new Error('Missing Permissions'), { code: fail });
        const e = { id: `e${++n}`, url: `https://discord.com/events/g/e${n}`, data,
          delete: async () => { events.delete(e.id); log.push(['delete', e.id]); } };
        events.set(e.id, e);
        log.push(['create', e.id, data]);
        return e;
      },
      edit: async (e, data) => { e.data = data; log.push(['edit', e.id, data]); },
    } },
  };
}
const config = { questEventChannelId: null, questSessionHours: 4 };
const soon = () => new Date(Date.now() + 3 * 24 * 3600e3).toISOString();

test('a posted quest with a future date gets an event that follows it', async (t) => {
  const db = freshDb(t);
  const g = fakeGuild();
  const q = createDraft(db, '9');
  updateQuest(db, q.id, { title: 'The Drowned Lighthouse', description: 'Lights in the old lighthouse.', session_at: soon() });
  assert.equal(await syncQuestEvent({ guild: g.guild }, db, config, q.id), null); // not posted yet
  markPosted(db, q.id, { channelId: 'c', messageId: 'm' });

  assert.match(await syncQuestEvent({ guild: g.guild }, db, config, q.id), /Created a Discord event/);
  const [, id, data] = g.log[0];
  assert.equal(getQuest(db, q.id).event_id, id);
  assert.equal(data.name, 'The Drowned Lighthouse');
  assert.equal(data.entityMetadata.location, 'https://discord.com/channels/g/c/m');
  assert.equal(data.scheduledEndTime - data.scheduledStartTime, 4 * 3600e3);
  assert.match(data.description, /Lights in the old lighthouse\.\n\nSign up on the quest post/);

  updateQuest(db, q.id, { title: 'The Sunken Lighthouse' });
  await syncQuestEvent({ guild: g.guild }, db, config, q.id);
  assert.equal(g.log[1][0], 'edit');
  assert.equal(g.log[1][2].name, 'The Sunken Lighthouse');

  updateQuest(db, q.id, { session_at: null });
  assert.match(await syncQuestEvent({ guild: g.guild }, db, config, q.id), /removed the Discord event/);
  assert.equal(getQuest(db, q.id).event_id, null);
});

test('a voice channel, past dates, and a missing permission', async (t) => {
  const db = freshDb(t);
  const q = createDraft(db, '9');
  updateQuest(db, q.id, { title: 'Q', session_at: soon() });
  markPosted(db, q.id, { channelId: 'c', messageId: 'm' });

  const g = fakeGuild();
  await syncQuestEvent({ guild: g.guild }, db, { ...config, questEventChannelId: 'vc' }, q.id);
  assert.equal(g.log[0][2].channel, 'vc');

  const q2 = createDraft(db, '9');
  updateQuest(db, q2.id, { title: 'Old', session_at: '2020-01-01T18:00:00.000Z' });
  markPosted(db, q2.id, { channelId: 'c', messageId: 'm2' });
  assert.match(await syncQuestEvent({ guild: g.guild }, db, config, q2.id), /already in the past/);

  const q3 = createDraft(db, '9');
  updateQuest(db, q3.id, { title: 'Q3', session_at: soon() });
  markPosted(db, q3.id, { channelId: 'c', messageId: 'm3' });
  assert.match(await syncQuestEvent({ guild: fakeGuild({ fail: 50013 }).guild }, db, config, q3.id), /Manage Events/);
});
