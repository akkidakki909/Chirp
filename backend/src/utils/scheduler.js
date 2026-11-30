// Publishes scheduled posts when they are due. Runs inside the API process.
//
// Claiming rows uses FOR UPDATE SKIP LOCKED, so even if two server processes run this at the same
// time (or one tick is slow), each post is claimed - and therefore published - exactly once.
import { query } from '../db/pool.js';
import { createTweet } from './createTweet.js';
import { parsePollInput } from './polls.js';
import { emitToUser } from '../realtime.js';

const TICK_MS = 15_000;
const BATCH = 10;
const STUCK_MINUTES = 5;

// 1) A server crash between "claim" and "publish" would leave a row in 'publishing' forever.
export async function releaseStuck() {
  const { rowCount } = await query(
    `UPDATE scheduled_tweets SET status = 'pending', updated_at = now()
     WHERE status = 'publishing' AND updated_at < now() - make_interval(mins => $1)`,
    [STUCK_MINUTES]
  );
  return rowCount;
}

// 2) Atomically claim due rows and mark them 'publishing'.
async function claimDue() {
  const { rows } = await query(
    `UPDATE scheduled_tweets s SET status = 'publishing', updated_at = now()
     WHERE s.id IN (
       SELECT id FROM scheduled_tweets
       WHERE status = 'pending' AND scheduled_for <= now()
       ORDER BY scheduled_for
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING s.*`,
    [BATCH]
  );
  return rows;
}

async function publishOne(row) {
  try {
    const poll = row.poll ? parsePollInput(row.poll) : null; // ends_at starts counting NOW, not at scheduling time
    const tweet = await createTweet({
      userId: row.user_id, text: row.content, intent: row.intent, imageUrls: row.image_urls || [], poll,
    });
    await query(
      `UPDATE scheduled_tweets SET status = 'published', published_tweet_id = $2, published_at = now(),
              error = NULL, updated_at = now() WHERE id = $1`,
      [row.id, tweet.id]
    );
    emitToUser(row.user_id, 'scheduled', { id: row.id, status: 'published', tweetId: tweet.id });
    return true;
  } catch (error) {
    console.error(`Scheduled post ${row.id} failed:`, error.message);
    await query(
      `UPDATE scheduled_tweets SET status = 'failed', error = $2, updated_at = now() WHERE id = $1`,
      [row.id, String(error.message || error).slice(0, 500)]
    ).catch(() => {});
    emitToUser(row.user_id, 'scheduled', { id: row.id, status: 'failed' });
    return false;
  }
}

let running = false;
export async function runSchedulerOnce() {
  if (running) return 0; // never overlap two ticks in this process
  running = true;
  try {
    let done = 0;
    for (;;) {
      const rows = await claimDue();
      if (!rows.length) break;
      for (const row of rows) { if (await publishOne(row)) done += 1; }
      if (rows.length < BATCH) break;
    }
    return done;
  } finally {
    running = false;
  }
}

export function startScheduler() {
  const tick = () => runSchedulerOnce().catch((e) => {
    // most likely migration 008 has not been applied yet
    console.warn('Scheduler tick skipped:', e.message);
  });
  releaseStuck().catch(() => {}).finally(tick);
  setInterval(tick, TICK_MS).unref();
}

