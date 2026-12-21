// Runs every minute: counts open polls, pays for approved projects when the hub fund
// has enough, and finishes builds whose day has come. Announces each change.
import { RESTJSONErrorCodes } from 'discord.js';
import { dayStartsAt } from './game/actions.js';
import {
  countCancelVote, countVote, currentBuild, finishBuilds, formatCost, fundingShortfall, getProject, startFundedProjects,
} from './game/projects.js';

const GONE = new Set([RESTJSONErrorCodes.UnknownMessage, RESTJSONErrorCodes.UnknownChannel]);

// Everyone who picked "Yes", page by page (Discord gives 100 at a time).
async function yesVoters(message) {
  const yes = message.poll.answers.find((a) => a.text === 'Yes') ?? message.poll.answers.get(1);
  const ids = [];
  let after;
  for (;;) {
    const page = await yes.voters.fetch({ limit: 100, after });
    ids.push(...page.keys());
    if (page.size < 100) return ids;
    after = page.lastKey();
  }
}

async function readPoll(client, channelId, messageId) {
  try {
    const channel = await client.channels.fetch(channelId);
    const message = await channel.messages.fetch(messageId);
    if (!message.poll) return { yesVoterIds: [], closed: true };
    const expired = message.poll.expiresTimestamp && Date.now() >= message.poll.expiresTimestamp;
    return { message, yesVoterIds: await yesVoters(message), closed: Boolean(message.poll.resultsFinalized || expired) };
  } catch (err) {
    if (GONE.has(err.code)) return { yesVoterIds: [], closed: true }; // the poll was deleted
    throw err;
  }
}

// Announcing must never stop the bookkeeping, so failures are only logged.
async function tell(announce, project, content) {
  await announce(project.poll_channel_id ?? project.cancel_poll_channel_id, { content }).catch(() => {});
}

const readyAt = (date, clock) => `<t:${Math.floor(dayStartsAt(date, clock).getTime() / 1000)}:R>`;
const missingText = (db, id) => fundingShortfall(db, id).map((c) => formatCost({ ...c, qty: c.missing })).join(', ');

// Pays for every approved project the fund can cover, and announces it.
// Runs every minute, and right after a contribution or a DM approval.
export async function fundProjects({ db, clock, announce }) {
  for (const p of startFundedProjects(db, { now: new Date(), ...clock })) {
    await tell(announce, p, `🏗️ **${p.name}** is funded! The hub fund paid ${p.costs.map(formatCost).join(', ')} ` +
      `and construction has begun. It'll be finished ${readyAt(p.build_finishes_on, clock)}.`);
  }
}

// Says what an approved project still needs, unless it was just paid for.
export async function tellWaiting({ db, announce }, id) {
  const p = getProject(db, id);
  if (p?.status !== 'waiting_funds') return;
  const missing = missingText(db, p.id);
  const busy = currentBuild(db);
  if (!missing) {
    await tell(announce, p, `⏳ **${p.name}** is fully funded and next in line. Construction starts once **${busy.name}** is finished.`);
    return;
  }
  await tell(announce, p, `💰 **${p.name}** is waiting for funds. The hub still needs: ${missing}. ` +
    'Help out with `/contribute`.' + (busy ? ` It'll start after **${busy.name}** is finished.` : ''));
}

export async function projectTick(client, ctx) {
  const { db, config, announce } = ctx;
  const now = new Date();
  const approved = [];
  for (const project of db.prepare("SELECT * FROM hub_projects WHERE status = 'voting'").all()) {
    try {
      const poll = await readPoll(client, project.poll_channel_id, project.poll_message_id);
      const r = countVote(db, project.id, { ...poll, now, fraction: config.voteFraction, activeDays: config.activeDays });
      if (r.outcome === 'approved') {
        if (poll.message && !poll.closed) await poll.message.poll.end().catch(() => {});
        approved.push(project.id);
        await tell(announce, project,
          `✅ The players approved **${project.name}** with ${r.yes} yes vote${r.yes === 1 ? '' : 's'}!`);
      } else if (r.outcome === 'queue_full') {
        if (poll.message && !poll.closed) await poll.message.poll.end().catch(() => {});
        await tell(announce, project, `⚠️ **${project.name}** got enough votes, but another project already took ` +
          'the queue spot. It can be proposed again once that one starts construction.');
      } else if (r.outcome === 'rejected') {
        await tell(announce, project,
          `❌ **${project.name}** wasn't approved (${r.yes} of ${r.needed} yes votes needed). It can be proposed again.`);
      }
    } catch (err) {
      console.error(`Couldn't check the poll for ${project.name}:`, err);
    }
  }

  // Votes to cancel an approved project
  for (const project of db.prepare('SELECT * FROM hub_projects WHERE cancel_poll_message_id IS NOT NULL').all()) {
    try {
      const poll = await readPoll(client, project.cancel_poll_channel_id, project.cancel_poll_message_id);
      const r = countCancelVote(db, project.id, { ...poll, now, fraction: config.voteFraction, activeDays: config.activeDays });
      if (['cancelled', 'gone'].includes(r.outcome) && poll.message && !poll.closed) {
        await poll.message.poll.end().catch(() => {});
      }
      if (r.outcome === 'cancelled') {
        await tell(announce, project, `🚫 The players voted to cancel **${project.name}**. The queue spot is free again.`);
      } else if (r.outcome === 'gone' && r.project?.status === 'building') {
        await tell(announce, project, `The vote to cancel **${project.name}** is closed: it's fully funded and under construction now.`);
      } else if (r.outcome === 'kept') {
        await tell(announce, project, `👍 Not enough votes to cancel **${project.name}** (${r.yes} of ${r.needed}). It stays.`);
      }
    } catch (err) {
      console.error(`Couldn't check the cancel vote for ${project.name}:`, err);
    }
  }

  // Finish first, so the queued project can start the same minute.
  for (const p of finishBuilds(db, { now, ...ctx.clock })) {
    await tell(announce, p, `🎉 **${p.name}** is built!`);
  }
  await fundProjects(ctx);
  for (const id of approved) await tellWaiting(ctx, id);
}
