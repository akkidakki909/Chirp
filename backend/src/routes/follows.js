import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { notify } from '../utils/notify.js';

const router = Router();

// Shared by /api/follows/:id and /api/profiles/:id/follow.
export async function followUser(followerId, followeeId) {
  const target = await query('SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL', [followeeId]);
  if (!target.rowCount) return { status: 404, error: 'User not found' };
  const inserted = await query(
    `INSERT INTO follows (follower_id, followee_id) VALUES ($1,$2)
     ON CONFLICT DO NOTHING RETURNING follower_id`,
    [followerId, followeeId]
  );
  // only a NEW follow produces a notification (the old code notified on every repeated click)
  if (inserted.rowCount) await notify({ userId: followeeId, actorId: followerId, type: 'follow' });
  return { status: 200, following: true };
}

router.post('/:userId', requireAuth, async (req, res) => {
  if (req.params.userId === req.userId) return res.status(400).json({ error: "Can't follow yourself" });
  try {
    const result = await followUser(req.userId, req.params.userId);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(204).end();
  } catch (err) {
    if (err.code === '22P02') return res.status(400).json({ error: 'Invalid user id' });
    console.error('Follow failed:', err.message);
    res.status(500).json({ error: 'Could not follow user' });
  }
});

router.delete('/:userId', requireAuth, async (req, res) => {
  try {
    await query('DELETE FROM follows WHERE follower_id = $1 AND followee_id = $2', [req.userId, req.params.userId]);
    res.status(204).end();
  } catch (err) {
    if (err.code === '22P02') return res.status(400).json({ error: 'Invalid user id' });
    console.error('Unfollow failed:', err.message);
    res.status(500).json({ error: 'Could not unfollow user' });
  }
});

export default router;
