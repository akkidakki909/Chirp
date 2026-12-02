// Prints the facts needed to compare your REAL database with the migrations.
//   npm run schema-report
// Output is also written to schema_report.json next to where you run it. Contains NO passwords or row data.
import 'dotenv/config';
import fs from 'fs';
import { pool } from '../db/pool.js';

const q = async (sql) => (await pool.query(sql)).rows;

const report = {
  generatedAt: new Date().toISOString(),
  postgresVersion: (await q('SHOW server_version'))[0].server_version,
  tables: await q(`
    SELECT c.relname AS table, c.relkind AS kind, c.reltuples::bigint AS est_rows
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','m') AND NOT c.relispartition
    ORDER BY 1`),
  columns: await q(`
    SELECT table_name AS table, column_name AS column, data_type AS type, is_nullable AS nullable,
           column_default AS "default"
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN ('users','tweets','tweet_edit_history','reports','notifications','feed_entries',
                         'follows','likes','retweets','bookmarks','hashtags','tweet_hashtags','direct_messages',
                         'polls','poll_options','poll_votes')
    ORDER BY table_name, ordinal_position`),
  constraints: await q(`
    SELECT conrelid::regclass::text AS table, conname AS name, contype AS type, convalidated AS validated
    FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype IN ('c','f','u')
    ORDER BY 1, 2`),
  triggers: await q(`
    SELECT event_object_table AS table, trigger_name, event_manipulation AS event, action_timing AS timing
    FROM information_schema.triggers WHERE trigger_schema = 'public' ORDER BY 1, 2, 3`),
  partitions: await q(`
    SELECT c.relname AS partition, pg_get_expr(c.relpartbound, c.oid) AS bounds
    FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'tweets'::regclass ORDER BY 1`),
  functions: await q(`SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1`),
  extensions: await q('SELECT extname FROM pg_extension ORDER BY 1'),
  checks: {
    migration011Applied: (await q(`SELECT to_regclass('public.bot_flags') IS NOT NULL AS ok`))[0].ok,
    migration010Applied: (await q(`SELECT to_regclass('public.reactions') IS NOT NULL AND to_regclass('public.coauthor_invites') IS NOT NULL AS ok`))[0].ok,
    migration009Applied: (await q(`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='tweets' AND column_name='analysis_version') AS ok`))[0].ok,
    postsStillOnOldSentiment: await q(`SELECT count(*)::int AS n FROM tweets WHERE deleted_at IS NULL AND analysis_version < 2`).then((x) => x[0].n).catch(() => null),
    migration008Applied: (await q(`SELECT to_regclass('public.scheduled_tweets') IS NOT NULL AS ok`))[0].ok,
    migration007Applied: (await q(`SELECT to_regproc('ensure_tweets_partitions') IS NOT NULL AS ok`))[0].ok,
    badNotificationRows: (await q(`
      SELECT count(*)::int AS n FROM notifications
      WHERE NOT ((type = 'follow' AND tweet_id IS NULL) OR (type IN ('like','retweet','reply','mention','post') AND tweet_id IS NOT NULL))`))[0].n,
  },
};

const text = JSON.stringify(report, null, 2);
fs.writeFileSync('schema_report.json', text);
console.log(text);
console.log('\nSaved to schema_report.json — send me that file (or paste the output).');
await pool.end();
