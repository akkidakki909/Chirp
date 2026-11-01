
import { Router } from 'express';
import { query, pool } from '../db/pool.js';
import { requireAuth, optionalAuth } from '../middleware/auth.js';
import { bumpHashtag, checkIdempotency } from '../db/redis.js';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const router = Router();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadDir = path.resolve(__dirname, '../../uploads');

fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 4 },
  fileFilter: (_req, file, cb) => {
    if (!['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(file.mimetype)) {
      const err = new Error('Only JPG, PNG, GIF, and WEBP images are supported');
      err.status = 400;
      return cb(err);
    }
    cb(null, true);
  },
});

// Rule-based language analysis.
// This is NOT a fact-checker or truth detector.
function analyzeLanguage(text = '') {
  const value = String(text).toLowerCase();

  const positive = [
    'great', 'excellent', 'amazing', 'good', 'love',
    'wonderful', 'fantastic', 'awesome', 'happy',
    'best', 'brilliant', 'helpful', 'beautiful'
  ];

  const negative = [
    'hate', 'terrible', 'awful', 'bad', 'worst',
    'horrible', 'stupid', 'idiot', 'angry',
    'disgusting', 'sad', 'useless', 'pathetic'
  ];

  const opinion = [
    'i think', 'i feel', 'in my opinion', 'i believe',
    'i hate', 'i love', 'should', 'must',
    'clearly', 'obviously'
  ];

  const count = (words) =>
    words.reduce((total, word) => {
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matches = value.match(new RegExp(`\\b${escaped}\\b`, 'g'));
      return total + (matches ? matches.length : 0);
    }, 0);

  const pos = count(positive);
  const neg = count(negative);
  const opinionHits = count(opinion);

  const emotionalPunctuation = (value.match(/[!?]/g) || []).length;
  const emotionalWords = pos + neg;

  let sentiment = 'Neutral';

  if (pos > neg) {
    sentiment = 'Positive';
  } else if (neg > pos) {
    sentiment = 'Negative';
  } else if (pos > 0 && neg > 0) {
    sentiment = 'Mixed';
  }

  const neutralityScore = Math.max(
    0,
    Math.min(
      100,
      90 -
        emotionalWords * 22 -
        opinionHits * 12 -
        Math.min(emotionalPunctuation, 4) * 4
    )
  );

  const opinionStrength = Math.max(
    0,
    Math.min(
      100,
      15 +
        opinionHits * 28 +
        emotionalWords * 18 +
        Math.min(emotionalPunctuation, 4) * 7
    )
  );

  return {
    neutralityScore,
    sentiment,
    opinionStrength,
  };
}

function estimateNeutrality(text) {
  return analyzeLanguage(text).neutralityScore;
}

function toPublicTweet(t) {
  const analysis = analyzeLanguage(t.content || '');

  return {
    id: t.id,
    userId: t.user_id,
    content: t.content,
    parentTweetId: t.parent_tweet_id,

    intent: t.intent || 'discussion',

    neutralityScore: analysis.neutralityScore,
    sentiment: analysis.sentiment,
    opinionStrength: analysis.opinionStrength,

    editCount: t.edit_count || 0,
    isEdited: (t.edit_count || 0) > 0,

    likeCount: t.like_count,
    retweetCount: t.retweet_count,
    replyCount: t.reply_count,

    createdAt: t.created_at,
    imageUrls: t.image_urls || [],

    images: (t.image_urls || []).map((url) =>
      url.startsWith('http')
        ? url
        : `http://localhost:${process.env.PORT || 5000}${url}`
    ),

    user: t.username
      ? {
          id: t.user_id,
          username: t.username,
          displayName: t.display_name || t.username,
          handle: `@${t.username}`,
          avatar: t.avatar_url || '',
          isVerified: !!t.is_verified,
        }
      : undefined,
  };
}

// ---------- Create tweet ----------

