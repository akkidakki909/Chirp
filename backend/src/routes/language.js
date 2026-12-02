import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { rateLimit } from '../db/redis.js';
import { analyzeLanguage } from '../utils/language.js';

const router = Router();

// Live preview while typing: nothing is stored. Rate limited because the composer calls it often.
router.post('/', requireAuth, async (req, res) => {
  try {
    const allowed = await rateLimit(`analyze:${req.userId}`, 120, 60).catch(() => true);
    if (allowed === false) return res.status(429).json({ error: 'Slow down a little.' });
    const text = String(req.body.text || '').slice(0, 280);
    res.json(analyzeLanguage(text));
  } catch (error) {
    console.error('analyze:', error.message);
    res.status(500).json({ error: 'Could not analyse the text.' });
  }
});

export default router;
