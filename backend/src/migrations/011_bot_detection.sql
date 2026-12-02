-- ============================================================================
-- 011: Bot prevention - flag an account that posts MORE THAN 10 times within 5 minutes
-- Idempotent and non-destructive. Requires migration 007 (users.role).
--
--  * bot_flags    one row per suspicious burst. A flag only MARKS the account for review (it does not block
--                 posting). Staff review it in Admin > Bot flags and mark it 'confirmed' or 'dismissed'.
--  * the rule     lives in the database as a trigger on `tweets`, so EVERY way of creating a post (API, scheduler,
--                 co-author accept, seed script) is checked, and nobody can forget to call it.
--  * threshold    bot_rule_limit() / bot_rule_window() below. Change the numbers there (and re-run this file).
--  * no FK to tweets (partitioned table); user_id -> users is a real foreign key.
-- ============================================================================
DO $$ BEGIN
  IF to_regclass('public.users') IS NULL THEN RAISE EXCEPTION 'Run the earlier migrations first (users table is missing).'; END IF;
END $$;

CREATE OR REPLACE FUNCTION bot_rule_limit()  RETURNS int      LANGUAGE sql IMMUTABLE AS $$ SELECT 10 $$;
CREATE OR REPLACE FUNCTION bot_rule_window() RETURNS interval LANGUAGE sql IMMUTABLE AS $$ SELECT interval '5 minutes' $$;

CREATE TABLE IF NOT EXISTS bot_flags (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'confirmed', 'dismissed')),
  post_count    int  NOT NULL CHECK (post_count > 0),      -- most posts seen inside one 5-minute window
  window_start  timestamptz NOT NULL,                      -- start of the first burst that tripped the rule
  window_end    timestamptz NOT NULL,                      -- time of the latest post that kept it tripped
  reason        text NOT NULL DEFAULT 'burst_posting',
  created_at    timestamptz NOT NULL DEFAULT now(),
  reviewed_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at   timestamptz,
  CHECK (window_end >= window_start)
);
-- At most ONE open flag per user: later bursts update it instead of piling up rows.
CREATE UNIQUE INDEX IF NOT EXISTS uq_bot_flags_one_open ON bot_flags (user_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_bot_flags_status_created ON bot_flags (status, created_at DESC);

-- Runs after every INSERT into tweets. Uses the existing index idx_tweets_user_created (user_id, created_at DESC),
-- so it is one short index range scan per post.
CREATE OR REPLACE FUNCTION trg_bot_burst_check() RETURNS TRIGGER AS $$
DECLARE
  recent int;
BEGIN
  SELECT count(*) INTO recent
  FROM tweets
  WHERE user_id = NEW.user_id
    AND created_at >  NEW.created_at - bot_rule_window()
    AND created_at <= NEW.created_at;          -- soft-deleted posts still count (deleting must not hide a burst)

  IF recent > bot_rule_limit() THEN
    INSERT INTO bot_flags (user_id, post_count, window_start, window_end)
    VALUES (NEW.user_id, recent, NEW.created_at - bot_rule_window(), NEW.created_at)
    ON CONFLICT (user_id) WHERE status = 'open'
    DO UPDATE SET post_count = GREATEST(bot_flags.post_count, EXCLUDED.post_count),
                  window_end = EXCLUDED.window_end;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Flagging is a safety net: it must never stop a real post from being saved.
  RAISE WARNING 'bot check skipped: %', SQLERRM;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tweets_bot_check ON tweets;
CREATE TRIGGER trg_tweets_bot_check AFTER INSERT ON tweets
FOR EACH ROW EXECUTE FUNCTION trg_bot_burst_check();
