// Writes the analysis columns, but keeps working if migration 009 has not been applied yet:
// the extra columns are used only when they exist (checked once a minute), so nothing breaks before/while migrating.
import { query } from '../db/pool.js';

let cache = { ok: false, at: 0 };

export async function hasSentimentV2Columns() {
  if (Date.now() - cache.at < 60_000) return cache.ok;
  try {
    const { rows } = await query(
      `SELECT count(*)::int AS n FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'tweets'
         AND column_name IN ('sentiment_score','sentiment_confidence','emotion','text_language','analysis_version')`
    );
    cache = { ok: rows[0].n === 5, at: Date.now() };
  } catch {
    cache = { ok: false, at: Date.now() };
  }
  return cache.ok;
}

// Column list + values for an INSERT/UPDATE: always the original three, plus the v2 columns when available.
export async function analysisColumns(analysis) {
  const cols = [
    ['neutrality_score', analysis.neutralityScore],
    ['sentiment', analysis.sentiment],
    ['opinion_strength', analysis.opinionStrength],
  ];
  if (await hasSentimentV2Columns()) {
    cols.push(
      ['sentiment_score', analysis.sentimentScore],
      ['sentiment_confidence', analysis.confidence],
      ['emotion', analysis.emotion],
      ['text_language', analysis.language],
      ['analysis_version', 2],
    );
  }
  return cols;
}
