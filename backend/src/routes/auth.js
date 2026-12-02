import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { query } from '../db/pool.js';
import { rateLimit } from '../db/redis.js';

import { requireAuth } from '../middleware/auth.js';

const router = Router();

function toPublicUser(u) {
  return {
    id: u.id, username: u.username, displayName: u.display_name, handle: '@' + u.username,
    email: u.email, bio: u.bio, avatar: u.avatar_url, banner: u.banner_url,
    isVerified: u.is_verified, followersCount: u.followers_count,
    followingCount: u.following_count, postsCount: u.posts_count,
    role: u.role,
  };
}

router.post('/register', async (req, res) => {
  const username = String(req.body.username || '').trim();
  const displayName = String(req.body.displayName || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  if (!username || !displayName || !email || !password) {
    return res.status(400).json({ error: 'username, displayName, email, password are required' });
  }
  // Same rule as the database CHECK on users.username
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
    return res.status(400).json({ error: 'Username must be 3-20 characters: letters, numbers or underscore.' });
  }
  if (displayName.length > 50) return res.status(400).json({ error: 'Display name must be 50 characters or fewer.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });

  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await query(
      `INSERT INTO users (username, display_name, email, password_hash, avatar_url)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [username, displayName, email, hash, `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(username)}`]
    );
    const user = rows[0];
    const token = jwt.sign({ sub: user.id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.status(201).json({ token, user: toPublicUser(user) });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Username or email already taken' });
    if (err.code === '23514') return res.status(400).json({ error: 'Username or other field is not in a valid format.' });
    console.error(err);
    res.status(500).json({ error: 'Registration failed' });
  }
});


router.get('/me', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT * FROM users
       WHERE id = $1 AND deleted_at IS NULL`,
      [req.userId]
    );

    if (!rows.length) {
      return res.status(401).json({ error: 'Account not found or disabled.' });
    }

    return res.json({ user: toPublicUser(rows[0]) });
  } catch (error) {
    console.error('Restore session failed:', error.message);
    return res.status(500).json({ error: 'Could not verify session.' });
  }
});


router.post('/login', async (req, res) => {
  const email = String(req.body.email || '').trim();
  const password = String(req.body.password || '');
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });
  try {
    const { rows } = await query('SELECT * FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL', [email]);
    const user = rows[0];
    if (!user || user.role === 'guest' || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    const token = jwt.sign({ sub: user.id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: toPublicUser(user) });
  } catch (error) {
    console.error('Login failed:', error.message);
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

// Guest login: a shared READ-ONLY account (role 'guest', created by migration 010). No password involved.
// The write block lives in middleware/auth.js, so it holds no matter what the UI does.
router.post('/guest', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    const allowed = await rateLimit(`guest:${ip}`, 30, 600).catch(() => true);
    if (allowed === false) return res.status(429).json({ error: 'Too many guest sessions from this address. Try again in a few minutes.' });
    const { rows } = await query("SELECT * FROM users WHERE username = 'guest' AND role = 'guest' AND deleted_at IS NULL");
    if (!rows.length) return res.status(503).json({ error: 'Guest mode is not set up yet. Run: npm run migrate:sync' });
    const token = jwt.sign({ sub: rows[0].id }, process.env.JWT_SECRET, { expiresIn: '12h' });
    res.json({ token, user: toPublicUser(rows[0]) });
  } catch (error) {
    console.error('Guest login failed:', error.message);
    res.status(500).json({ error: 'Could not start a guest session.' });
  }
});

export default router;
