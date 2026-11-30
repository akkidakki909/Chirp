-- ============================================================================
-- 007_schema_sync_and_integrity.sql
--
-- ONE idempotent, non-destructive migration that:
--   A. Brings the database in line with what the backend code already uses
--      (users.role, reports, tweets.sentiment / opinion_strength, edit-history fix)
--   B. Applies the BCNF/3NF fixes documented in docs/NORMALIZATION.md
--      (drop feed_entries.author_id, drop derivable tweets.is_reply, notifications CHECK)
--   C. Fixes trigger bugs (counter partition-pruning, posts_count on soft delete,
--      reply-parent integrity, fan-out only for top-level posts, follow back-fill)
--   D. Creates future monthly partitions (the original script only created ~2 months ahead)
--   E. Adds polls (polls / poll_options / poll_votes) with trigger-maintained counters
--
-- Safe to run more than once. It never deletes user data (feed_entries rows for
-- replies are cache rows and are rebuilt; everything else is ADD / REPLACE only).
-- Run it with:   cd backend && npm run migrate:sync
--   or paste the whole file into pgAdmin -> Query Tool on the `chirp` database.
-- Back up first if you care about the data (pgAdmin -> right-click DB -> Backup).
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. Prerequisites: 001 and 003-006 must already have been applied (you ran them before).
-- ---------------------------------------------------------------------------
DO $$
DECLARE missing TEXT;
BEGIN
  SELECT string_agg(t, ', ') INTO missing
  FROM unnest(ARRAY['users','tweets','follows','likes','retweets','hashtags','tweet_hashtags','notifications',
                    'feed_entries','direct_messages','bookmarks','tweet_edit_history']) AS t
  WHERE to_regclass(t) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Missing table(s): %. Run migrations 001, 003, 004, 005 and 006 first, then this file.', missing;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- A1. users.role  (used by auth.js, admin.js)
-- ---------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'user';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_role_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_role_check
      CHECK (role IN ('user', 'moderator', 'admin')) NOT VALID;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- A2. tweets.sentiment / opinion_strength  (used by tweets.js PATCH + create)
-- ---------------------------------------------------------------------------
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS sentiment VARCHAR(20) NOT NULL DEFAULT 'Neutral';
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS opinion_strength INTEGER NOT NULL DEFAULT 15;
-- A hand-made sentiment column may use a different default/case (e.g. 'neutral') or an
-- older CHECK. Normalise it so the app's values (Positive/Negative/Neutral/Mixed) always fit.
ALTER TABLE tweets DROP CONSTRAINT IF EXISTS tweets_sentiment_check;
ALTER TABLE tweets ALTER COLUMN sentiment SET DEFAULT 'Neutral';
UPDATE tweets SET sentiment = CASE lower(sentiment)
    WHEN 'positive' THEN 'Positive' WHEN 'negative' THEN 'Negative' WHEN 'mixed' THEN 'Mixed'
    ELSE 'Neutral' END
 WHERE sentiment IS DISTINCT FROM CASE lower(sentiment)
    WHEN 'positive' THEN 'Positive' WHEN 'negative' THEN 'Negative' WHEN 'mixed' THEN 'Mixed'
    ELSE 'Neutral' END;
ALTER TABLE tweets ADD CONSTRAINT tweets_sentiment_check
  CHECK (sentiment IN ('Positive', 'Negative', 'Neutral', 'Mixed'));
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tweets_opinion_strength_check') THEN
    ALTER TABLE tweets ADD CONSTRAINT tweets_opinion_strength_check
      CHECK (opinion_strength BETWEEN 0 AND 100) NOT VALID;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- A3. tweet_edit_history: the old code wrote a column that never existed.
