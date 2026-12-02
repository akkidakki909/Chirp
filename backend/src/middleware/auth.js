import jwt from 'jsonwebtoken';
import { query } from '../db/pool.js';

// Verifies the JWT AND that the account still exists / is not disabled.
// (Before: a disabled user's old token kept working on every route except /auth/me.)
// Only `deleted_at` is read here so this keeps working even before migration 007 adds users.role.
export async function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return res.status(401).json({ error: 'Missing token' });

  let payload;
  try {
    payload = jwt.verify(header.slice(7), process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  try {
    // `role` exists from migration 007 on; before that fall back to deleted_at only so the app still runs.
    let rows;
    try {
      ({ rows } = await query('SELECT deleted_at, role FROM users WHERE id = $1', [payload.sub]));
    } catch (e) {
      if (e.code !== '42703') throw e;
      ({ rows } = await query('SELECT deleted_at FROM users WHERE id = $1', [payload.sub]));
    }
    if (!rows.length || rows[0].deleted_at) {
      return res.status(401).json({ error: 'Account not found or disabled.' });
    }
    req.userId = payload.sub;
    req.userRole = rows[0].role || 'user';

    // Guest accounts are read-only: the server refuses anything except reading, whatever the UI does.
    if (req.userRole === 'guest') {
      const isRead = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
      const harmlessPost = req.baseUrl === '/api/analyze'; // live mood preview stores nothing
      const privateArea = req.baseUrl === '/api/messages' || req.baseUrl === '/api/notifications';
      if (privateArea || (!isRead && !harmlessPost)) {
        return res.status(403).json({
          error: 'Guest accounts are read-only. Create a free account to post, like, follow and message.',
          code: 'GUEST_READ_ONLY',
        });
      }
    }
    return next();
  } catch (error) {
    console.error('Auth lookup failed:', error.message);
    return res.status(500).json({ error: 'Could not verify your session.' });
  }
}

// Attaches req.userId if a valid token is present, but doesn't block the request.
export function optionalAuth(req, _res, next) {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    try {
      req.userId = jwt.verify(header.slice(7), process.env.JWT_SECRET).sub;
    } catch { /* ignore */ }
  }
  next();
}
