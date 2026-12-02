import { Router } from 'express';
import { query, pool } from '../db/pool.js';
import { requireAuth, optionalAuth } from '../middleware/auth.js';
import { checkIdempotency } from '../db/redis.js';
import { analyzeLanguage, normalizeIntent } from '../utils/language.js';
import { TWEET_COLUMNS, viewerFlags, toApiTweet } from '../utils/tweetShape.js';
import { parsePollInput } from '../utils/polls.js';
import { attachExtras } from '../utils/tweetExtras.js';
import { upload, discardUploads } from '../utils/uploads.js';
import { analysisColumns } from '../utils/sentimentStore.js';
import { createTweet, extractTags, saveHashtags, invalidateTrendingCache, authorRow } from '../utils/createTweet.js';

const router = Router();

// ---------------------------------------------------------------------------
// Create tweet (text, intent, up to 4 images, optional poll) — ONE transaction
// ---------------------------------------------------------------------------
router.post('/', requireAuth, upload.array('images', 4), async (req, res) => {
  const files = req.files || [];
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

    const imageUrls = files.map((file) => `/uploads/${file.filename}`);
    const shaped = await createTweet({
      userId: req.userId, text, intent, imageUrls, poll, parentTweetId,
    });
    return res.status(201).json(shaped);
  } catch (error) {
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
    await attachExtras(tweets, viewer);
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

    const analysisCols = await analysisColumns(analysis);
    const sets = analysisCols.map(([name], i) => `${name} = $${i + 3}`).join(', ');
    const n = analysisCols.length;
    const updated = await client.query(
      `UPDATE tweets
       SET content = $1, intent = $2, ${sets}, edit_count = COALESCE(edit_count, 0) + 1
       WHERE id = $${n + 3} AND created_at = $${n + 4}::timestamptz
       RETURNING *`,
      [text, intent, ...analysisCols.map(([, value]) => value), old.id, old.created_at_raw]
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
