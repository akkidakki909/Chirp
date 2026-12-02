import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { normalizeIntent } from '../utils/language.js';
import { parsePollInput } from '../utils/polls.js';
import { upload, discardUploads, uploadDir } from '../utils/uploads.js';
import { createTweet } from '../utils/createTweet.js';
import { notify } from '../utils/notify.js';
import { emitToUser } from '../realtime.js';

// Co-authored posts.
// The post does NOT exist in `tweets` until the invitee accepts: it waits in coauthor_invites, so it cannot appear
// in any feed, profile, search result, trending tag or counter. Accepting publishes it through the normal createTweet().
const router = Router();
router.use(requireAuth);

const MAX_PENDING_SENT = 20;
const removeImages = (urls = []) => urls.forEach((u) => fs.promises.unlink(path.join(uploadDir, path.basename(u))).catch(() => {}));

const guard = (err, res, what) => {
  if (err.code === '22P02') return res.status(400).json({ error: 'Invalid id.' });
  if (err.code === '42P01') return res.status(503).json({ error: 'Co-authored posts need migration 010. Run: npm run migrate:sync' });
  console.error(`${what}:`, err.message);
  return res.status(500).json({ error: 'Something went wrong. Please try again.' });
};

const shape = (r) => ({
  id: r.id, content: r.content, intent: r.intent, imageUrls: r.image_urls || [], poll: r.poll,
  // a pending invite past its deadline is reported as expired (no background job needed)
  status: r.status === 'pending' && new Date(r.expires_at) < new Date() ? 'expired' : r.status,
  expiresAt: r.expires_at, createdAt: r.created_at, respondedAt: r.responded_at,
  publishedTweetId: r.published_tweet_id, error: r.error,
  author: { id: r.author_id, username: r.author_username, displayName: r.author_name, avatarUrl: r.author_avatar },
  invitee: { id: r.invitee_id, username: r.invitee_username, displayName: r.invitee_name, avatarUrl: r.invitee_avatar },
});

const SELECT_INVITE = `
  SELECT i.*, a.username AS author_username, a.display_name AS author_name, a.avatar_url AS author_avatar,
         v.username AS invitee_username, v.display_name AS invitee_name, v.avatar_url AS invitee_avatar
  FROM coauthor_invites i
  JOIN users a ON a.id = i.author_id
  JOIN users v ON v.id = i.invitee_id`;

// Create an invite (same multipart fields as POST /tweets, plus coAuthor = @username)
router.post('/invites', upload.array('images', 4), async (req, res) => {
  const files = req.files || [];
  try {
    const text = String(req.body.content || '').trim();
    if (!text) { discardUploads(files); return res.status(400).json({ error: 'Write something before inviting a co-author.' }); }
    if (text.length > 280) { discardUploads(files); return res.status(400).json({ error: 'Posts must be 280 characters or fewer.' }); }
    const username = String(req.body.coAuthor || '').trim().replace(/^@/, '');
    if (!username) { discardUploads(files); return res.status(400).json({ error: 'Enter the username of your co-author.' }); }
    const poll = parsePollInput(req.body.poll);

    const invitee = await query(
      `SELECT id, username FROM users WHERE lower(username) = lower($1) AND deleted_at IS NULL AND username <> 'guest'`, [username]
    );
    if (!invitee.rows.length) { discardUploads(files); return res.status(404).json({ error: `No user named @${username}.` }); }
    if (String(invitee.rows[0].id) === String(req.userId)) { discardUploads(files); return res.status(400).json({ error: 'You cannot invite yourself.' }); }

    const { rows: [{ n }] } = await query(
      `SELECT count(*)::int AS n FROM coauthor_invites WHERE author_id = $1 AND status = 'pending' AND expires_at > now()`, [req.userId]
    );
    if (n >= MAX_PENDING_SENT) { discardUploads(files); return res.status(400).json({ error: `You can have at most ${MAX_PENDING_SENT} open invitations.` }); }

    const { rows } = await query(
      `INSERT INTO coauthor_invites (author_id, invitee_id, content, intent, image_urls, poll)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [req.userId, invitee.rows[0].id, text, normalizeIntent(req.body.intent),
       files.map((f) => `/uploads/${f.filename}`), poll ? JSON.stringify(poll) : null]
    );
    await notify({ userId: invitee.rows[0].id, actorId: req.userId, type: 'coauthor_invite' });
    const full = await query(`${SELECT_INVITE} WHERE i.id = $1`, [rows[0].id]);
    return res.status(201).json(shape(full.rows[0]));
  } catch (error) {
    discardUploads(files);
    if (error.status) return res.status(error.status).json({ error: error.message });
    return guard(error, res, 'create-invite');
  }
});

// box=received (default) | sent
router.get('/invites', async (req, res) => {
  try {
    const sent = req.query.box === 'sent';
    const { rows } = await query(
      `${SELECT_INVITE} WHERE ${sent ? 'i.author_id' : 'i.invitee_id'} = $1
       ORDER BY (i.status = 'pending' AND i.expires_at > now()) DESC, i.created_at DESC LIMIT 50`, [req.userId]
    );
    return res.json({ items: rows.map(shape) });
  } catch (error) {
    return guard(error, res, 'list-invites');
  }
});

router.get('/pending-count', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT count(*)::int AS count FROM coauthor_invites WHERE invitee_id = $1 AND status = 'pending' AND expires_at > now()`, [req.userId]
    );
    return res.json({ count: rows[0].count });
  } catch (error) {
    return res.json({ count: 0 }); // before migration 010 there is simply nothing pending
  }
});

