import { query } from '../db/pool.js';
import { emitToUser } from '../realtime.js';

// Insert one notification row and push it to the recipient's live socket room.
// Notifications are secondary to the action that caused them: they never throw.
export async function notify({ userId, actorId, type, tweetId = null }) {
  if (!userId || !actorId || String(userId) === String(actorId)) return null;
  try {
    const { rows } = await query(
      `INSERT INTO notifications (user_id, actor_id, type, tweet_id)
       VALUES ($1, $2, $3, $4) RETURNING id, type, tweet_id, created_at`,
      [userId, actorId, type, tweetId]
    );
    emitToUser(userId, 'notification', {
      id: rows[0].id, type, tweetId, actorId, createdAt: rows[0].created_at,
    });
    return rows[0];
  } catch (error) {
    console.warn(`Notification (${type}) skipped:`, error.message);
    return null;
  }
}

// One set-based INSERT ... SELECT for all followers of an author's new post.
export async function notifyFollowersOfPost(authorId, tweetId) {
  try {
    const { rows } = await query(
      `INSERT INTO notifications (user_id, actor_id, type, tweet_id)
       SELECT follower_id, $1, 'post', $2 FROM follows
       WHERE followee_id = $1 AND follower_id <> $1
       RETURNING user_id, id, created_at`,
      [authorId, tweetId]
    );
    for (const row of rows) {
      emitToUser(row.user_id, 'notification', {
        id: row.id, type: 'post', tweetId, actorId: authorId, createdAt: row.created_at,
      });
    }
    return rows.length;
  } catch (error) {
    console.warn('Follower post notifications skipped:', error.message);
    return 0;
  }
}
