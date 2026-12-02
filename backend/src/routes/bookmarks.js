import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { TWEET_COLUMNS, viewerFlags, toApiTweet } from '../utils/tweetShape.js';
import { attachExtras } from '../utils/tweetExtras.js';

const router = Router();
router.use(requireAuth);

// Return only bookmarks explicitly saved by the signed-in user.
router.get('/', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT ${TWEET_COLUMNS}, ${viewerFlags('$1')}
       FROM bookmarks b
       JOIN tweets t ON t.id = b.tweet_id AND t.created_at = b.tweet_created_at
       JOIN users u ON u.id = t.user_id
       WHERE b.user_id = $1 AND t.deleted_at IS NULL
       ORDER BY b.created_at DESC`,
      [req.userId]
    );
    const tweets = await attachExtras(rows.map(toApiTweet), req.userId);
    res.json({ bookmarks: tweets });
  } catch (error) {
    console.error('Load bookmarks error:', error);
    res.status(500).json({ error: 'Could not load bookmarks. Check the bookmarks migration and backend log.' });
  }
});

// Save the exact post row, including created_at because tweets is partitioned.
router.post('/:tweetId', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, created_at::text AS created_at FROM tweets WHERE id = $1 AND deleted_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
      [req.params.tweetId]
    );
    const tweet = rows[0];
    if (!tweet) return res.status(404).json({ error: 'Post not found' });

    await query(
      `INSERT INTO bookmarks (user_id, tweet_id, tweet_created_at) VALUES ($1, $2, $3::timestamptz)
       ON CONFLICT (user_id, tweet_id) DO NOTHING`,
      [req.userId, tweet.id, tweet.created_at]
    );
    res.status(200).json({ bookmarked: true, tweetId: tweet.id });
  } catch (error) {
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid post id' });
    console.error('Add bookmark error:', error);
    res.status(500).json({ error: 'Could not bookmark post. Check the bookmarks table and backend log.' });
  }
});

router.delete('/:tweetId', async (req, res) => {
  try {
    await query('DELETE FROM bookmarks WHERE user_id = $1 AND tweet_id = $2', [req.userId, req.params.tweetId]);
    res.status(200).json({ bookmarked: false, tweetId: req.params.tweetId });
  } catch (error) {
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid post id' });
    console.error('Remove bookmark error:', error);
    res.status(500).json({ error: 'Could not remove bookmark. Check the backend log.' });
  }
});

export default router;
