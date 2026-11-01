-- Additive migration for post intent, estimated neutrality, and edit history.
-- Safe to run against an existing database; does not delete existing data.
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS intent VARCHAR(20) NOT NULL DEFAULT 'discussion';
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS neutrality_score INTEGER NOT NULL DEFAULT 50;
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS edit_count INTEGER NOT NULL DEFAULT 0;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tweets_intent_check') THEN
    ALTER TABLE tweets ADD CONSTRAINT tweets_intent_check CHECK (intent IN ('inform','opinion','question','discussion','experience','humor'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tweets_neutrality_score_check') THEN
    ALTER TABLE tweets ADD CONSTRAINT tweets_neutrality_score_check CHECK (neutrality_score BETWEEN 0 AND 100);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS tweet_edit_history (
  id BIGSERIAL PRIMARY KEY,
  tweet_id UUID NOT NULL,
  tweet_created_at TIMESTAMPTZ NOT NULL,
  editor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  previous_content VARCHAR(280) NOT NULL,
  new_content VARCHAR(280) NOT NULL,
  edited_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tweet_edit_history_tweet ON tweet_edit_history(tweet_id, tweet_created_at, edited_at);
