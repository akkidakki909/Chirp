import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { rateLimit } from '../db/redis.js';
import { notify } from '../utils/notify.js';

const router = Router();

async function getTweetMeta(id) {
  const { rows } = await query(
    // created_at is read as TEXT on purpose: a JS Date only keeps milliseconds while Postgres keeps
    // microseconds, so a Date round-trip would never equal the stored partition key again.
    `SELECT id, created_at::text AS created_at, user_id FROM tweets WHERE id = $1 AND deleted_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [id]
  );
  return rows[0];
}

// Redis is optional: if it is down the request is allowed instead of failing with a 500.
async function underLimit(key, limit, windowSeconds) {
  try {
    return await rateLimit(key, limit, windowSeconds);
  } catch (error) {
    console.warn('Rate limit skipped (Redis unavailable):', error.message);
    return true;
  }
}

// Counters are maintained by the database triggers; the route just reads the new value back.
async function counts(tweet) {
  const { rows } = await query(
    'SELECT like_count, retweet_count FROM tweets WHERE id = $1 AND created_at = $2::timestamptz',
    [tweet.id, tweet.created_at]
  );
  return { likes: rows[0]?.like_count ?? 0, reposts: rows[0]?.retweet_count ?? 0 };
}

function handle(res, error, what) {
  if (error.code === '22P02') return res.status(400).json({ error: 'Invalid post id' });
  console.error(`${what} failed:`, error.message);
  return res.status(500).json({ error: `Could not ${what}` });
}

router.post('/likes/:tweetId', requireAuth, async (req, res) => {
  try {
    if (!(await underLimit(`ratelimit:like:${req.userId}`, 60, 60))) {
      return res.status(429).json({ error: 'Slow down — too many likes' });
    }
    const tweet = await getTweetMeta(req.params.tweetId);
    if (!tweet) return res.status(404).json({ error: 'Tweet not found' });

    const liked = await query(
      `INSERT INTO likes (user_id, tweet_id, tweet_created_at) VALUES ($1,$2,$3::timestamptz)
       ON CONFLICT DO NOTHING RETURNING user_id`,
      [req.userId, tweet.id, tweet.created_at]
    );
    if (liked.rowCount) await notify({ userId: tweet.user_id, actorId: req.userId, type: 'like', tweetId: tweet.id });
    res.json({ liked: true, ...(await counts(tweet)) });
  } catch (error) { handle(res, error, 'like post'); }
});

router.delete('/likes/:tweetId', requireAuth, async (req, res) => {
  try {
    const tweet = await getTweetMeta(req.params.tweetId);
    if (!tweet) return res.status(404).json({ error: 'Tweet not found' });
    await query('DELETE FROM likes WHERE user_id = $1 AND tweet_id = $2', [req.userId, tweet.id]);
    res.json({ liked: false, ...(await counts(tweet)) });
  } catch (error) { handle(res, error, 'unlike post'); }
});

router.post('/retweets/:tweetId', requireAuth, async (req, res) => {
  try {
    const tweet = await getTweetMeta(req.params.tweetId);
    if (!tweet) return res.status(404).json({ error: 'Tweet not found' });
    const quote = req.body?.quoteContent ? String(req.body.quoteContent).trim().slice(0, 280) : null;

    const inserted = await query(
      `INSERT INTO retweets (user_id, tweet_id, tweet_created_at, quote_content) VALUES ($1,$2,$3::timestamptz,$4)
       ON CONFLICT DO NOTHING RETURNING user_id`,
      [req.userId, tweet.id, tweet.created_at, quote || null]
    );
    if (inserted.rowCount) await notify({ userId: tweet.user_id, actorId: req.userId, type: 'retweet', tweetId: tweet.id });
    res.json({ reposted: true, ...(await counts(tweet)) });
  } catch (error) { handle(res, error, 'repost'); }
});

// NEW: undo a repost (the UI toggles it)
router.delete('/retweets/:tweetId', requireAuth, async (req, res) => {
  try {
    const tweet = await getTweetMeta(req.params.tweetId);
    if (!tweet) return res.status(404).json({ error: 'Tweet not found' });
    await query('DELETE FROM retweets WHERE user_id = $1 AND tweet_id = $2', [req.userId, tweet.id]);
    res.json({ reposted: false, ...(await counts(tweet)) });
  } catch (error) { handle(res, error, 'undo repost'); }
});

export default router;
