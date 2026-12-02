import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { rateLimit } from '../db/redis.js';
import { hasSentimentV2Columns } from '../utils/sentimentStore.js';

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


// ---------------------------------------------------------------------------
// Mood analytics (needs migration 009 + `npm run reanalyze` for old posts)
// ---------------------------------------------------------------------------
const needsMigration = (res) => res.status(503).json({
  error: 'Mood analytics needs migration 009. Run: npm run migrate:sync',
});
const daysParam = (req, fallback = 14) => Math.max(1, Math.min(90, parseInt(req.query.days, 10) || fallback));

// Distribution, average mood, emotions and languages for the last N days (plus the viewer's own numbers).
router.get('/sentiment/overview', requireAuth, async (req, res) => {
  try {
    if (!(await hasSentimentV2Columns())) return needsMigration(res);
    const days = daysParam(req, 30);
    const base = `FROM tweets WHERE deleted_at IS NULL AND sentiment_score IS NOT NULL
                  AND created_at >= now() - make_interval(days => $1)`;
    const [dist, emotions, langs, mine] = await Promise.all([
      query(`SELECT sentiment, count(*)::int AS posts, round(avg(sentiment_score))::int AS avg_score,
                    round(avg(sentiment_confidence))::int AS avg_confidence
             ${base} GROUP BY sentiment ORDER BY posts DESC`, [days]),
      query(`SELECT emotion, count(*)::int AS posts ${base} AND emotion IS NOT NULL
             GROUP BY emotion ORDER BY posts DESC`, [days]),
      query(`SELECT text_language AS language, count(*)::int AS posts ${base}
             GROUP BY text_language ORDER BY posts DESC`, [days]),
      query(`SELECT count(*)::int AS posts, round(avg(sentiment_score))::int AS avg_score,
                    count(*) FILTER (WHERE sentiment = 'Positive')::int AS positive,
                    count(*) FILTER (WHERE sentiment = 'Negative')::int AS negative
             ${base} AND user_id = $2`, [days, req.userId]),
    ]);
    const total = dist.rows.reduce((n, r) => n + r.posts, 0);
    const overall = total
      ? Math.round(dist.rows.reduce((n, r) => n + r.avg_score * r.posts, 0) / total) : 0;
    res.json({ days, total, overallScore: overall, distribution: dist.rows, emotions: emotions.rows, languages: langs.rows, mine: mine.rows[0] });
  } catch (error) {
    console.error('sentiment/overview:', error.message);
    res.status(500).json({ error: 'Could not load mood analytics.' });
  }
});

// Mood per day + 3-day moving average (window function over a GROUP BY result).
router.get('/sentiment/trend', requireAuth, async (req, res) => {
  try {
    if (!(await hasSentimentV2Columns())) return needsMigration(res);
    const { rows } = await query(
      `WITH daily AS (
         SELECT date_trunc('day', created_at)::date AS day,
                count(*)::int AS posts,
                count(*) FILTER (WHERE sentiment = 'Positive')::int AS positive,
                count(*) FILTER (WHERE sentiment = 'Negative')::int AS negative,
                count(*) FILTER (WHERE sentiment = 'Neutral')::int  AS neutral,
                count(*) FILTER (WHERE sentiment = 'Mixed')::int    AS mixed,
                avg(sentiment_score) AS avg_score
         FROM tweets
         WHERE deleted_at IS NULL AND sentiment_score IS NOT NULL
           AND created_at >= date_trunc('day', now()) - make_interval(days => $1)
         GROUP BY 1)
       SELECT day::text AS day, posts, positive, negative, neutral, mixed,
              round(avg_score)::int AS avg_score,
              round(avg(avg_score) OVER (ORDER BY day ROWS BETWEEN 2 PRECEDING AND CURRENT ROW))::int AS moving_avg_3d
       FROM daily ORDER BY day`,
      [daysParam(req) - 1]
    );
    res.json({ days: rows });
  } catch (error) {
    console.error('sentiment/trend:', error.message);
    res.status(500).json({ error: 'Could not load the mood trend.' });
  }
});

// Which hashtags feel happy / gloomy (RANK over per-hashtag averages).
router.get('/sentiment/hashtags', requireAuth, async (req, res) => {
  try {
    if (!(await hasSentimentV2Columns())) return needsMigration(res);
    const { rows } = await query(
      `WITH per_tag AS (
         SELECT h.tag, count(*)::int AS posts, round(avg(t.sentiment_score))::int AS avg_score
         FROM tweet_hashtags th
         JOIN hashtags h ON h.id = th.hashtag_id
         JOIN tweets t ON t.id = th.tweet_id AND t.created_at = th.tweet_created_at
         WHERE t.deleted_at IS NULL AND t.sentiment_score IS NOT NULL
           AND t.created_at >= now() - make_interval(days => $1)
         GROUP BY h.tag)
       SELECT tag, posts, avg_score,
              RANK() OVER (ORDER BY avg_score DESC) AS happiest_rank,
              RANK() OVER (ORDER BY avg_score ASC)  AS gloomiest_rank
       FROM per_tag ORDER BY posts DESC, tag LIMIT 20`,
      [daysParam(req, 30)]
    );
    res.json({ hashtags: rows.map((r) => ({ ...r, happiest_rank: Number(r.happiest_rank), gloomiest_rank: Number(r.gloomiest_rank) })) });
  } catch (error) {
    console.error('sentiment/hashtags:', error.message);
    res.status(500).json({ error: 'Could not load hashtag moods.' });
  }
});

// Authors ranked by average mood of their posts (needs at least 2 posts to count).
router.get('/sentiment/authors', requireAuth, async (req, res) => {
  try {
    if (!(await hasSentimentV2Columns())) return needsMigration(res);
    const { rows } = await query(
      `SELECT u.username, u.display_name, count(*)::int AS posts, round(avg(t.sentiment_score))::int AS avg_score,
              RANK() OVER (ORDER BY avg(t.sentiment_score) DESC) AS mood_rank
       FROM tweets t JOIN users u ON u.id = t.user_id
       WHERE t.deleted_at IS NULL AND t.sentiment_score IS NOT NULL AND u.deleted_at IS NULL
         AND t.created_at >= now() - make_interval(days => $1)
       GROUP BY u.id HAVING count(*) >= 2
       ORDER BY mood_rank, posts DESC LIMIT 10`,
      [daysParam(req, 30)]
    );
    res.json({ authors: rows.map((r) => ({ ...r, mood_rank: Number(r.mood_rank) })) });
  } catch (error) {
    console.error('sentiment/authors:', error.message);
    res.status(500).json({ error: 'Could not load author moods.' });
  }
});

export default router;
