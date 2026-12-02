-- ============================================================================
-- 009: Sentiment v2 columns (additive, idempotent, no data is changed or dropped)
-- Requires migration 007 (tweets.sentiment, tweets.opinion_strength).
--
-- The existing columns (sentiment, opinion_strength, neutrality_score) keep their meaning.
-- New columns store what the v2 engine adds so SQL can aggregate it (trend, per-hashtag mood...):
--   sentiment_score       -100..+100   signed strength (the "compound" score)
--   sentiment_confidence  0..95
--   emotion               joy | love | anger | sadness | fear (NULL when neutral)
--   text_language         en | hinglish | mixed
--   analysis_version      1 = old word-list engine, 2 = v2 engine. `npm run reanalyze` upgrades old rows.
-- Cue lists are NOT stored: they are recomputed from the text when a post is shown, so they can never go stale.
-- ============================================================================
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='tweets' AND column_name='opinion_strength') THEN
    RAISE EXCEPTION 'Run migration 007 first (tweets.opinion_strength is missing).';
  END IF;
END $$;

ALTER TABLE tweets ADD COLUMN IF NOT EXISTS sentiment_score      SMALLINT;
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS sentiment_confidence SMALLINT;
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS emotion              VARCHAR(12);
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS text_language        VARCHAR(10);
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS analysis_version     SMALLINT NOT NULL DEFAULT 1;

-- NOT VALID: new/changed rows are checked, existing rows are not rescanned (cheap on a big partitioned table).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tweets_sentiment_score') THEN
    ALTER TABLE tweets ADD CONSTRAINT chk_tweets_sentiment_score
      CHECK (sentiment_score IS NULL OR sentiment_score BETWEEN -100 AND 100) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tweets_emotion') THEN
    ALTER TABLE tweets ADD CONSTRAINT chk_tweets_emotion
      CHECK (emotion IS NULL OR emotion IN ('joy','love','anger','sadness','fear')) NOT VALID;
  END IF;
END $$;

-- Mood analytics read recent, live tweets only: a small partial index keeps those scans cheap.
CREATE INDEX IF NOT EXISTS idx_tweets_mood_recent
  ON tweets (created_at DESC) INCLUDE (sentiment, sentiment_score)
  WHERE deleted_at IS NULL AND sentiment_score IS NOT NULL;
