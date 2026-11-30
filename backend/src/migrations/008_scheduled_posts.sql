-- ============================================================================
-- 008: Scheduled posts (a database-backed job queue)
-- Idempotent and non-destructive. Requires migration 007 (users, tweets).
--
-- A scheduled post is NOT a row in `tweets` (it must not show up in feeds,
-- counters, search or trending before it is published). It waits here and the
-- server's worker turns it into a real tweet when scheduled_for has passed.
--
-- DBMS ideas shown:
--   * partial index on the pending rows only (small + fast "what is due?" query)
--   * SELECT ... FOR UPDATE SKIP LOCKED: several workers/servers can poll the same
--     queue without ever publishing the same post twice
--   * state machine in a CHECK constraint (pending -> publishing -> published/failed, or cancelled)
--   * published_tweet_id has NO foreign key: tweets is partitioned (PK id, created_at),
--     same reason as polls / likes (see docs/NORMALIZATION.md section 8)
-- ============================================================================
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='users') THEN
    RAISE EXCEPTION 'Table users is missing - run migrations 001-007 first.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS scheduled_tweets (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content            TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 280),
  intent             VARCHAR(20) NOT NULL DEFAULT 'discussion',
  image_urls         TEXT[] NOT NULL DEFAULT '{}',
  poll               JSONB,                         -- {options:[..], durationHours:n}; ends_at is computed at publish time
  scheduled_for      TIMESTAMPTZ NOT NULL,
  status             VARCHAR(12) NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending','publishing','published','failed','cancelled')),
  published_tweet_id UUID,
  published_at       TIMESTAMPTZ,
  error              TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The worker's query only ever looks at pending rows, so index only those.
CREATE INDEX IF NOT EXISTS idx_scheduled_due
  ON scheduled_tweets (scheduled_for) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_scheduled_user
  ON scheduled_tweets (user_id, scheduled_for DESC);
