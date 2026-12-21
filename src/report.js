// Problems admins should know about (a crashed command, a failed backup…) go to the staff channel,
// as well as to the console. The same problem is posted at most once every 10 minutes.
const QUIET_MS = 10 * 60 * 1000;

export function makeReporter(client, config) {
  const recent = new Map();
  return async function report(title, err = null) {
    console.error(title, err ?? '');
    if (!config.staffChannelId) return;
    const key = `${title}|${err?.message ?? ''}`;
    if (recent.get(key) > Date.now() - QUIET_MS) return;
    recent.set(key, Date.now());
    const detail = err ? `\n\`\`\`\n${String(err.stack ?? err.message ?? err).slice(0, 1500)}\n\`\`\`` : '';
    try {
      const channel = await client.channels.fetch(config.staffChannelId);
      await channel.send({ content: `⚠️ **${title}**${detail}`, allowedMentions: { parse: [] } });
    } catch (e) {
      console.error(`Couldn't post to the staff channel ${config.staffChannelId}:`, e.message);
    }
  };
}
