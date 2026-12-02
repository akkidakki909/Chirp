import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { cacheGetJSON, cacheSetJSON } from '../db/redis.js';
import { TWEET_COLUMNS, viewerFlags, toApiTweet } from '../utils/tweetShape.js';
import { attachExtras } from '../utils/tweetExtras.js';
import { hasTable } from '../utils/features.js';

const router = Router();

// Microsecond-exact ISO timestamp used as the pagination cursor (a JS Date only keeps milliseconds,
// which could make cursor pagination skip posts created within the same millisecond).
const CURSOR_COLUMN = `to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts`;

// The two feed strategies the project compares. Both return identical columns so the
// benchmark is apples-to-apples.
//   pull   : read time  — find followed users' tweets with a join/semi-join
//   fanout : write time — read the precomputed feed_entries rows (filled by trg_tweets_fanout)
function feedSql(mode, withCoAuthors = false) {
  const select = `SELECT ${TWEET_COLUMNS}, ${viewerFlags('$1')}, ${CURSOR_COLUMN}`;
  if (mode === 'fanout') {
    return `${select}
      FROM feed_entries f
      JOIN tweets t ON t.id = f.tweet_id AND t.created_at = f.tweet_created_at
      JOIN users u ON u.id = t.user_id
      WHERE f.owner_id = $1 AND f.tweet_created_at < $2::timestamptz
        AND t.deleted_at IS NULL AND t.parent_tweet_id IS NULL AND u.deleted_at IS NULL
      ORDER BY f.tweet_created_at DESC
      LIMIT $3`;
  }
  return `${select}
    FROM tweets t
    JOIN users u ON u.id = t.user_id
    WHERE (t.user_id IN (SELECT followee_id FROM follows WHERE follower_id = $1) OR t.user_id = $1${withCoAuthors ? `
           OR EXISTS (SELECT 1 FROM tweet_coauthors c
                      WHERE c.tweet_id = t.id AND c.tweet_created_at = t.created_at
                        AND (c.user_id = $1 OR c.user_id IN (SELECT followee_id FROM follows WHERE follower_id = $1)))` : ''})
      AND t.created_at < $2::timestamptz
      AND t.deleted_at IS NULL AND t.parent_tweet_id IS NULL AND u.deleted_at IS NULL
    ORDER BY t.created_at DESC
    LIMIT $3`;
}

// Guests follow nobody, so their Home shows the newest public posts from everyone instead.
function guestFeedSql() {
  return `SELECT ${TWEET_COLUMNS}, ${viewerFlags('$1')}, ${CURSOR_COLUMN}
    FROM tweets t
    JOIN users u ON u.id = t.user_id
    WHERE t.created_at < $2::timestamptz
      AND t.deleted_at IS NULL AND t.parent_tweet_id IS NULL AND u.deleted_at IS NULL AND u.role <> 'guest'
    ORDER BY t.created_at DESC
    LIMIT $3`;
}

export async function fetchFeedRows(mode, userId, cursor, limit, isGuest = false) {
  if (isGuest) return (await query(guestFeedSql(), [userId, cursor, limit])).rows;
  const { rows } = await query(feedSql(mode, await hasTable('tweet_coauthors')), [userId, cursor, limit]);
  return rows;
}

const parseCursor = (raw) => {
  if (!raw) return new Date().toISOString();
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : String(raw);
};

