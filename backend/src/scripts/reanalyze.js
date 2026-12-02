// Re-runs the sentiment engine over existing posts and stores the result in the tweets table.
//   npm run reanalyze            -> only posts still on the old engine (analysis_version < 2)
//   npm run reanalyze -- --all   -> every post
// Safe to repeat. Works in batches (one UPDATE per 500 posts), touches only the analysis columns,
// and matches rows on (id, created_at) so Postgres prunes to the right partition.
import { query, pool } from '../db/pool.js';
import { analyzeLanguage } from '../utils/language.js';
import { hasSentimentV2Columns } from '../utils/sentimentStore.js';

const BATCH = 500;
const all = process.argv.includes('--all');

async function main() {
  if (!(await hasSentimentV2Columns())) {
    console.error('Migration 009 is not applied yet. Run: npm run migrate:sync');
    process.exitCode = 1;
    return;
  }
  let done = 0;
  // keyset pagination on (created_at, id): no OFFSET, no re-reading finished rows
  let cursorTs = '-infinity';
  let cursorId = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const { rows } = await query(
      `SELECT id, created_at::text AS created_at, content FROM tweets
       WHERE (created_at, id) > ($1::timestamptz, $2::uuid) ${all ? '' : 'AND analysis_version < 2'}
       ORDER BY created_at, id LIMIT $3`,
      [cursorTs, cursorId, BATCH]
    );
    if (!rows.length) break;
    const payload = rows.map((r) => {
      const a = analyzeLanguage(r.content || '');
      return {
        id: r.id, created_at: r.created_at, sentiment: a.sentiment, opinion_strength: a.opinionStrength,
        neutrality_score: a.neutralityScore, sentiment_score: a.sentimentScore, sentiment_confidence: a.confidence,
        emotion: a.emotion, text_language: a.language,
      };
    });
    await query(
      `UPDATE tweets t SET sentiment = x.sentiment, opinion_strength = x.opinion_strength,
              neutrality_score = x.neutrality_score, sentiment_score = x.sentiment_score,
              sentiment_confidence = x.sentiment_confidence, emotion = x.emotion,
              text_language = x.text_language, analysis_version = 2
       FROM jsonb_to_recordset($1::jsonb) AS x(
         id uuid, created_at timestamptz, sentiment text, opinion_strength int, neutrality_score int,
         sentiment_score int, sentiment_confidence int, emotion text, text_language text)
       WHERE t.id = x.id AND t.created_at = x.created_at`,
      [JSON.stringify(payload)]
    );
    done += rows.length;
    const last = rows[rows.length - 1];
    cursorTs = last.created_at;
    cursorId = last.id;
    console.log(`  ${done} posts analysed...`);
  }
  console.log(`Done. ${done} post(s) updated.`);
}

main()
  .catch((e) => { console.error('reanalyze failed:', e.message); process.exitCode = 1; })
  .finally(() => pool.end());
