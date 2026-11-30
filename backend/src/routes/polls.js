import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { getPoll } from '../utils/polls.js';

const router = Router();

// POST /api/polls/:pollId/vote  { optionId }
// "One vote per user per poll" and "poll must still be open" are enforced by the DATABASE
// (primary key on poll_votes + trg_poll_votes_guard), the route only translates the errors.
router.post('/:pollId/vote', requireAuth, async (req, res) => {
  const { optionId } = req.body || {};
  if (!optionId) return res.status(400).json({ error: 'optionId is required.' });
  try {
    await query(
      'INSERT INTO poll_votes (poll_id, user_id, option_id) VALUES ($1, $2, $3)',
      [req.params.pollId, req.userId, optionId]
    );
    return res.json({ poll: await getPoll(req.params.pollId, req.userId) });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'You have already voted in this poll.' });
    if (error.code === '23514') return res.status(400).json({ error: 'This poll has ended.' });
    if (error.code === '23503') return res.status(404).json({ error: 'Poll or option not found.' });
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid poll or option id.' });
    console.error('Vote failed:', error.message);
    return res.status(500).json({ error: 'Could not record your vote.' });
  }
});

router.get('/:pollId', requireAuth, async (req, res) => {
  try {
    const poll = await getPoll(req.params.pollId, req.userId);
    if (!poll) return res.status(404).json({ error: 'Poll not found.' });
    return res.json({ poll });
  } catch (error) {
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid poll id.' });
    console.error('Load poll failed:', error.message);
    return res.status(500).json({ error: 'Could not load poll.' });
  }
});

export default router;