// Accept: claim the invite atomically, then publish. Two clicks (or two devices) can never publish twice.
router.post('/invites/:id/accept', async (req, res) => {
  let invite;
  try {
    const claimed = await query(
      `UPDATE coauthor_invites SET status = 'accepted', responded_at = now()
       WHERE id = $1 AND invitee_id = $2 AND status = 'pending' AND expires_at > now()
       RETURNING *`, [req.params.id, req.userId]
    );
    invite = claimed.rows[0];
    if (!invite) return res.status(404).json({ error: 'This invitation is no longer available (already answered, cancelled or expired).' });

    const tweet = await createTweet({
      userId: invite.author_id, text: invite.content, intent: invite.intent, imageUrls: invite.image_urls || [],
      poll: invite.poll ? parsePollInput(invite.poll) : null,
      coAuthor: { userId: req.userId, inviteId: invite.id },
    });
    await query('UPDATE coauthor_invites SET published_tweet_id = $2 WHERE id = $1', [invite.id, tweet.id]);
    await notify({ userId: invite.author_id, actorId: req.userId, type: 'coauthor_accept', tweetId: tweet.id });
    emitToUser(invite.author_id, 'coauthor', { id: invite.id, status: 'accepted', tweetId: tweet.id });
    return res.json({ ok: true, tweetId: tweet.id });
  } catch (error) {
    if (invite) {
      await query(`UPDATE coauthor_invites SET status = 'failed', error = $2 WHERE id = $1`, [invite.id, String(error.message).slice(0, 300)]).catch(() => {});
    }
    return guard(error, res, 'accept-invite');
  }
});

router.post('/invites/:id/decline', async (req, res) => {
  try {
    const { rows } = await query(
      `UPDATE coauthor_invites SET status = 'declined', responded_at = now()
       WHERE id = $1 AND invitee_id = $2 AND status = 'pending' RETURNING author_id, image_urls`, [req.params.id, req.userId]
    );
    if (!rows.length) return res.status(404).json({ error: 'This invitation is no longer available.' });
    removeImages(rows[0].image_urls);
    emitToUser(rows[0].author_id, 'coauthor', { id: req.params.id, status: 'declined' });
    return res.json({ ok: true });
  } catch (error) {
    return guard(error, res, 'decline-invite');
  }
});

// The author withdraws a still-pending invite
router.delete('/invites/:id', async (req, res) => {
  try {
    const { rows } = await query(
      `UPDATE coauthor_invites SET status = 'cancelled', responded_at = now()
       WHERE id = $1 AND author_id = $2 AND status = 'pending' RETURNING invitee_id, image_urls`, [req.params.id, req.userId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Invitation not found or already answered.' });
    removeImages(rows[0].image_urls);
    emitToUser(rows[0].invitee_id, 'coauthor', { id: req.params.id, status: 'cancelled' });
    return res.json({ ok: true });
  } catch (error) {
    return guard(error, res, 'cancel-invite');
  }
});

export default router;