// GET /api/feed?mode=pull|fanout&cursor=&limit=
router.get('/', requireAuth, async (req, res) => {
  try {
    const mode = req.query.mode === 'fanout' ? 'fanout' : 'pull';
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const cursor = parseCursor(req.query.cursor);
    if (!cursor) return res.status(400).json({ error: 'Invalid cursor' });

    // Redis cache only for older pages (cursor given). The first page must always be fresh.
    const cacheKey = req.query.cursor ? `feed:${mode}:${req.userId}:${req.query.cursor}:${limit}` : null;
    if (cacheKey) {
      try {
        const cached = await cacheGetJSON(cacheKey);
        if (cached) return res.json({ ...cached, cached: true });
      } catch (redisError) {
        console.warn('Redis cache read failed:', redisError.message);
      }
    }

    const start = process.hrtime.bigint();
    const rows = await fetchFeedRows(mode, req.userId, cursor, limit, req.userRole === 'guest');
    const tookMs = Number(process.hrtime.bigint() - start) / 1e6;

    const tweets = await attachExtras(rows.map(toApiTweet), req.userId);
    const payload = {
      mode,
      tookMs,
      nextCursor: rows.length === limit ? rows[rows.length - 1].cursor_ts : null,
      tweets,
    };

    if (cacheKey) {
      try { await cacheSetJSON(cacheKey, payload, 15); } catch (redisError) {
        console.warn('Redis cache write failed:', redisError.message);
      }
    }
    return res.json(payload);
  } catch (error) {
    console.error('Feed error:', error);
    return res.status(500).json({ error: 'Failed to load feed', details: error.message });
  }
});

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

// GET /api/feed/benchmark?iterations=20[&explain=1]
// Runs both strategies N times (after one warm-up) and reports avg / median / p95 / min / max.
// With explain=1 it also returns EXPLAIN (ANALYZE, BUFFERS) text for each query — paste it in the report.
router.get('/benchmark', requireAuth, async (req, res) => {
  try {
    const iterations = Math.min(Math.max(parseInt(req.query.iterations, 10) || 20, 1), 100);
    const limit = 20;
    const cursor = new Date(Date.now() + 1000).toISOString();
    const results = {};

    for (const mode of ['pull', 'fanout']) {
      await fetchFeedRows(mode, req.userId, cursor, limit); // warm-up, not measured
      const times = [];
      let rowCount = 0;
      for (let i = 0; i < iterations; i += 1) {
        const start = process.hrtime.bigint();
        const rows = await fetchFeedRows(mode, req.userId, cursor, limit);
        times.push(Number(process.hrtime.bigint() - start) / 1e6);
        rowCount = rows.length;
      }
      const sorted = [...times].sort((a, b) => a - b);
      const round = (n) => Math.round(n * 1000) / 1000;
      results[mode] = {
        avgMs: round(times.reduce((a, b) => a + b, 0) / times.length),
        medianMs: round(percentile(sorted, 0.5)),
        p95Ms: round(percentile(sorted, 0.95)),
        minMs: round(sorted[0]),
        maxMs: round(sorted[sorted.length - 1]),
        rows: rowCount,
      };
    }

    const stats = await query(
      `SELECT (SELECT count(*) FROM follows WHERE follower_id = $1)::int AS following,
              (SELECT count(*) FROM feed_entries WHERE owner_id = $1)::int AS feed_entries,
              (SELECT count(*) FROM tweets WHERE deleted_at IS NULL AND parent_tweet_id IS NULL)::int AS total_posts`,
      [req.userId]
    );

    const body = {
      iterations,
      limit,
      following: stats.rows[0].following,
      feedEntries: stats.rows[0].feed_entries,
      totalPosts: stats.rows[0].total_posts,
      results,
      tookMs: { pull: results.pull.avgMs, fanout: results.fanout.avgMs }, // kept for the old response shape
      faster: results.fanout.avgMs < results.pull.avgMs ? 'fanout' : 'pull',
      note: 'Pull joins at read time. Fan-out reads feed_entries that a trigger filled at write time. '
          + 'Fan-out trades slower writes and more storage for cheaper reads.',
    };

    if (req.query.explain === '1') {
      body.explain = {};
      for (const mode of ['pull', 'fanout']) {
        const plan = await query(`EXPLAIN (ANALYZE, BUFFERS) ${feedSql(mode, await hasTable('tweet_coauthors'))}`, [req.userId, cursor, limit]);
        body.explain[mode] = plan.rows.map((r) => r['QUERY PLAN']).join('\n');
      }
    }
    return res.json(body);
  } catch (error) {
    console.error('Feed benchmark error:', error);
    return res.status(500).json({ error: 'Benchmark failed', details: error.message });
  }
});

export default router;
