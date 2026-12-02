// Adds everything that is not a column of `tweets` to a list of API tweets, in a fixed number of queries
// (not one per tweet): polls, reactions, and co-authors. Every route that returns tweets calls this.
import { query } from '../db/pool.js';
import { attachPolls } from './polls.js';
import { hasTable } from './features.js';

export const REACTION_EMOJIS = ['😂', '😮', '😢', '😡', '👏', '🔥'];

async function attachReactions(tweets, viewerId) {
  if (!tweets.length || !(await hasTable('reactions'))) {
    tweets.forEach((t) => { t.reactions = {}; t.myReaction = null; });
    return;
  }
  const ids = tweets.map((t) => t.id);
  const { rows } = await query(
    `SELECT tweet_id, emoji, count(*)::int AS n,
            bool_or(user_id = $2::uuid) AS mine
     FROM reactions
     WHERE tweet_id = ANY($1::uuid[])
     GROUP BY tweet_id, emoji`,
    [ids, viewerId || null]
  );
  const byTweet = new Map();
  for (const r of rows) {
    const entry = byTweet.get(r.tweet_id) || { counts: {}, mine: null };
    entry.counts[r.emoji] = r.n;
    if (r.mine) entry.mine = r.emoji;
    byTweet.set(r.tweet_id, entry);
  }
  for (const t of tweets) {
    const entry = byTweet.get(t.id);
    t.reactions = entry ? entry.counts : {};
    t.myReaction = entry ? entry.mine : null;
  }
}

async function attachCoAuthors(tweets) {
  tweets.forEach((t) => { t.coAuthor = null; });
  if (!tweets.length || !(await hasTable('tweet_coauthors'))) return;
  const { rows } = await query(
    `SELECT c.tweet_id, u.id, u.username, u.display_name, u.avatar_url
     FROM tweet_coauthors c JOIN users u ON u.id = c.user_id
     WHERE c.tweet_id = ANY($1::uuid[]) AND u.deleted_at IS NULL`,
    [tweets.map((t) => t.id)]
  );
  const byTweet = new Map(rows.map((r) => [r.tweet_id, r]));
  for (const t of tweets) {
    const r = byTweet.get(t.id);
    if (r) t.coAuthor = { id: r.id, username: r.username, displayName: r.display_name, avatarUrl: r.avatar_url };
  }
}

export async function attachExtras(tweets, viewerId) {
  await attachPolls(tweets, viewerId);
  await Promise.all([attachReactions(tweets, viewerId), attachCoAuthors(tweets)]);
  return tweets;
}
