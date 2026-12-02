import { Router } from 'express';
import { query } from '../db/pool.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';
import { TWEET_COLUMNS, viewerFlags, toApiTweet } from '../utils/tweetShape.js';
import { attachExtras } from '../utils/tweetExtras.js';
import { hasTable } from '../utils/features.js';
import { followUser } from './follows.js';

const router = Router();

// NEW: "Who to follow" — real users the viewer does not follow yet, most-followed first.
// (Must be declared before '/:username' or "suggestions" would be treated as a username.)
router.get('/suggestions', requireAuth, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 5, 1), 20);
    const { rows } = await query(
      `SELECT u.id, u.username, u.display_name, u.bio, u.avatar_url, u.is_verified, u.followers_count
       FROM users u
       WHERE u.id <> $1 AND u.deleted_at IS NULL AND u.username <> 'guest'
         AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $1 AND f.followee_id = u.id)
       ORDER BY u.followers_count DESC, u.created_at DESC
       LIMIT $2`,
      [req.userId, limit]
    );
    res.json({
      users: rows.map((u) => ({
        id: u.id, username: u.username, displayName: u.display_name, handle: `@${u.username}`,
        bio: u.bio || '', avatar: u.avatar_url || '', isVerified: Boolean(u.is_verified),
        followersCount: u.followers_count, isFollowing: false,
      })),
    });
  } catch (error) {
    console.error('suggestions:', error.message);
    res.status(500).json({ error: 'Could not load suggestions' });
  }
});

router.get('/:username', optionalAuth, async (req, res) => {
  try {
    const viewer = req.userId || null;
    const { rows } = await query(
      `SELECT u.id, u.username, u.display_name, u.bio, u.location, u.website, u.avatar_url, u.banner_url,
              u.is_verified, u.followers_count, u.following_count, u.posts_count, u.created_at,
              CASE WHEN $2::uuid IS NULL THEN false
                   ELSE EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $2 AND f.followee_id = u.id) END AS is_following
       FROM users u WHERE lower(u.username) = lower($1) AND u.deleted_at IS NULL`,
      [req.params.username, viewer]
    );
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });
    const user = rows[0];

    const posts = await query(
      `SELECT ${TWEET_COLUMNS}, ${viewerFlags('$2')}
       FROM tweets t JOIN users u ON u.id = t.user_id
       WHERE (t.user_id = $1${(await hasTable('tweet_coauthors')) ? ` OR EXISTS (SELECT 1 FROM tweet_coauthors c WHERE c.tweet_id = t.id
                  AND c.tweet_created_at = t.created_at AND c.user_id = $1)` : ''})
         AND t.deleted_at IS NULL AND t.parent_tweet_id IS NULL
       ORDER BY t.created_at DESC LIMIT 50`,
      [user.id, viewer]
    );
    const tweets = await attachExtras(posts.rows.map(toApiTweet), viewer);
    res.json({ user, posts: tweets });
  } catch (error) {
    console.error('profile:', error.message);
    res.status(500).json({ error: 'Could not load profile' });
  }
});

router.post('/:userId/follow', requireAuth, async (req, res) => {
  try {
    if (req.params.userId === req.userId) return res.status(400).json({ error: 'Cannot follow yourself' });
    const result = await followUser(req.userId, req.params.userId);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ following: true });
  } catch (error) {
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid user id' });
    console.error('follow profile:', error.message);
    res.status(500).json({ error: 'Could not follow user' });
  }
});

router.delete('/:userId/follow', requireAuth, async (req, res) => {
  try {
    await query('DELETE FROM follows WHERE follower_id = $1 AND followee_id = $2', [req.userId, req.params.userId]);
    res.json({ following: false });
  } catch (error) {
    if (error.code === '22P02') return res.status(400).json({ error: 'Invalid user id' });
    res.status(500).json({ error: 'Could not unfollow user' });
  }
});

export default router;
