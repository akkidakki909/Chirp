import { Router } from 'express';
import { query } from '../db/pool.js';
import { optionalAuth } from '../middleware/auth.js';
import { cacheGetJSON, cacheSetJSON } from '../db/redis.js';

const router = Router();

// Decision (kept consistent with the README): PostgreSQL is the source of truth, so trending is
// computed from the real hashtagged posts of the time window. Redis is a disposable 30-second
// cache in front of it (cache-aside). If Redis is flushed or down the endpoint still works.
router.get('/', optionalAuth, async (req, res) => {
  const period = req.query.period === 'daily' ? 'daily' : 'hourly';
  const hours = period === 'daily' ? 24 : 1;
  const cacheKey = `cache:trending:${period}`;

  try {
    const cached = await cacheGetJSON(cacheKey);
    if (cached) return res.json({ ...cached, cached: true });
  } catch (error) {
    console.warn('Trending cache read skipped:', error.message);
  }

  try {
    const { rows } = await query(
      `SELECT h.tag, COUNT(DISTINCT (t.id, t.created_at))::int AS posts_count,
              COALESCE(SUM(t.like_count + t.reply_count + (t.retweet_count * 2)), 0)::int AS engagement
       FROM tweet_hashtags th
       JOIN hashtags h ON h.id = th.hashtag_id
       JOIN tweets t ON t.id = th.tweet_id AND t.created_at = th.tweet_created_at
       WHERE t.deleted_at IS NULL AND t.parent_tweet_id IS NULL
         AND t.created_at >= now() - ($1::int * interval '1 hour')
       GROUP BY h.tag
       ORDER BY engagement DESC, posts_count DESC, h.tag ASC
       LIMIT 10`,
      [hours]
    );
    const items = rows.map((r, i) => ({
      id: r.tag, tag: `#${r.tag}`, category: 'Live', postsCount: r.posts_count, engagement: r.engagement, rank: i + 1,
    }));
    const payload = {
      period, windowHours: hours, updatedAt: new Date().toISOString(), items,
      message: items.length ? undefined : `No hashtags have activity in the last ${hours === 1 ? 'hour' : '24 hours'} yet.`,
    };
    try {
      await cacheSetJSON(cacheKey, payload, 30);
    } catch (error) {
      console.warn('Trending cache write skipped:', error.message);
    }
    return res.json(payload);
  } catch (error) {
    console.error('Trending query failed:', error);
    return res.status(500).json({ error: 'Could not load live trending data.' });
  }
});

export default router;
