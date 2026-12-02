-- ============================================================================
-- 010: Guest account, emoji reactions, co-authored posts
-- Idempotent and non-destructive. Requires migrations 007 (users.role, notifications check) and 008/009 not needed.
--
--  * guest      one shared read-only user (role = 'guest'). The API refuses every write for it
--               (see middleware/auth.js); the role CHECK is widened here.
--  * reactions  one emoji reaction per (user, post), on top of likes. No FK to tweets (partitioned table,
--               same reason as likes) - the pair (tweet_id, tweet_created_at) addresses a post.
--  * co-authors a post written with a co-author does NOT exist in `tweets` until the co-author accepts:
--               it waits in coauthor_invites (like scheduled_tweets), so it cannot leak into any feed,
--               profile, search or counter before then. On accept it is published by the normal code path
--               and linked in tweet_coauthors.
-- ============================================================================
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='role') THEN
    RAISE EXCEPTION 'Run migration 007 first (users.role is missing).';
  END IF;
END $$;

-- ---------------------------------------------------------------- guest
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('user', 'moderator', 'admin', 'guest'));

-- password_hash '!' is not a valid bcrypt hash, so nobody can ever log in to this account with a password.
INSERT INTO users (username, display_name, email, password_hash, bio, role)
VALUES ('guest', 'Guest', 'guest@chirp.invalid', '!', 'Read-only visitor account.', 'guest')
ON CONFLICT (username) DO NOTHING;

-- ---------------------------------------------------------------- reactions
CREATE TABLE IF NOT EXISTS reactions (
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tweet_id         UUID NOT NULL,
  tweet_created_at TIMESTAMPTZ NOT NULL,
  emoji            VARCHAR(8) NOT NULL CHECK (emoji IN ('😂', '😮', '😢', '😡', '👏', '🔥')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, tweet_id, tweet_created_at)
);
-- "how many of each emoji on this post" is a GROUP BY over exactly this key
CREATE INDEX IF NOT EXISTS idx_reactions_tweet ON reactions (tweet_id, tweet_created_at, emoji);

-- ---------------------------------------------------------------- co-authored posts
CREATE TABLE IF NOT EXISTS coauthor_invites (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invitee_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content            TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 280),
  intent             VARCHAR(20) NOT NULL DEFAULT 'discussion',
  image_urls         TEXT[] NOT NULL DEFAULT '{}',
  poll               JSONB,
  status             VARCHAR(10) NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'failed')),
  expires_at         TIMESTAMPTZ NOT NULL DEFAULT now() + interval '7 days',
  published_tweet_id UUID,
  responded_at       TIMESTAMPTZ,
  error              TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_coauthor_not_self CHECK (author_id <> invitee_id)
);
CREATE INDEX IF NOT EXISTS idx_coauthor_invitee ON coauthor_invites (invitee_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_coauthor_author  ON coauthor_invites (author_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS tweet_coauthors (
  tweet_id         UUID NOT NULL,
  tweet_created_at TIMESTAMPTZ NOT NULL,
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invite_id        UUID REFERENCES coauthor_invites(id) ON DELETE SET NULL,
  accepted_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tweet_id, tweet_created_at, user_id)
);
CREATE INDEX IF NOT EXISTS idx_tweet_coauthors_user ON tweet_coauthors (user_id, tweet_created_at DESC);

-- ---------------------------------------------------------------- notification types
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('post','like','follow','retweet','reply','mention','reaction','coauthor_invite','coauthor_accept'));

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS chk_notifications_tweet_target;
ALTER TABLE notifications ADD CONSTRAINT chk_notifications_tweet_target CHECK (
  (type IN ('follow', 'coauthor_invite') AND tweet_id IS NULL) OR
  (type IN ('like', 'retweet', 'reply', 'mention', 'post', 'reaction', 'coauthor_accept') AND tweet_id IS NOT NULL)
) NOT VALID;
DO $$ BEGIN
  BEGIN
    ALTER TABLE notifications VALIDATE CONSTRAINT chk_notifications_tweet_target;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Old notification rows break chk_notifications_tweet_target (%). It is enforced for new rows; see README troubleshooting to clean the old ones.', SQLERRM;
  END;
END $$;
