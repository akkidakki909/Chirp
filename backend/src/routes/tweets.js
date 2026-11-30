import { Router } from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { query, pool } from '../db/pool.js';
import { requireAuth, optionalAuth } from '../middleware/auth.js';
import { redis, bumpHashtag, checkIdempotency } from '../db/redis.js';
import { analyzeLanguage, normalizeIntent } from '../utils/language.js';
import { TWEET_COLUMNS, viewerFlags, toApiTweet } from '../utils/tweetShape.js';
import { attachPolls, insertPoll, parsePollInput } from '../utils/polls.js';
import { notify, notifyFollowersOfPost } from '../utils/notify.js';

const router = Router();

// ---------------------------------------------------------------------------
// Image upload (Multer, stored in backend/uploads and served from /uploads)
// ---------------------------------------------------------------------------
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadDir = path.resolve(__dirname, '../../uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const EXT_BY_MIME = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    // extension comes from the verified MIME type, not from the client-supplied file name
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${EXT_BY_MIME[file.mimetype] || '.bin'}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 4 },
  fileFilter: (_req, file, cb) => {
    if (!EXT_BY_MIME[file.mimetype]) {
      const err = new Error('Only JPG, PNG, GIF, and WEBP images are supported');
      err.status = 400;
      return cb(err);
    }
    return cb(null, true);
  },
});

