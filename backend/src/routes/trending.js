import { Router } from 'express';
import { query } from '../db/pool.js';
import { optionalAuth } from '../middleware/auth.js';
const router = Router();

// Rankings are computed live from actual posts in the requested time window.
router.get('/', optionalAuth, async (req, res) => {
  const period = req.query.period === 'daily' ? 'daily' : 'hourly';
  const hours = period === 'daily' ? 24 : 1;
  try {
    const { rows } = await query(`
      SELECT h.tag, COUNT(DISTINCT (t.id, t.created_at))::int AS posts_count,
             COALESCE(SUM(t.like_count + t.reply_count + (t.retweet_count * 2)),0)::int AS engagement
      FROM tweet_hashtags th
      JOIN hashtags h ON h.id = th.hashtag_id
      JOIN tweets t ON t.id = th.tweet_id AND t.created_at = th.tweet_created_at
      WHERE t.deleted_at IS NULL AND t.is_reply = false
        AND t.created_at >= now() - ($1::int * interval '1 hour')
      GROUP BY h.tag
      ORDER BY engagement DESC, posts_count DESC, h.tag ASC
      LIMIT 10`, [hours]);
    const items = rows.map((r, i) => ({ id: r.tag, tag: `#${r.tag}`, category: 'Live', postsCount: r.posts_count, engagement: r.engagement, rank: i + 1 }));
    return res.json({ period, windowHours: hours, updatedAt: new Date().toISOString(), items, message: items.length ? undefined : `No hashtags have activity in the last ${hours === 1 ? 'hour' : '24 hours'} yet.` });
  } catch (error) {
    console.error('Trending query failed:', error);
    return res.status(500).json({ error: 'Could not load live trending data.' });
  }
});
export default router;
