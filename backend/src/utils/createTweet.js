// The ONE place where a post is created. Used by POST /api/tweets (publish now) and by the
// scheduler (publish later), so a scheduled post behaves exactly like a normal one:
// same transaction, same hashtags, same poll, same notifications, same trending-cache refresh.
import { query, pool } from '../db/pool.js';
import { redis, bumpHashtag } from '../db/redis.js';
import { analyzeLanguage } from './language.js';
import { toApiTweet } from './tweetShape.js';
import { insertPoll } from './polls.js';
import { attachExtras } from './tweetExtras.js';
import { notify, notifyFollowersOfPost } from './notify.js';
import { analysisColumns } from './sentimentStore.js';

export const extractTags = (text) => [...new Set([...text.matchAll(/#(\w+)/g)].map((m) => m[1].toLowerCase().slice(0, 100)))].slice(0, 10);
export const extractMentions = (text) =>
  [...new Set([...text.matchAll(/(^|[^\w])@([a-zA-Z0-9_]{3,20})\b/g)].map((m) => m[2].toLowerCase()))].slice(0, 5);

// NOTE: `tweet.created_at` passed to saveHashtags is the TEXT form (created_at_raw). A JS Date keeps
// milliseconds only, Postgres keeps microseconds, so a Date would never equal the partition key again.
export async function saveHashtags(client, tweet, tags) {
  for (const tag of tags) {
    const { rows } = await client.query(
      `INSERT INTO hashtags (tag) VALUES ($1)
       ON CONFLICT (tag) DO UPDATE SET tag = EXCLUDED.tag RETURNING id`,
      [tag]
    );
    await client.query(
      `INSERT INTO tweet_hashtags (tweet_id, tweet_created_at, hashtag_id)
       VALUES ($1, $2::timestamptz, $3) ON CONFLICT DO NOTHING`,
      [tweet.id, tweet.created_at, rows[0].id]
    );
  }
}

// Trending is cached in Redis for 30 s; a new/edited hashtag must show up immediately, so drop the cache.
// Failing to delete is harmless (the cache simply expires on its own).
export async function invalidateTrendingCache() {
  try {
    await redis.del('cache:trending:hourly', 'cache:trending:daily');
  } catch (error) {
    console.warn('Trending cache invalidation skipped:', error.message);
  }
}

export async function authorRow(userId) {
  const { rows } = await query(
    'SELECT username, display_name, avatar_url, is_verified FROM users WHERE id = $1',
    [userId]
  );
  return rows[0] || {};
}

// text/poll must already be validated by the caller. Throws on database errors (after ROLLBACK).
// Returns the API-shaped tweet and the raw row (id + exact created_at text).
// `coAuthor` ({ userId, inviteId }) links an accepted co-author inside the SAME transaction as the post.
export async function createTweet({ userId, text, intent, imageUrls = [], poll = null, parentTweetId = null, coAuthor = null }) {
  const analysis = analyzeLanguage(text);
  const tags = extractTags(text);

  const client = await pool.connect();
  let tweet;
  try {
    await client.query('BEGIN');
    // The trigger trg_tweets_parent_exists rejects a reply to a missing parent (SQLSTATE 23503).
    const analysisCols = await analysisColumns(analysis);
    const columns = ['user_id', 'content', 'parent_tweet_id', 'image_urls', 'intent', ...analysisCols.map(([name]) => name)];
    const values = [userId, text, parentTweetId || null, imageUrls, intent, ...analysisCols.map(([, value]) => value)];
    const inserted = await client.query(
      `INSERT INTO tweets (${columns.join(', ')})
       VALUES (${values.map((_, i) => `$${i + 1}`).join(', ')})
       RETURNING *, created_at::text AS created_at_raw`,
      values
    );
    tweet = inserted.rows[0];
    const exact = { id: tweet.id, created_at: tweet.created_at_raw };
    if (poll) await insertPoll(client, exact, poll);
    await saveHashtags(client, exact, tags);
    if (coAuthor) {
      await client.query(
        `INSERT INTO tweet_coauthors (tweet_id, tweet_created_at, user_id, invite_id)
         VALUES ($1, $2::timestamptz, $3, $4)`,
        [exact.id, exact.created_at, coAuthor.userId, coAuthor.inviteId || null]
      );
      // the co-author's followers (and the co-author) see the post in their fan-out feed too
      await client.query(
        `INSERT INTO feed_entries (owner_id, tweet_id, tweet_created_at)
         SELECT follower_id, $1::uuid, $2::timestamptz FROM follows WHERE followee_id = $3::uuid
         UNION SELECT $3::uuid, $1::uuid, $2::timestamptz
         ON CONFLICT DO NOTHING`,
        [exact.id, exact.created_at, coAuthor.userId]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  } finally {
    client.release();
  }

  // ----- everything below is secondary: the post is already safely committed -----
  let parentAuthorId = null;
  if (parentTweetId) {
    const parent = await query(
      'SELECT user_id FROM tweets WHERE id = $1 ORDER BY created_at DESC LIMIT 1', [parentTweetId]
    ).catch(() => ({ rows: [] }));
    parentAuthorId = parent.rows[0]?.user_id || null;
    if (parentAuthorId) await notify({ userId: parentAuthorId, actorId: userId, type: 'reply', tweetId: tweet.id });
  } else {
    await notifyFollowersOfPost(userId, tweet.id);
  }

  const mentions = extractMentions(text);
  if (mentions.length) {
    try {
      const found = await query(
        'SELECT id FROM users WHERE lower(username) = ANY($1::text[]) AND deleted_at IS NULL', [mentions]
      );
      for (const row of found.rows) {
        if (String(row.id) !== String(parentAuthorId)) {
          await notify({ userId: row.id, actorId: userId, type: 'mention', tweetId: tweet.id });
        }
      }
    } catch (mentionError) {
      console.warn('Mention notifications skipped:', mentionError.message);
    }
  }

  if (tags.length) await invalidateTrendingCache();
  for (const tag of tags) {
    try { await bumpHashtag(tag); } catch (redisError) {
      console.warn('Trending score update skipped:', redisError.message);
      break;
    }
  }

  const shaped = toApiTweet({ ...tweet, ...(await authorRow(userId)) });
  await attachExtras([shaped], userId);
  return shaped;
}