router.post('/', requireAuth, upload.array('images', 4), async (req, res) => {
  try {
    const { content, parentTweetId, idempotencyKey } = req.body;

    const allowedIntents = [
      'inform',
      'opinion',
      'question',
      'discussion',
      'experience',
      'humor',
    ];

    const intent = allowedIntents.includes(req.body.intent)
      ? req.body.intent
      : 'discussion';

    const text = String(content || '').trim();

    if (!text) {
      return res.status(400).json({
        error: 'Write something before posting (text is required).',
      });
    }

    if (text.length > 280) {
      return res.status(400).json({
        error: 'Posts must be 280 characters or fewer.',
      });
    }

    const imageUrls = (req.files || []).map(
      (file) => `/uploads/${file.filename}`
    );

    if (idempotencyKey) {
      try {
        const isNew = await checkIdempotency(idempotencyKey);

        if (!isNew) {
          return res.status(409).json({
            error: 'Duplicate submission ignored',
          });
        }
      } catch (redisError) {
        console.warn(
          'Idempotency check skipped because Redis is unavailable:',
          redisError.message
        );
      }
    }

    const { rows } = await query(
      `INSERT INTO tweets
        (user_id, content, parent_tweet_id, is_reply, image_urls, intent, neutrality_score)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        req.userId,
        text,
        parentTweetId || null,
        !!parentTweetId,
        imageUrls,
        intent,
        estimateNeutrality(text),
      ]
    );

    const tweet = rows[0];

    // Notifications are secondary to post creation.
    try {
      if (parentTweetId) {
        const parent = await query(
          `SELECT user_id FROM tweets
           WHERE id = $1 AND deleted_at IS NULL
           ORDER BY created_at DESC LIMIT 1`,
          [parentTweetId]
        );

        if (
          parent.rows[0] &&
          parent.rows[0].user_id !== req.userId
        ) {
          await query(
            `INSERT INTO notifications(user_id, actor_id, type, tweet_id)
             VALUES($1, $2, 'reply', $3)`,
            [parent.rows[0].user_id, req.userId, tweet.id]
          );
        }
      } else {
        await query(
          `INSERT INTO notifications(user_id, actor_id, type, tweet_id)
           SELECT follower_id, $1, 'post', $2
           FROM follows
           WHERE followee_id = $1 AND follower_id <> $1`,
          [req.userId, tweet.id]
        );
      }
    } catch (notificationError) {
      console.warn(
        'Post saved; notification creation skipped:',
        notificationError.message
      );
    }

    // Extract hashtags and update trending.
    const tags = [...text.matchAll(/#(\w+)/g)].map((m) => m[1]);

    for (const tag of tags) {
      const { rows: hashtags } = await query(
        `INSERT INTO hashtags (tag)
         VALUES ($1)
         ON CONFLICT (tag) DO UPDATE SET tag = EXCLUDED.tag
         RETURNING id`,
        [tag.toLowerCase()]
      );

      await query(
        `INSERT INTO tweet_hashtags
          (tweet_id, tweet_created_at, hashtag_id)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [tweet.id, tweet.created_at, hashtags[0].id]
      );

      try {
        await bumpHashtag(tag);
      } catch (redisError) {
        console.warn(
          'Trending score update skipped:',
          redisError.message
        );
      }
    }

    return res.status(201).json(toPublicTweet(tweet));
  } catch (error) {
    console.error('Create tweet error:', error);

    const status = error.status || 500;

    return res.status(status).json({
      error:
        status === 500
          ? 'Could not create post. Check database migrations and backend logs.'
          : error.message,
    });
  }
});

// ---------- Recursive CTE: full thread ----------

router.get('/:id/thread', optionalAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `WITH RECURSIVE thread AS (
         SELECT id, user_id, content, parent_tweet_id, created_at,
                like_count, retweet_count, reply_count, image_urls,
                0 AS depth
         FROM tweets
         WHERE id = $1

         UNION ALL

         SELECT t.id, t.user_id, t.content, t.parent_tweet_id,
                t.created_at, t.like_count, t.retweet_count,
                t.reply_count, t.image_urls, th.depth + 1
         FROM tweets t
         JOIN thread th ON t.parent_tweet_id = th.id
       )
       SELECT th.*, u.username, u.display_name, u.avatar_url, u.is_verified
       FROM thread th
       JOIN users u ON u.id = th.user_id
       ORDER BY th.depth, th.created_at`,
      [req.params.id]
    );

    return res.json(rows.map(toPublicTweet));
  } catch (error) {
    console.error('Thread loading error:', error);
    return res.status(500).json({ error: 'Could not load thread.' });
  }
});