// If the post is rejected after multer already wrote the files, don't leave orphans behind.
const discardUploads = (files = []) => files.forEach((f) => fs.promises.unlink(f.path).catch(() => {}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const extractTags = (text) => [...new Set([...text.matchAll(/#(\w+)/g)].map((m) => m[1].toLowerCase().slice(0, 100)))].slice(0, 10);
const extractMentions = (text) =>
  [...new Set([...text.matchAll(/(^|[^\w])@([a-zA-Z0-9_]{3,20})\b/g)].map((m) => m[2].toLowerCase()))].slice(0, 5);

// NOTE: `tweet.created_at` passed to these helpers is the TEXT form (created_at_raw). A JS Date keeps
// milliseconds only, Postgres keeps microseconds, so a Date would never equal the partition key again.
async function saveHashtags(client, tweet, tags) {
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
async function invalidateTrendingCache() {
  try {
    await redis.del('cache:trending:hourly', 'cache:trending:daily');
  } catch (error) {
    console.warn('Trending cache invalidation skipped:', error.message);
  }
}

async function authorRow(userId) {
  const { rows } = await query(
    'SELECT username, display_name, avatar_url, is_verified FROM users WHERE id = $1',
    [userId]
  );
  return rows[0] || {};
}

// ---------------------------------------------------------------------------
// Create tweet (text, intent, up to 4 images, optional poll) — ONE transaction
// ---------------------------------------------------------------------------
router.post('/', requireAuth, upload.array('images', 4), async (req, res) => {
  const files = req.files || [];
  let client;
  try {
    const { content, parentTweetId, idempotencyKey } = req.body;
    const intent = normalizeIntent(req.body.intent);
    const text = String(content || '').trim();

    if (!text) {
      discardUploads(files);
      return res.status(400).json({ error: 'Write something before posting (text is required).' });
    }
    if (text.length > 280) {
      discardUploads(files);
      return res.status(400).json({ error: 'Posts must be 280 characters or fewer.' });
    }

    let poll = null;
    try {
      poll = parsePollInput(req.body.poll);
    } catch (pollError) {
      discardUploads(files);
      return res.status(pollError.status || 400).json({ error: pollError.message });
    }
    if (poll && parentTweetId) {
      discardUploads(files);
      return res.status(400).json({ error: 'Replies cannot contain a poll.' });
    }

    if (idempotencyKey) {
      try {
        if (!(await checkIdempotency(idempotencyKey))) {
          discardUploads(files);
          return res.status(409).json({ error: 'Duplicate submission ignored' });
        }
      } catch (redisError) {
        console.warn('Idempotency check skipped because Redis is unavailable:', redisError.message);
      }
    }

    const analysis = analyzeLanguage(text);
    const imageUrls = files.map((file) => `/uploads/${file.filename}`);
    const tags = extractTags(text);

    client = await pool.connect();
    await client.query('BEGIN');

    // The trigger trg_tweets_parent_exists rejects a reply to a missing parent (SQLSTATE 23503).
    const inserted = await client.query(
      `INSERT INTO tweets
         (user_id, content, parent_tweet_id, image_urls, intent, neutrality_score, sentiment, opinion_strength)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *, created_at::text AS created_at_raw`,
      [req.userId, text, parentTweetId || null, imageUrls, intent,
       analysis.neutralityScore, analysis.sentiment, analysis.opinionStrength]
    );
    const tweet = inserted.rows[0];

    const exact = { id: tweet.id, created_at: tweet.created_at_raw };
    if (poll) await insertPoll(client, exact, poll);
    await saveHashtags(client, exact, tags);
    await client.query('COMMIT');
    client.release();
    client = null;

    // ----- everything below is secondary: the post is already safely committed -----
    let parentAuthorId = null;
    if (parentTweetId) {
      const parent = await query(
        'SELECT user_id FROM tweets WHERE id = $1 ORDER BY created_at DESC LIMIT 1', [parentTweetId]
      ).catch(() => ({ rows: [] }));
      parentAuthorId = parent.rows[0]?.user_id || null;
      if (parentAuthorId) await notify({ userId: parentAuthorId, actorId: req.userId, type: 'reply', tweetId: tweet.id });
    } else {
      await notifyFollowersOfPost(req.userId, tweet.id);
    }

    const mentions = extractMentions(text);
    if (mentions.length) {
      try {
        const found = await query(
          'SELECT id FROM users WHERE lower(username) = ANY($1::text[]) AND deleted_at IS NULL', [mentions]
        );
        for (const row of found.rows) {
          if (String(row.id) !== String(parentAuthorId)) {
            await notify({ userId: row.id, actorId: req.userId, type: 'mention', tweetId: tweet.id });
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

    const shaped = toApiTweet({ ...tweet, ...(await authorRow(req.userId)) });
    await attachPolls([shaped], req.userId);
    return res.status(201).json(shaped);
  } catch (error) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch { /* ignore */ }
      client.release();
    }
    discardUploads(files);
    console.error('Create tweet error:', error);
    if (error.code === '23503') {
      return res.status(404).json({ error: 'The post you are replying to no longer exists.' });
    }
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid post id.' });
    const status = error.status || 500;
    return res.status(status).json({
      error: status === 500 ? 'Could not create post. Check database migrations and backend logs.' : error.message,
    });
  }
});

// ---------------------------------------------------------------------------
// Recursive CTE: the post plus all of its replies (any depth)
// ---------------------------------------------------------------------------
router.get('/:id/thread', optionalAuth, async (req, res) => {
  try {
    const viewer = req.userId || null;
    const { rows } = await query(
      `WITH RECURSIVE thread AS (
         SELECT id, user_id, content, parent_tweet_id, intent, edit_count, like_count, retweet_count,
                reply_count, created_at, image_urls, 0 AS depth
         FROM tweets
         WHERE id = $1 AND deleted_at IS NULL

         UNION ALL

         SELECT c.id, c.user_id, c.content, c.parent_tweet_id, c.intent, c.edit_count, c.like_count,
                c.retweet_count, c.reply_count, c.created_at, c.image_urls, th.depth + 1
         FROM tweets c
         JOIN thread th ON c.parent_tweet_id = th.id
         WHERE c.deleted_at IS NULL AND th.depth < 25
       )
       SELECT ${TWEET_COLUMNS}, t.depth, ${viewerFlags('$2')}
       FROM thread t
       JOIN users u ON u.id = t.user_id
       ORDER BY t.depth, t.created_at`,
      [req.params.id, viewer]
    );
    if (!rows.length) return res.status(404).json({ error: 'Post not found.' });
    const tweets = rows.map((row) => ({ ...toApiTweet(row), depth: row.depth }));
    await attachPolls(tweets, viewer);
    return res.json(tweets);
  } catch (error) {
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid post id.' });
    console.error('Thread loading error:', error);
    return res.status(500).json({ error: 'Could not load thread.' });
  }
});

// ---------------------------------------------------------------------------
// Edit a post (author only). Old text goes to tweet_edit_history, hashtags are re-synced.
// ---------------------------------------------------------------------------
router.patch('/:id', requireAuth, async (req, res) => {
  const text = String(req.body.content || '').trim();
  if (!text) return res.status(400).json({ error: 'Post text cannot be empty.' });
  if (text.length > 280) return res.status(400).json({ error: 'Posts must be 280 characters or fewer.' });

  const intent = normalizeIntent(req.body.intent);
  const analysis = analyzeLanguage(text);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT *, created_at::text AS created_at_raw FROM tweets
       WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
       ORDER BY created_at DESC LIMIT 1
       FOR UPDATE`,
      [req.params.id, req.userId]
    );
    if (!found.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Post not found or you do not own it.' });
    }
    const old = found.rows[0];

    await client.query(
      `INSERT INTO tweet_edit_history (tweet_id, tweet_created_at, editor_id, previous_content, new_content)
       VALUES ($1, $2::timestamptz, $3, $4, $5)`,
      [old.id, old.created_at_raw, req.userId, old.content, text]
    );

    const updated = await client.query(
      `UPDATE tweets
       SET content = $1, intent = $2, neutrality_score = $3, sentiment = $4, opinion_strength = $5,
           edit_count = COALESCE(edit_count, 0) + 1
       WHERE id = $6 AND created_at = $7::timestamptz
       RETURNING *`,
      [text, intent, analysis.neutralityScore, analysis.sentiment, analysis.opinionStrength, old.id, old.created_at_raw]
    );

    // hashtags may have changed in the new text: rebuild this tweet's tag links
    await client.query('DELETE FROM tweet_hashtags WHERE tweet_id = $1', [old.id]);
    await saveHashtags(client, { id: old.id, created_at: old.created_at_raw }, extractTags(text));

    await client.query('COMMIT');
    await invalidateTrendingCache();
    const shaped = toApiTweet({ ...updated.rows[0], ...(await authorRow(req.userId)) });
    return res.json(shaped);
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) { console.error('Edit rollback error:', rollbackError); }
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid post id.' });
    console.error('Edit tweet error:', error);
    return res.status(500).json({ error: 'Could not edit post.' });
  } finally {
    client.release();
  }
});

// ---------------------------------------------------------------------------
// Edit history: every version, oldest first. The last entry is the current text.
// ---------------------------------------------------------------------------
router.get('/:id/history', requireAuth, async (req, res) => {
  try {
    const tweet = await query(
      `SELECT id, created_at, created_at::text AS created_at_raw, content, edit_count FROM tweets
       WHERE id = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`,
      [req.params.id]
    );
    if (!tweet.rows.length) return res.status(404).json({ error: 'Post not found.' });
    const current = tweet.rows[0];

    const { rows } = await query(
      `SELECT previous_content, new_content, edited_at FROM tweet_edit_history
       WHERE tweet_id = $1 AND tweet_created_at = $2::timestamptz ORDER BY edited_at ASC`,
      [current.id, current.created_at_raw]
    );

    const history = [{ content: rows.length ? rows[0].previous_content : current.content, editedAt: current.created_at }];
    for (const row of rows) history.push({ content: row.new_content, editedAt: row.edited_at });

    return res.json({ editCount: current.edit_count || 0, history });
  } catch (error) {
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid post id.' });
    console.error('Edit history error:', error);
    return res.status(500).json({ error: 'Could not load edit history.' });
  }
});

// ---------------------------------------------------------------------------
// Delete a post (soft delete; trg_tweets_soft_delete fixes the counters)
// ---------------------------------------------------------------------------
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `UPDATE tweets SET deleted_at = NOW()
       WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
       RETURNING id`,
      [req.params.id, req.userId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Not found or not yours' });
    return res.status(204).end();
  } catch (error) {
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid post id.' });
    console.error('Delete tweet error:', error);
    return res.status(500).json({ error: 'Could not delete post.' });
  }
});

export default router;