--     The code now only writes previous_content/new_content. If a hand-patched
--     database has an old_content column, make sure it can't block inserts.
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'tweet_edit_history' AND column_name = 'old_content') THEN
    ALTER TABLE tweet_edit_history ALTER COLUMN old_content DROP NOT NULL;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- A4. reports  (moderation: routes/reports.js + routes/admin.js)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reports (
  id                       BIGSERIAL PRIMARY KEY,
  reporter_id              UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type              VARCHAR(10) NOT NULL,
  target_tweet_id          UUID,
  target_tweet_created_at  TIMESTAMPTZ,
  target_user_id           UUID REFERENCES users(id) ON DELETE CASCADE,
  reason                   VARCHAR(100) NOT NULL,
  details                  TEXT NOT NULL DEFAULT '',
  status                   VARCHAR(20) NOT NULL DEFAULT 'pending',
  reviewed_by              UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at              TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- If a hand-made `reports` table already exists, make sure every column the code uses is there.
ALTER TABLE reports ADD COLUMN IF NOT EXISTS target_tweet_created_at TIMESTAMPTZ;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS details TEXT NOT NULL DEFAULT '';
ALTER TABLE reports ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'pending';
ALTER TABLE reports ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reports_status_check') THEN
    ALTER TABLE reports ADD CONSTRAINT reports_status_check
      CHECK (status IN ('pending', 'reviewed', 'resolved', 'dismissed')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reports_target_check') THEN
    ALTER TABLE reports ADD CONSTRAINT reports_target_check CHECK (
      (target_type = 'tweet' AND target_tweet_id IS NOT NULL) OR
      (target_type = 'user'  AND target_user_id  IS NOT NULL)) NOT VALID;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_reports_status_time ON reports (status, created_at DESC);

-- ---------------------------------------------------------------------------
-- B1. notifications: domain CHECK from NORMALIZATION.md section 9
--     (a follow has no tweet; every other type must point at a tweet).
--     Added NOT VALID so old rows can't block the migration, then validated if possible.
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_notifications_tweet_target') THEN
    ALTER TABLE notifications ADD CONSTRAINT chk_notifications_tweet_target CHECK (
      (type = 'follow' AND tweet_id IS NULL) OR
      (type IN ('like', 'retweet', 'reply', 'mention', 'post') AND tweet_id IS NOT NULL)
    ) NOT VALID;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- B2. Fan-out: stop storing the redundant author_id, only fan out top-level posts
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fanout_tweet() RETURNS TRIGGER AS $$
BEGIN
  -- replies are not shown in home feeds, so they are not fanned out
  IF NEW.parent_tweet_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO feed_entries (owner_id, tweet_id, tweet_created_at)
  SELECT follower_id, NEW.id, NEW.created_at
  FROM follows WHERE followee_id = NEW.user_id
  ON CONFLICT DO NOTHING;

  -- authors also see their own posts in their home feed
  INSERT INTO feed_entries (owner_id, tweet_id, tweet_created_at)
  VALUES (NEW.user_id, NEW.id, NEW.created_at)
  ON CONFLICT DO NOTHING;

  RETURN NEW;
END; $$ LANGUAGE plpgsql;

-- drop cached reply rows from earlier versions (they were never shown anyway)
DELETE FROM feed_entries fe
USING tweets t
WHERE t.id = fe.tweet_id AND t.created_at = fe.tweet_created_at AND t.parent_tweet_id IS NOT NULL;

ALTER TABLE feed_entries DROP COLUMN IF EXISTS author_id;

-- ---------------------------------------------------------------------------
-- B3. tweets.is_reply is derivable from parent_tweet_id (transitive FD) -> drop it.
--     All queries now use `parent_tweet_id IS NULL`.
-- ---------------------------------------------------------------------------
ALTER TABLE tweets DROP COLUMN IF EXISTS is_reply;

-- ---------------------------------------------------------------------------
-- C1. Counter triggers: include the partition key so Postgres prunes to ONE partition
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_like_count() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE tweets SET like_count = like_count + 1
     WHERE id = NEW.tweet_id AND created_at = NEW.tweet_created_at;
    RETURN NEW;
  ELSE
    UPDATE tweets SET like_count = GREATEST(like_count - 1, 0)
     WHERE id = OLD.tweet_id AND created_at = OLD.tweet_created_at;
    RETURN OLD;
  END IF;
END; $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION trg_retweet_count() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE tweets SET retweet_count = retweet_count + 1
     WHERE id = NEW.tweet_id AND created_at = NEW.tweet_created_at;
    RETURN NEW;
  ELSE
    UPDATE tweets SET retweet_count = GREATEST(retweet_count - 1, 0)
     WHERE id = OLD.tweet_id AND created_at = OLD.tweet_created_at;
    RETURN OLD;
  END IF;
END; $$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- C2. Soft delete / restore keeps posts_count and the parent's reply_count correct
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_tweet_soft_delete() RETURNS TRIGGER AS $$
BEGIN
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    UPDATE users SET posts_count = GREATEST(posts_count - 1, 0) WHERE id = NEW.user_id;
    IF NEW.parent_tweet_id IS NOT NULL THEN
      UPDATE tweets SET reply_count = GREATEST(reply_count - 1, 0) WHERE id = NEW.parent_tweet_id;
    END IF;
  ELSIF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
    UPDATE users SET posts_count = posts_count + 1 WHERE id = NEW.user_id;
    IF NEW.parent_tweet_id IS NOT NULL THEN
      UPDATE tweets SET reply_count = reply_count + 1 WHERE id = NEW.parent_tweet_id;
    END IF;
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tweets_soft_delete ON tweets;
CREATE TRIGGER trg_tweets_soft_delete
AFTER UPDATE OF deleted_at ON tweets
FOR EACH ROW WHEN (OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
EXECUTE FUNCTION trg_tweet_soft_delete();

-- ---------------------------------------------------------------------------
-- C3. A reply must point at an existing tweet. There is no FK (cross-partition),
--     so enforce it with a trigger instead of only in the app layer.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_tweet_parent_exists() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.parent_tweet_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM tweets WHERE id = NEW.parent_tweet_id AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'Parent tweet % does not exist', NEW.parent_tweet_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tweets_parent_exists ON tweets;
CREATE TRIGGER trg_tweets_parent_exists
BEFORE INSERT ON tweets
FOR EACH ROW EXECUTE FUNCTION trg_tweet_parent_exists();

-- ---------------------------------------------------------------------------
-- C4. Keep fan-out consistent with the follow graph.
--     Follow   -> back-fill the followee's 100 most recent top-level posts
--     Unfollow -> remove the followee's posts from the follower's feed
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_follow_feed_backfill() RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO feed_entries (owner_id, tweet_id, tweet_created_at)
  SELECT NEW.follower_id, t.id, t.created_at
  FROM tweets t
  WHERE t.user_id = NEW.followee_id AND t.parent_tweet_id IS NULL AND t.deleted_at IS NULL
  ORDER BY t.created_at DESC
  LIMIT 100
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION trg_follow_feed_cleanup() RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM feed_entries fe
  USING tweets t
  WHERE fe.owner_id = OLD.follower_id
    AND t.id = fe.tweet_id AND t.created_at = fe.tweet_created_at
    AND t.user_id = OLD.followee_id;
  RETURN OLD;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_follows_feed_backfill ON follows;
CREATE TRIGGER trg_follows_feed_backfill AFTER INSERT ON follows
FOR EACH ROW EXECUTE FUNCTION trg_follow_feed_backfill();

DROP TRIGGER IF EXISTS trg_follows_feed_cleanup ON follows;
CREATE TRIGGER trg_follows_feed_cleanup AFTER DELETE ON follows
FOR EACH ROW EXECUTE FUNCTION trg_follow_feed_cleanup();

-- one-time back-fill so the fan-out feed matches the pull feed for existing data
INSERT INTO feed_entries (owner_id, tweet_id, tweet_created_at)
SELECT f.follower_id, t.id, t.created_at
FROM follows f
JOIN tweets t ON t.user_id = f.followee_id AND t.parent_tweet_id IS NULL AND t.deleted_at IS NULL
ON CONFLICT DO NOTHING;

INSERT INTO feed_entries (owner_id, tweet_id, tweet_created_at)
SELECT t.user_id, t.id, t.created_at
FROM tweets t
WHERE t.parent_tweet_id IS NULL AND t.deleted_at IS NULL
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- C5. Re-sync denormalized counters that earlier bugs may have drifted
-- ---------------------------------------------------------------------------
UPDATE users u SET posts_count = c.n
FROM (SELECT u2.id, (SELECT count(*) FROM tweets t WHERE t.user_id = u2.id AND t.deleted_at IS NULL) AS n
      FROM users u2) c
WHERE u.id = c.id AND u.posts_count <> c.n;

UPDATE tweets p SET reply_count = c.n
FROM (SELECT parent_tweet_id, count(*)::int AS n FROM tweets
      WHERE parent_tweet_id IS NOT NULL AND deleted_at IS NULL GROUP BY parent_tweet_id) c
WHERE p.id = c.parent_tweet_id AND p.reply_count <> c.n;

-- ---------------------------------------------------------------------------
-- D. Partitions: create months from 2 back to 12 ahead, and a helper the server
--    calls on every start (so the "no partition of relation tweets found" error
--    can never appear when a new month begins).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ensure_tweets_partitions(months_ahead INTEGER DEFAULT 12)
RETURNS INTEGER AS $$
DECLARE
  d DATE;
  made INTEGER := 0;
  part_name TEXT;
BEGIN
  FOR d IN SELECT generate_series(date_trunc('month', now()) - INTERVAL '2 month',
                                  date_trunc('month', now()) + make_interval(months => months_ahead),
                                  INTERVAL '1 month')::date
  LOOP
    part_name := 'tweets_' || to_char(d, 'YYYY_MM');
    IF to_regclass(part_name) IS NULL THEN
      PERFORM create_tweets_partition(d);
      made := made + 1;
    END IF;
  END LOOP;
  RETURN made;
END; $$ LANGUAGE plpgsql;

SELECT ensure_tweets_partitions(12);

-- ---------------------------------------------------------------------------
-- E. POLLS
--    polls(1) --< poll_options(2..4) --< poll_votes. One vote per user per poll is
--    enforced by the primary key. poll_votes keeps poll_id next to option_id on
--    purpose (a deliberate, documented denormalization, like tweet_created_at):
--    the composite FK (poll_id, option_id) guarantees they never disagree, and it
--    lets the PK (poll_id, user_id) enforce "one vote per poll" in the database.
--    No FK to tweets for the same partitioning reason as likes/bookmarks.
-- ---------------------------------------------------------------------------
-- E0. A hand-made, older poll schema may already exist (e.g. polls.question NOT NULL, poll_options
--     without "label"). It is not compatible with the app, so it is PRESERVED under a *_legacy name
--     and the tables below are created fresh. Runs only once (after that the new shape is detected).
DO $$
DECLARE legacy boolean;
BEGIN
  SELECT (
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='polls' AND column_name='question')
    OR (EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='poll_options')
        AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='poll_options' AND column_name='label'))
    OR (EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='poll_votes')
        AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='poll_votes' AND column_name='option_id'))
  ) INTO legacy;
  IF legacy THEN
    RAISE NOTICE 'Old poll tables found: renaming to polls_legacy / poll_options_legacy / poll_votes_legacy (data kept)';
    DROP TRIGGER IF EXISTS trg_poll_votes_guard ON poll_votes;
    DROP TRIGGER IF EXISTS trg_poll_votes_count ON poll_votes;
    DROP INDEX IF EXISTS idx_poll_votes_option;
    ALTER TABLE IF EXISTS poll_votes   RENAME TO poll_votes_legacy;
    ALTER TABLE IF EXISTS poll_options RENAME TO poll_options_legacy;
    ALTER TABLE IF EXISTS polls        RENAME TO polls_legacy;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS polls (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tweet_id          UUID NOT NULL UNIQUE,
  tweet_created_at  TIMESTAMPTZ NOT NULL,
  ends_at           TIMESTAMPTZ NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > created_at)
);