// ---------- Edit a post ----------

router.patch('/:id', requireAuth, async (req, res) => {
  const text = String(req.body.content || '').trim();

  if (!text) {
    return res.status(400).json({
      error: 'Post text cannot be empty.',
    });
  }

  if (text.length > 280) {
    return res.status(400).json({
      error: 'Posts must be 280 characters or fewer.',
    });
  }

  const allowedIntents = [
    'inform',
    'opinion',
    'question',
    'discussion',
    'experience',
    'humor',
  ];

  const intent = allowedIntents.includes(req.body.intent)
    ? req.body.intent
    : 'discussion';

  const analysis = analyzeLanguage(text);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const found = await client.query(
      `SELECT *
       FROM tweets
       WHERE id = $1
         AND user_id = $2
         AND deleted_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [req.params.id, req.userId]
    );

    if (!found.rows.length) {
      await client.query('ROLLBACK');

      return res.status(404).json({
        error: 'Post not found or you do not own it.',
      });
    }

    const old = found.rows[0];

    // Save the previous version before updating the post.
    await client.query(
  `INSERT INTO tweet_edit_history
    (tweet_id, tweet_created_at, editor_id, old_content,
     previous_content, new_content)
   VALUES ($1, $2, $3, $4, $5, $6)`,
  [
    old.id,
    old.created_at,
    req.userId,
    old.content,
    old.content,
    text,
  ]
);

    // Update post and all language-analysis values.
    const updated = await client.query(
      `UPDATE tweets
       SET content = $1,
           intent = $2,
           neutrality_score = $3,
           sentiment = $4,
           opinion_strength = $5,
           edit_count = COALESCE(edit_count, 0) + 1
       WHERE id = $6 AND created_at = $7
       RETURNING *`,
      [
        text,
        intent,
        analysis.neutralityScore,
        analysis.sentiment,
        analysis.opinionStrength,
        old.id,
        old.created_at,
      ]
    );

    await client.query('COMMIT');

    return res.json(toPublicTweet(updated.rows[0]));
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      console.error('Edit rollback error:', rollbackError);
    }

    console.error('Edit tweet error:', error);

    return res.status(500).json({
      error: error.message || 'Could not edit post.',
    });
  } finally {
    client.release();
  }
});

// ---------- Edit history ----------

router.get('/:id/history', requireAuth, async (req, res) => {
  try {
    const tweet = await query(
      `SELECT id, created_at, user_id, content, edit_count
       FROM tweets
       WHERE id = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [req.params.id]
    );

    if (!tweet.rows.length) {
      return res.status(404).json({
        error: 'Post not found.',
      });
    }

    const { rows } = await query(
      `SELECT previous_content, new_content, edited_at
       FROM tweet_edit_history
       WHERE tweet_id = $1 AND tweet_created_at = $2
       ORDER BY edited_at ASC`,
      [tweet.rows[0].id, tweet.rows[0].created_at]
    );

    const history = rows.map((row) => ({
      content: row.previous_content,
      editedAt: row.edited_at,
    }));

    history.push({
      content: tweet.rows[0].content,
      editedAt: new Date().toISOString(),
    });

    return res.json({
      editCount: tweet.rows[0].edit_count || 0,
      history,
    });
  } catch (error) {
    console.error('Edit history error:', error);

    return res.status(500).json({
      error: 'Could not load edit history.',
    });
  }
});

// ---------- Delete a post ----------

router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `UPDATE tweets
       SET deleted_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [req.params.id, req.userId]
    );

    if (!rows.length) {
      return res.status(404).json({
        error: 'Not found or not yours',
      });
    }

    return res.status(204).end();
  } catch (error) {
    console.error('Delete tweet error:', error);

    return res.status(500).json({
      error: 'Could not delete post.',
    });
  }
});

export default router;
