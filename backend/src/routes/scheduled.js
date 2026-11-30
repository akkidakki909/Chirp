import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { normalizeIntent } from '../utils/language.js';
import { parsePollInput } from '../utils/polls.js';
import { upload, discardUploads, uploadDir } from '../utils/uploads.js';
import { runSchedulerOnce } from '../utils/scheduler.js';
import fs from 'fs';
import path from 'path';

const router = Router();
const MIN_LEAD_MS = 60 * 1000;                 // at least 1 minute in the future
const MAX_LEAD_MS = 365 * 24 * 60 * 60 * 1000; // at most 1 year ahead
const MAX_PENDING = 50;                        // per user

const toApi = (r) => ({
  id: r.id, content: r.content, intent: r.intent, imageUrls: r.image_urls || [], poll: r.poll,
  scheduledFor: r.scheduled_for, status: r.status, publishedTweetId: r.published_tweet_id,
  publishedAt: r.published_at, error: r.error, createdAt: r.created_at,
});

function parseWhen(value) {
  const when = new Date(value);
  if (!value || Number.isNaN(when.getTime())) { const e = new Error('Pick a valid date and time.'); e.status = 400; throw e; }
  const lead = when.getTime() - Date.now();
  if (lead < MIN_LEAD_MS) { const e = new Error('Schedule at least 1 minute in the future.'); e.status = 400; throw e; }
  if (lead > MAX_LEAD_MS) { const e = new Error('You can schedule at most 1 year ahead.'); e.status = 400; throw e; }
  return when;
}

// Remove uploaded image files that belonged to a post that will never be published.
const removeImages = (urls = []) => urls.forEach((u) => {
  const file = path.join(uploadDir, path.basename(u));
  fs.promises.unlink(file).catch(() => {});
});

// Create (same multipart fields as POST /tweets, plus scheduledFor = ISO date-time)
router.post('/', requireAuth, upload.array('images', 4), async (req, res) => {
  const files = req.files || [];
  try {
    const text = String(req.body.content || '').trim();
    if (!text) { discardUploads(files); return res.status(400).json({ error: 'Write something before scheduling.' }); }
    if (text.length > 280) { discardUploads(files); return res.status(400).json({ error: 'Posts must be 280 characters or fewer.' }); }
    const when = parseWhen(req.body.scheduledFor);
    const poll = parsePollInput(req.body.poll);

    const { rows: [{ n }] } = await query(
      `SELECT count(*)::int AS n FROM scheduled_tweets WHERE user_id = $1 AND status = 'pending'`, [req.userId]
    );
    if (n >= MAX_PENDING) { discardUploads(files); return res.status(400).json({ error: `You can have at most ${MAX_PENDING} scheduled posts.` }); }

    const { rows } = await query(
      `INSERT INTO scheduled_tweets (user_id, content, intent, image_urls, poll, scheduled_for)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.userId, text, normalizeIntent(req.body.intent), files.map((f) => `/uploads/${f.filename}`),
       poll ? JSON.stringify(poll) : null, when.toISOString()]
    );
    return res.status(201).json(toApi(rows[0]));
  } catch (error) {
    discardUploads(files);
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Schedule post error:', error);
    return res.status(500).json({ error: 'Could not schedule the post. Check that migration 008 was applied (npm run migrate:sync -- 008_scheduled_posts.sql).' });
  }
});

// My scheduled posts: ?status=pending (default) | history (published, failed, cancelled)
router.get('/', requireAuth, async (req, res) => {
  try {
    const history = req.query.status === 'history';
    const { rows } = await query(
      history
        ? `SELECT * FROM scheduled_tweets WHERE user_id = $1 AND status IN ('published','failed','cancelled')
           ORDER BY updated_at DESC LIMIT 30`
        : `SELECT * FROM scheduled_tweets WHERE user_id = $1 AND status IN ('pending','publishing')
           ORDER BY scheduled_for ASC LIMIT 100`,
      [req.userId]
    );
    return res.json({ items: rows.map(toApi) });
  } catch (error) {
    console.error('List scheduled error:', error);
    return res.status(500).json({ error: 'Could not load scheduled posts. Has migration 008 been applied?' });
  }
});

// Change the time (only while still pending)
router.patch('/:id', requireAuth, async (req, res) => {
  try {
    const when = parseWhen(req.body.scheduledFor);
    const { rows } = await query(
      `UPDATE scheduled_tweets SET scheduled_for = $3, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'pending' RETURNING *`,
      [req.params.id, req.userId, when.toISOString()]
    );
    if (!rows.length) return res.status(404).json({ error: 'Scheduled post not found, or it was already published.' });
    return res.json(toApi(rows[0]));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid id.' });
    console.error('Reschedule error:', error);
    return res.status(500).json({ error: 'Could not reschedule the post.' });
  }
});

// Cancel (pending only). A single conditional UPDATE: if the worker claimed it first, this simply matches nothing.
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `UPDATE scheduled_tweets SET status = 'cancelled', updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'pending' RETURNING image_urls`,
      [req.params.id, req.userId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Scheduled post not found, or it was already published.' });
    removeImages(rows[0].image_urls);
    return res.json({ ok: true });
  } catch (error) {
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid id.' });
    console.error('Cancel scheduled error:', error);
    return res.status(500).json({ error: 'Could not cancel the post.' });
  }
});

// Publish right now instead of waiting (handy for demos): moves the time to now and runs one worker pass.
router.post('/:id/publish-now', requireAuth, async (req, res) => {
  try {
    const { rowCount } = await query(
      `UPDATE scheduled_tweets SET scheduled_for = now(), updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'pending'`, [req.params.id, req.userId]
    );
    if (!rowCount) return res.status(404).json({ error: 'Scheduled post not found, or it was already published.' });
    await runSchedulerOnce();
    const { rows } = await query('SELECT * FROM scheduled_tweets WHERE id = $1', [req.params.id]);
    return res.json(toApi(rows[0]));
  } catch (error) {
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid id.' });
    console.error('Publish-now error:', error);
    return res.status(500).json({ error: 'Could not publish the post.' });
  }
});

export default router;
