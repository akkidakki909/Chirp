import { query } from '../db/pool.js';

// Shape the UI's PollComponent expects.
function buildPoll(rows) {
  const first = rows[0];
  const options = rows.map((r) => ({ id: r.option_id, text: r.label, votes: r.vote_count }));
  return {
    id: first.poll_id,
    tweetId: first.tweet_id,
    endsAt: first.ends_at,
    options,
    totalVotes: options.reduce((sum, o) => sum + o.votes, 0),
    hasVoted: Boolean(first.voted_option_id),
    votedOptionId: first.voted_option_id || null,
  };
}

const POLL_SELECT = `
  SELECT p.id AS poll_id, p.tweet_id, p.ends_at, o.id AS option_id, o.label, o.position, o.vote_count,
         v.option_id AS voted_option_id
  FROM polls p
  JOIN poll_options o ON o.poll_id = p.id
  LEFT JOIN poll_votes v ON v.poll_id = p.id AND v.user_id = $2::uuid`;

// Batch-load polls for already-shaped tweets (ONE query for the whole page) and set tweet.poll.
export async function attachPolls(tweets, viewerId) {
  const ids = tweets.map((t) => t.id);
  if (!ids.length) return tweets;
  try {
    const { rows } = await query(
      `${POLL_SELECT} WHERE p.tweet_id = ANY($1::uuid[]) ORDER BY p.tweet_id, o.position`,
      [ids, viewerId || null]
    );
    const byTweet = new Map();
    for (const row of rows) {
      if (!byTweet.has(row.tweet_id)) byTweet.set(row.tweet_id, []);
      byTweet.get(row.tweet_id).push(row);
    }
    for (const tweet of tweets) {
      const group = byTweet.get(tweet.id);
      tweet.poll = group ? buildPoll(group) : null;
    }
  } catch (error) {
    // Most likely migration 007 has not been run yet: keep the app usable without polls.
    console.warn('Poll lookup skipped:', error.message);
  }
  return tweets;
}

export async function getPoll(pollId, viewerId) {
  const { rows } = await query(`${POLL_SELECT} WHERE p.id = $1 ORDER BY o.position`, [pollId, viewerId || null]);
  return rows.length ? buildPoll(rows) : null;
}

// Validates the `poll` field sent by the composer: { options: string[2..4], durationHours: 1..168 }.
export function parsePollInput(raw) {
  if (!raw) return null;
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { const e = new Error('Poll data is not valid JSON.'); e.status = 400; throw e; }
  }
  const options = (Array.isArray(data.options) ? data.options : [])
    .map((o) => String(o ?? '').trim()).filter(Boolean);
  if (options.length < 2 || options.length > 4) {
    const e = new Error('A poll needs 2 to 4 non-empty options.'); e.status = 400; throw e;
  }
  if (options.some((o) => o.length > 80)) {
    const e = new Error('Poll options must be 80 characters or fewer.'); e.status = 400; throw e;
  }
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) {
    const e = new Error('Poll options must be different from each other.'); e.status = 400; throw e;
  }
  const durationHours = Math.min(Math.max(parseInt(data.durationHours, 10) || 24, 1), 168);
  return { options, durationHours };
}

// Runs inside the caller's transaction (`client`) so tweet + poll are atomic.
// `tweet.created_at` must be the TEXT form (microsecond-exact), see created_at_raw in routes/tweets.js.
export async function insertPoll(client, tweet, { options, durationHours }) {
  const { rows } = await client.query(
    `INSERT INTO polls (tweet_id, tweet_created_at, ends_at)
     VALUES ($1, $2::timestamptz, now() + make_interval(hours => $3)) RETURNING id`,
    [tweet.id, tweet.created_at, durationHours]
  );
  const pollId = rows[0].id;
  for (let i = 0; i < options.length; i += 1) {
    await client.query(
      'INSERT INTO poll_options (poll_id, position, label) VALUES ($1, $2, $3)',
      [pollId, i + 1, options[i]]
    );
  }
  return pollId;
}
