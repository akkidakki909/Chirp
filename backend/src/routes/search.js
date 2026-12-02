import { Router } from 'express';
import { query } from '../db/pool.js';
import { optionalAuth } from '../middleware/auth.js';
import { getTrending } from '../db/redis.js';
import { TWEET_COLUMNS, viewerFlags, toApiTweet } from '../utils/tweetShape.js';
import { attachExtras } from '../utils/tweetExtras.js';

const router = Router();

const likeEscape = (s) => s.replace(/[\\%_]/g, '\\$&');

// GET /api/search?q=...   ->  { query, tweets, users, hashtags }
//  - tweets:   full-text search (tsvector + GIN index) with prefix matching ("postg" finds "postgres")
//  - "#tag":   exact hashtag lookup through tweet_hashtags
//  - users:    username / display-name match (pg_trgm GIN index on username)
//  - hashtags: matching tags with how many posts use them
router.get('/', optionalAuth, async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const words = (q.replace(/^#/, '').match(/[\p{L}\p{N}_]+/gu) || []).slice(0, 6);
  if (!words.length) return res.json({ query: q, tweets: [], users: [], hashtags: [] });

  const viewer = req.userId || null;
  const isHashtag = q.startsWith('#');
  try {
    let tweetRows;
    if (isHashtag) {
      ({ rows: tweetRows } = await query(
        `SELECT ${TWEET_COLUMNS}, ${viewerFlags('$2')}
         FROM hashtags h
         JOIN tweet_hashtags th ON th.hashtag_id = h.id
         JOIN tweets t ON t.id = th.tweet_id AND t.created_at = th.tweet_created_at
         JOIN users u ON u.id = t.user_id
         WHERE h.tag = $1 AND t.deleted_at IS NULL AND u.deleted_at IS NULL
         ORDER BY t.created_at DESC LIMIT 30`,
        [words[0].toLowerCase(), viewer]
      ));
    } else {
      const tsquery = words.map((w) => `${w}:*`).join(' & ');
      ({ rows: tweetRows } = await query(
        `SELECT ${TWEET_COLUMNS}, ${viewerFlags('$2')}
         FROM tweets t
         JOIN users u ON u.id = t.user_id
         WHERE t.search_vector @@ to_tsquery('english', $1)
           AND t.deleted_at IS NULL AND u.deleted_at IS NULL
         ORDER BY ts_rank(t.search_vector, to_tsquery('english', $1)) DESC, t.created_at DESC
         LIMIT 30`,
        [tsquery, viewer]
      ));
    }
    const tweets = await attachExtras(tweetRows.map(toApiTweet), viewer);

    let users = [];
    if (!isHashtag) {
      const like = `%${likeEscape(words.join(' '))}%`;
      const prefix = `${likeEscape(words[0])}%`;
      const found = await query(
        `SELECT id, username, display_name, bio, avatar_url, is_verified, followers_count
         FROM users
         WHERE deleted_at IS NULL AND username <> 'guest' AND (username ILIKE $1 OR display_name ILIKE $1)
         ORDER BY (username ILIKE $2) DESC, followers_count DESC
         LIMIT 8`,
        [like, prefix]
      );
      users = found.rows.map((u) => ({
        id: u.id, username: u.username, displayName: u.display_name, handle: `@${u.username}`,
        bio: u.bio || '', avatar: u.avatar_url || '', isVerified: Boolean(u.is_verified),
        followersCount: u.followers_count,
      }));
    }

    const tagRows = await query(
      `SELECT h.tag, count(th.tweet_id)::int AS posts
       FROM hashtags h LEFT JOIN tweet_hashtags th ON th.hashtag_id = h.id
       WHERE h.tag LIKE $1
       GROUP BY h.tag ORDER BY posts DESC, h.tag LIMIT 8`,
      [`${likeEscape(words[0].toLowerCase())}%`]
    );

    res.json({
      query: q,
      tweets,
      users,
      hashtags: tagRows.rows.map((r) => ({ tag: `#${r.tag}`, postsCount: r.posts })),
    });
  } catch (error) {
    console.error('search:', error.message);
    res.status(500).json({ error: 'Search failed' });
  }
});

// Redis-only trending (time-decayed sorted set). The Explore page uses /api/trending (Postgres
// + Redis cache); this endpoint is kept so the Redis sorted-set implementation can be demonstrated.
router.get('/trending', async (_req, res) => {
  try {
    res.json(await getTrending(10));
  } catch (error) {
    console.warn('Redis trending unavailable:', error.message);
    res.json([]);
  }
});

export default router;
