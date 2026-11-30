import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { rateLimit } from '../db/redis.js';

const router = Router();

// Rank the current user's tweets by engagement (window functions: RANK() OVER ...)
router.get('/my-rankings', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, content, like_count, retweet_count, reply_count, created_at,
              RANK() OVER (ORDER BY like_count DESC)    AS like_rank,
              RANK() OVER (ORDER BY retweet_count DESC) AS retweet_rank,
              RANK() OVER (ORDER BY (like_count + retweet_count * 2 + reply_count * 1.5) DESC) AS engagement_rank
       FROM tweets WHERE user_id = $1 AND deleted_at IS NULL
       ORDER BY engagement_rank, created_at DESC
       LIMIT 50`,
      [req.userId]
    );
    res.json(rows.map((r) => ({
      ...r, like_rank: Number(r.like_rank), retweet_rank: Number(r.retweet_rank), engagement_rank: Number(r.engagement_rank),
    })));
  } catch (error) {
    console.error('my-rankings:', error.message);
    res.status(500).json({ error: 'Could not load your rankings' });
  }
});

// Global follower leaderboard (window function)
router.get('/leaderboard', async (_req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, username, display_name, avatar_url, followers_count, posts_count,
              RANK() OVER (ORDER BY followers_count DESC) AS follower_rank
       FROM users WHERE deleted_at IS NULL
       ORDER BY follower_rank, username LIMIT 20`
    );
    res.json(rows.map((r) => ({ ...r, follower_rank: Number(r.follower_rank) })));
  } catch (error) {
    console.error('leaderboard:', error.message);
    res.status(500).json({ error: 'Could not load leaderboard' });
  }
});

// Top tweets this week — served straight from the materialized view
router.get('/top-tweets', async (_req, res) => {
  try {
    const { rows } = await query(
      `SELECT v.id, v.user_id, v.content, v.like_count, v.retweet_count, v.reply_count, v.created_at,
              v.engagement_score::float AS engagement_score, u.username, u.display_name, u.avatar_url
       FROM top_tweets_week v JOIN users u ON u.id = v.user_id
       ORDER BY v.engagement_score DESC`
    );
    res.json(rows);
  } catch (error) {
    console.error('top-tweets:', error.message);
    res.status(500).json({ error: 'Could not load top tweets' });
  }
});

// NEW: refresh the materialized view on demand (the 15-minute cron script is optional).
router.post('/refresh', requireAuth, async (_req, res) => {
  try {
    try {
      if (!(await rateLimit('ratelimit:mv-refresh', 4, 30))) {
        return res.status(429).json({ error: 'Refreshed very recently. Try again in a few seconds.' });
      }
    } catch { /* Redis down: allow */ }
    try {
      await query('REFRESH MATERIALIZED VIEW CONCURRENTLY top_tweets_week');
    } catch {
      await query('REFRESH MATERIALIZED VIEW top_tweets_week'); // first refresh of an unpopulated view
    }
    res.json({ ok: true, refreshedAt: new Date().toISOString() });
  } catch (error) {
    console.error('refresh view:', error.message);
    res.status(500).json({ error: 'Could not refresh the view' });
  }
});

// NEW: dashboard numbers — totals, rows per monthly partition, and a 14-day activity series
// that uses a running-total window function (SUM() OVER).
router.get('/overview', requireAuth, async (_req, res) => {
  try {
    const [totals, partitions, activity] = await Promise.all([
      query(`SELECT
               (SELECT count(*) FROM users WHERE deleted_at IS NULL)::int AS users,
               (SELECT count(*) FROM tweets WHERE deleted_at IS NULL AND parent_tweet_id IS NULL)::int AS posts,
               (SELECT count(*) FROM tweets WHERE deleted_at IS NULL AND parent_tweet_id IS NOT NULL)::int AS replies,
               (SELECT count(*) FROM likes)::int AS likes,
               (SELECT count(*) FROM follows)::int AS follows,
               (SELECT count(*) FROM feed_entries)::int AS feed_entries`),
      query(`SELECT c.relname AS partition, pg_get_expr(c.relpartbound, c.oid) AS bounds,
                    COALESCE(n.cnt, 0)::int AS tweets
             FROM pg_inherits i
             JOIN pg_class c ON c.oid = i.inhrelid
             LEFT JOIN (SELECT tableoid, count(*) AS cnt FROM tweets GROUP BY tableoid) n ON n.tableoid = c.oid
             WHERE i.inhparent = 'tweets'::regclass
             ORDER BY c.relname`),
      query(`WITH days AS (
               SELECT d::date AS day FROM generate_series(current_date - 13, current_date, interval '1 day') d
             ), posted AS (
               SELECT created_at::date AS day, count(*)::int AS n
               FROM tweets WHERE created_at >= current_date - 13 AND deleted_at IS NULL GROUP BY 1
             )
             SELECT to_char(days.day, 'YYYY-MM-DD') AS day, COALESCE(posted.n, 0)::int AS posts,
                    (SUM(COALESCE(posted.n, 0)) OVER (ORDER BY days.day))::int AS running_total
             FROM days LEFT JOIN posted USING (day) ORDER BY days.day`),
    ]);
    res.json({ totals: totals.rows[0], partitions: partitions.rows, activity: activity.rows });
  } catch (error) {
    console.error('overview:', error.message);
    res.status(500).json({ error: 'Could not load overview' });
  }
});

export default router;