CREATE TABLE IF NOT EXISTS poll_options (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id     UUID NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  position    SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 4),
  label       VARCHAR(80) NOT NULL CHECK (char_length(trim(label)) > 0),
  vote_count  INTEGER NOT NULL DEFAULT 0,       -- trigger-maintained counter
  UNIQUE (poll_id, position),
  UNIQUE (poll_id, id)                           -- target of the composite FK below
);

CREATE TABLE IF NOT EXISTS poll_votes (
  poll_id     UUID NOT NULL,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  option_id   UUID NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (poll_id, user_id),                -- one vote per user per poll
  FOREIGN KEY (poll_id, option_id) REFERENCES poll_options (poll_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_poll_votes_option ON poll_votes (option_id);

CREATE OR REPLACE FUNCTION trg_poll_vote_guard() RETURNS TRIGGER AS $$
DECLARE ends TIMESTAMPTZ;
BEGIN
  SELECT ends_at INTO ends FROM polls WHERE id = NEW.poll_id;
  IF ends IS NULL THEN
    RAISE EXCEPTION 'Poll % does not exist', NEW.poll_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF ends <= now() THEN
    RAISE EXCEPTION 'This poll has ended' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_poll_votes_guard ON poll_votes;
CREATE TRIGGER trg_poll_votes_guard BEFORE INSERT ON poll_votes
FOR EACH ROW EXECUTE FUNCTION trg_poll_vote_guard();

CREATE OR REPLACE FUNCTION trg_poll_vote_count() RETURNS TRIGGER AS $$
BEGIN
  UPDATE poll_options SET vote_count = vote_count + 1 WHERE id = NEW.option_id;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_poll_votes_count ON poll_votes;
CREATE TRIGGER trg_poll_votes_count AFTER INSERT ON poll_votes
FOR EACH ROW EXECUTE FUNCTION trg_poll_vote_count();

-- ---------------------------------------------------------------------------
-- G. REPAIR truncated partition keys.
--    The old backend read tweets.created_at into a JavaScript Date (milliseconds) and wrote it back
--    into likes / retweets / bookmarks / tweet_hashtags / tweet_edit_history / reports
--    (`tweet_created_at`). Postgres stores microseconds, so those copies did NOT equal the real
--    tweets.created_at and every join on (tweet_id, tweet_created_at) silently lost rows
--    (trending, bookmark list, edit counters...). Re-copy the exact value from the tweet.
--    Only rows that differ are touched. The new backend no longer round-trips the timestamp.
-- ---------------------------------------------------------------------------
UPDATE likes x SET tweet_created_at = t.created_at
FROM tweets t WHERE t.id = x.tweet_id AND x.tweet_created_at IS DISTINCT FROM t.created_at;

UPDATE retweets x SET tweet_created_at = t.created_at
FROM tweets t WHERE t.id = x.tweet_id AND x.tweet_created_at IS DISTINCT FROM t.created_at;

UPDATE bookmarks x SET tweet_created_at = t.created_at
FROM tweets t WHERE t.id = x.tweet_id AND x.tweet_created_at IS DISTINCT FROM t.created_at;

UPDATE tweet_hashtags x SET tweet_created_at = t.created_at
FROM tweets t WHERE t.id = x.tweet_id AND x.tweet_created_at IS DISTINCT FROM t.created_at;

UPDATE tweet_edit_history x SET tweet_created_at = t.created_at
FROM tweets t WHERE t.id = x.tweet_id AND x.tweet_created_at IS DISTINCT FROM t.created_at;

UPDATE reports x SET target_tweet_created_at = t.created_at
FROM tweets t WHERE t.id = x.target_tweet_id AND x.target_tweet_created_at IS DISTINCT FROM t.created_at;

-- like_count / retweet_count may also have drifted (triggers used to match on id only, so they
-- were fine, but re-derive them from the source rows to be sure)
UPDATE tweets t SET like_count = c.n
FROM (SELECT tweet_id, count(*)::int AS n FROM likes GROUP BY tweet_id) c
WHERE t.id = c.tweet_id AND t.like_count <> c.n;

UPDATE tweets t SET retweet_count = c.n
FROM (SELECT tweet_id, count(*)::int AS n FROM retweets GROUP BY tweet_id) c
WHERE t.id = c.tweet_id AND t.retweet_count <> c.n;

-- ---------------------------------------------------------------------------
-- F. Helpful indexes
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_tweets_toplevel_created ON tweets (created_at DESC) WHERE parent_tweet_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_likes_tweet ON likes (tweet_id);
CREATE INDEX IF NOT EXISTS idx_retweets_tweet ON retweets (tweet_id);
CREATE INDEX IF NOT EXISTS idx_tweet_hashtags_hashtag ON tweet_hashtags (hashtag_id, tweet_created_at DESC);

COMMIT;

-- ---------------------------------------------------------------------------
-- Optional validation of the NOT VALID constraints against EXISTING rows.
-- Runs outside the main transaction; any problem is reported as a NOTICE, not an error.
-- ---------------------------------------------------------------------------
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT conrelid::regclass AS tbl, conname
    FROM pg_constraint
    WHERE conname IN ('chk_notifications_tweet_target', 'users_role_check', 'tweets_sentiment_check',
                      'tweets_opinion_strength_check', 'reports_status_check', 'reports_target_check')
      AND NOT convalidated
  LOOP
    BEGIN
      EXECUTE format('ALTER TABLE %s VALIDATE CONSTRAINT %I', c.tbl, c.conname);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Constraint % on % is enforced for NEW rows but old rows violate it (%). Fix the old rows, then run: ALTER TABLE % VALIDATE CONSTRAINT %;',
        c.conname, c.tbl, SQLERRM, c.tbl, c.conname;
    END;
  END LOOP;
END $$;
