import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { rateLimit } from '../db/redis.js';
import { notify } from '../utils/notify.js';
import { REACTION_EMOJIS } from '../utils/tweetExtras.js';

// One emoji reaction per user per post, in addition to likes.
// Counts are not stored: a GROUP BY over idx_reactions_tweet(tweet_id, tweet_created_at, emoji) answers them.
const router = Router();
router.use(requireAuth);

// The partition key (created_at) is needed to address a post; read it as TEXT so microseconds survive.
async function findTweet(id) {
  const { rows } = await query(
    `SELECT id, user_id, created_at::text AS created_at FROM tweets
     WHERE id = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`, [id]
  );
  return rows[0] || null;
}

async function summary(tweetId, viewerId) {
  const { rows } = await query(
    `SELECT emoji, count(*)::int AS n, bool_or(user_id = $2::uuid) AS mine
     FROM reactions WHERE tweet_id = $1 GROUP BY emoji`, [tweetId, viewerId]
  );
  const reactions = {};
  let myReaction = null;
  for (const r of rows) { reactions[r.emoji] = r.n; if (r.mine) myReaction = r.emoji; }
  return { reactions, myReaction };
}

const guard = (err, res, what) => {
  if (err.code === '22P02') return res.status(400).json({ error: 'Invalid post id.' });
  if (err.code === '42P01') return res.status(503).json({ error: 'Reactions need migration 010. Run: npm run migrate:sync' });
  console.error(`${what}:`, err.message);
  return res.status(500).json({ error: 'Something went wrong. Please try again.' });
};

// Set or change my reaction
router.put('/:tweetId', async (req, res) => {
  try {
    const emoji = String(req.body.emoji || '');
    if (!REACTION_EMOJIS.includes(emoji)) {
      return res.status(400).json({ error: `Pick one of: ${REACTION_EMOJIS.join(' ')}` });
    }
    const allowed = await rateLimit(`react:${req.userId}`, 60, 60).catch(() => true);
    if (allowed === false) return res.status(429).json({ error: 'Slow down a little.' });

    const tweet = await findTweet(req.params.tweetId);
    if (!tweet) return res.status(404).json({ error: 'Post not found.' });

    // xmax = 0 means the row was inserted (not an update of an existing reaction): notify only then
    const { rows } = await query(
      `INSERT INTO reactions (user_id, tweet_id, tweet_created_at, emoji)
       VALUES ($1, $2, $3::timestamptz, $4)
       ON CONFLICT (user_id, tweet_id, tweet_created_at)
       DO UPDATE SET emoji = EXCLUDED.emoji, created_at = now()
       RETURNING (xmax = 0) AS inserted`,
      [req.userId, tweet.id, tweet.created_at, emoji]
    );
    if (rows[0].inserted) await notify({ userId: tweet.user_id, actorId: req.userId, type: 'reaction', tweetId: tweet.id });
    return res.json(await summary(tweet.id, req.userId));
  } catch (error) {
    return guard(error, res, 'react');
  }
});

// Remove my reaction
router.delete('/:tweetId', async (req, res) => {
  try {
    await query('DELETE FROM reactions WHERE user_id = $1 AND tweet_id = $2', [req.userId, req.params.tweetId]);
    return res.json(await summary(req.params.tweetId, req.userId));
  } catch (error) {
    return guard(error, res, 'unreact');
  }
});

// Who reacted (latest 100) + totals
router.get('/:tweetId', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT u.username, u.display_name, u.avatar_url, r.emoji, r.created_at
       FROM reactions r JOIN users u ON u.id = r.user_id
       WHERE r.tweet_id = $1 AND u.deleted_at IS NULL
       ORDER BY r.created_at DESC LIMIT 100`, [req.params.tweetId]
    );
    return res.json({ ...(await summary(req.params.tweetId, req.userId)), people: rows });
  } catch (error) {
    return guard(error, res, 'reaction-list');
  }
});

export default router;
