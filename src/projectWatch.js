// Runs every minute: counts open polls, pays for approved projects when the hub fund
// has enough, and finishes builds whose day has come. Announces each change in Discord.
import { RESTJSONErrorCodes } from 'discord.js';
import { dayStartsAt } from './game/actions.js';
import {
  countVote, finishBuilds, formatCost, fundingShortfall, getProject, startFundedProjects,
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

async function readPoll(client, project) {
  try {
    const channel = await client.channels.fetch(project.poll_channel_id);
    const message = await channel.messages.fetch(project.poll_message_id);
    if (!message.poll) return { yesVoterIds: [], closed: true };
    const expired = message.poll.expiresTimestamp && Date.now() >= message.poll.expiresTimestamp;
    return { message, yesVoterIds: await yesVoters(message), closed: Boolean(message.poll.resultsFinalized || expired) };
  } catch (err) {
    if (GONE.has(err.code)) return { yesVoterIds: [], closed: true }; // the poll was deleted
    throw err;
  }
}

async function announce(client, config, project, content) {
  const channelId = config.hubChannelId || project.poll_channel_id;
  if (!channelId) return;
  try {
    const channel = await client.channels.fetch(channelId);
    await channel.send({ content, allowedMentions: { parse: [] } });
  } catch (err) {
    console.error(`Couldn't announce in channel ${channelId}:`, err.message);
  }
}

const readyAt = (date, clock) => `<t:${Math.floor(dayStartsAt(date, clock).getTime() / 1000)}:R>`;
const missingText = (db, id) => fundingShortfall(db, id).map((c) => formatCost({ ...c, qty: c.missing })).join(', ');

export async function projectTick(client, db, config, clock) {
  const now = new Date();
  const approved = [];
  for (const project of db.prepare("SELECT * FROM hub_projects WHERE status = 'voting'").all()) {
    try {
      const poll = await readPoll(client, project);
      const r = countVote(db, project.id, { ...poll, now, fraction: config.voteFraction });
      if (r.outcome === 'approved') {
        if (poll.message && !poll.closed) await poll.message.poll.end().catch(() => {});
        approved.push(project.id);
        await announce(client, config, project,
          `✅ The players approved **${project.name}** with ${r.yes} yes vote${r.yes === 1 ? '' : 's'}!`);
      } else if (r.outcome === 'rejected') {
        await announce(client, config, project,
          `❌ **${project.name}** wasn't approved (${r.yes} of ${r.needed} yes votes needed). It can be proposed again.`);
      }
    } catch (err) {
      console.error(`Couldn't check the poll for ${project.name}:`, err);
    }
  }

  for (const p of startFundedProjects(db, { now, ...clock })) {
    await announce(client, config, p, `🏗️ The hub fund paid ${p.costs.map(formatCost).join(', ')} and ` +
      `construction of **${p.name}** has begun. It'll be finished ${readyAt(p.build_finishes_on, clock)}.`);
  }

  // Newly approved projects the fund can't pay yet: say what's missing.
  for (const id of approved) {
    const p = getProject(db, id);
    if (p.status !== 'waiting_funds') continue;
    const missing = missingText(db, p.id);
    await announce(client, config, p, missing
      ? `💰 **${p.name}** is waiting for funds. The hub still needs: ${missing}. Help out with \`/contribute\`.`
      : `💰 **${p.name}** is waiting its turn: projects approved earlier get paid first.`);
  }

  for (const p of finishBuilds(db, { now, ...clock })) {
    await announce(client, config, p, `🎉 **${p.name}** is finished!`);
  }
}
