# Chirp — Twitter Clone (DBMS Course Project)

Chirp is a Twitter-style app built to demonstrate database-management concepts on a real stack:
**React + Vite** (frontend) · **Express** (API) · **PostgreSQL** (partitioned `tweets`) · **Redis** (cache, rate limit) · **socket.io** (live events).
This single file replaces the old `PROJECT.md`, `PROGRESS.md` and the `README_*.txt` patch notes. The scrolling change log is at the bottom.

## 1. Quick start

```bash
# 0. Prerequisites: Node 18+, PostgreSQL 14+ (16 recommended), Redis
# 1. Database (once): create it and apply the original migrations in order
createdb chirp
#   001_init.sql, 002_queries_reference.sql, 003_social_features.sql,
#   004_media_bookmarks.sql, 006_trending_edit_intent_neutrality.sql   (005 duplicates 004; skip it)
# 2. Configure the backend
cd backend
cp .env.example .env          # then edit: DATABASE_URL (your real password), JWT_SECRET
npm install
npm run migrate:sync          # applies 007, 008 and 009 using the same connection as the app (no psql needed)
npm run seed                  # optional demo data (users like aditya_dev@example.com, password `password123`)
npm run make-admin -- you@example.com     # gives that account the admin role
npm run dev                   # API on http://localhost:5000 (PORT in .env)
# 3. Frontend
cd ../frontend
cp .env.example .env          # VITE_API_URL=http://localhost:5000/api
npm install
npm run dev                   # http://localhost:5173
```

Health check: `GET /api/health` -> `{ "db": "up", "redis": "up" }`. Redis is optional at runtime: if it is down the API
**fails open** (no cache, no rate limit) instead of erroring.

### Environment variables (`backend/.env`)
| Variable | Meaning |
|---|---|
| `PORT` | API port (default 5000) |
| `DATABASE_URL` | `postgresql://postgres:PASSWORD@localhost:5432/chirp` (URL-encode special characters in the password) |
| `REDIS_URL` | `redis://localhost:6379` |
| `JWT_SECRET` | long random string |
| `CLIENT_ORIGIN` | frontend origin for CORS (default `http://localhost:5173`) |
| `SEED_DEMO_MESSAGES` | `true` = create fake demo conversations in Messages (off by default) |
| `PUBLIC_API_URL` | origin used to build image URLs |

## 2. Architecture

```
React (Vite) --axios--> Express /api/* --pg--> PostgreSQL (tweets partitioned by month)
      \--socket.io (JWT handshake, room user:<id>)--/          \--ioredis--> Redis (30 s trending cache, rate limits)
```
- **Feed, two strategies** (toggle on Home, benchmark on Analytics): *pull* joins `follows` at read time; *fan-out* reads
  `feed_entries`, filled by a trigger when someone posts. Both return identical posts (tested) and use keyset (cursor) pagination.
- **Threads:** recursive CTE over `parent_tweet_id`.
- **Search:** `tsvector` + GIN, prefix matching, `#tag` lookup, user search.
- **Trending:** Postgres is the source of truth, Redis caches it for 30 s (invalidated when a post is created/edited).
- **Counters** (likes, reposts, replies, followers, posts) are maintained by triggers; soft-deleted posts decrement them.
- **Scheduled posts:** `scheduled_tweets` is a database-backed job queue. A worker inside the API (every 15 s) claims due rows with
  `SELECT ... FOR UPDATE SKIP LOCKED`, publishes them through the same `createTweet()` code path as a normal post, and marks them
  `published` / `failed`. Cancelling is one conditional `UPDATE ... WHERE status='pending'`, so it can never race the worker. Rows stuck in
  `publishing` after a crash are released on the next start.
- **Polls:** `polls`, `poll_options`, `poll_votes`; one vote per user (PK), expiry enforced by a trigger.
- **Live events:** authenticated socket.io: `notification` (follow, like, repost, reply, mention, post) and `message`.
- **Language analysis (v2) & intent:** `utils/sentiment.js` scores every post from a word lexicon plus grammar rules: negation ("not bad"), intensity (very / SOOO / CAPS / !!!), softeners ("kind of"), contrast ("great idea but awful execution" = Mixed), emoji, sarcasm openers, and Roman-Hindi (Hinglish). It returns sentiment, a -100..+100 score, confidence, dominant emotion, language and the *cues* (the words that decided it), shown on every post as a clickable mood chip and as a live preview while typing. `utils/language.js` keeps the old `analyzeLanguage()` shape, so nothing that used it changed.
- **Moderation:** reports, admin panel (`/admin`), soft-delete, disabled accounts lose access immediately.

## 3. API reference (all under `/api`)
| Area | Endpoints |
|---|---|
| Auth | `POST /auth/register`, `POST /auth/login`, `GET /auth/me`, `POST /auth/guest` (read-only guest session) |
| Tweets | `POST /tweets` (text, image, intent, poll), `GET /tweets/:id/thread`, `PATCH /tweets/:id` (edit), `GET /tweets/:id/history`, `DELETE /tweets/:id` |
| Feed | `GET /feed?mode=pull\|fanout&limit&cursor`, `GET /feed/benchmark?runs=N&explain=1` |
| Engagement | `POST/DELETE /likes/:id`, `POST/DELETE /retweets/:id` |
| Reactions | `PUT /reactions/:tweetId` (body `{emoji}`, one per user per post), `DELETE /reactions/:tweetId`, `GET /reactions/:tweetId` (counts + who) |
| Co-authored posts | `POST /coauthors/invites` (same fields as `POST /tweets` + `coAuthor` username), `GET /coauthors/invites?box=received\|sent`, `GET /coauthors/pending-count`, `POST /coauthors/invites/:id/accept`, `POST /coauthors/invites/:id/decline`, `DELETE /coauthors/invites/:id` (withdraw) |
| Bot flags (staff) | `GET /admin/bot-flags?status=open\|confirmed\|dismissed`, `PATCH /admin/bot-flags/:id` (body `{status}`) |
| Polls | `POST /polls/:pollId/vote`, `GET /polls/:pollId` |
| Scheduled posts | `POST /scheduled` (same fields as `POST /tweets` + `scheduledFor` ISO time), `GET /scheduled[?status=history]`, `PATCH /scheduled/:id` (new time), `DELETE /scheduled/:id` (cancel), `POST /scheduled/:id/publish-now` |
| Social | `POST/DELETE /follows/:userId`, `GET /profiles/:username`, `GET /profiles/suggestions` |
| Discovery | `GET /search?q=`, `GET /trending` |
| Bookmarks | `GET /bookmarks`, `POST/DELETE /bookmarks/:tweetId` |
| Messages / Notifications | `GET /messages/conversations`, `GET/POST /messages/with/:userId`, `GET /notifications`, `PATCH /notifications/read-all` |
| Mood | `POST /analyze {text}` (live preview, nothing stored), `GET /analytics/sentiment/overview`, `/trend?days=`, `/hashtags`, `/authors` |
| Analytics | `GET /analytics/overview`, `/top-tweets`, `/leaderboard`, `/my-rankings`, `POST /analytics/refresh` (materialized view) |
| Reports / Admin | `POST /reports`, `/admin/*` (admin or moderator role) |
| System | `GET /health` |

## 4. Database design
- 9 core tables normalized to BCNF; walkthrough UNF -> BCNF in [`docs/NORMALIZATION.md`](docs/NORMALIZATION.md).
- `tweets` is **RANGE-partitioned by month** (PK `(id, created_at)`). Child tables keep `tweet_created_at` so lookups prune to one
  partition. `ensure_tweets_partitions(12)` creates -2..+12 months; the server runs it at start and every 12 h.
- Deliberate denormalization: counters, `search_vector`, `tweet_created_at` copies, `feed_entries`, `poll_votes.poll_id`.
- Materialized view `top_tweets_week`; window functions (RANK, running SUM OVER) in Analytics.
- Migrations are idempotent (`migrate:sync` can be run repeatedly).

### Useful scripts (`backend/`)
| Command | What it does |
|---|---|
| `npm run migrate:sync [-- file.sql]` | applies 007, 008 and 009 (or one named file) with the app's own connection settings |
| `npm run schema-report` | writes `schema_report.json` (structure only, no passwords or row data) |
| `npm run iso-demo` | isolation-level demo: lost update, SERIALIZABLE retry, `FOR UPDATE`, atomic UPDATE |
| `npm run make-admin -- email [role]` | set role admin / moderator / user |
| `npm run reanalyze [-- --all]` | re-scores existing posts with the current sentiment engine and stores the result (batched, repeatable) |
| `npm run test:sentiment` | accuracy of the sentiment engine on 157 hand-labelled sentences (see the log below for honest numbers) |
| `npm run refresh-views` | refresh the materialized view |

## 5. Troubleshooting
- **`column "role" does not exist`, `relation "reports" does not exist`, edit fails** -> run `npm run migrate:sync`.
- **Insert fails with "no partition of relation tweets found"** -> run `npm run migrate:sync` (creates future months).
- **Notice about `chk_notifications_tweet_target`** -> old bad notification rows exist. Clean and validate:
  ```sql
  DELETE FROM notifications WHERE NOT ((type='follow' AND tweet_id IS NULL)
     OR (type IN ('like','retweet','reply','mention','post') AND tweet_id IS NOT NULL));
  ALTER TABLE notifications VALIDATE CONSTRAINT chk_notifications_tweet_target;
  ```
- **Redis down** -> the app keeps working (no cache/rate limiting); check `/api/health`.
- **Images blank** -> set `PUBLIC_API_URL`.

## 6. Files that are obsolete (safe to delete)
`frontend/src/data/mockData.js`, `tempCodeRunnerFile.cpp`, `tempCodeRunnerFile.exe`, `PROJECT.md`, `PROGRESS.md`,
`README_ADMIN_PANEL.txt`, `README_CHIRP_FIXES.txt`, `README_DATABASE_FIX.txt`, `README_MEDIA_BOOKMARKS_EMOJI_PATCH.txt`,
`TRENDING_EDIT_INTENT_SETUP.md`, `frontend/README.md`; optionally `backend/src/migrations/005_bookmarks_only.sql` (duplicates 004).

## 7. History from the earlier READMEs (condensed)
- Phases 1–8: schema, triggers (counters, fan-out, search vector), materialized view, auth, tweets/threads, feed, follows,
  likes/retweets, search, trending, analytics, seed script, socket scaffold.
- Later patches: social features (003), media + bookmarks + emoji (004), trending / edit history / intent / neutrality (006),
  admin panel and reports, "fix" patches for DB column mismatches. All of those are now covered by migrations 001–007.


---

## Change log (newest entries at the bottom)

Every entry lists the files touched. `pool.js`, `redis.js` and your `backend/.env` / Postgres / Redis
connection settings are **never modified** by any change below.

### 2026-11-28 — Session start / audit
- Read the whole project (READMEs, 6 migrations, 15 route files, all frontend pages).
- Findings that drive the changes below: code used `users.role`, a `reports` table, `tweets.sentiment`,
  `tweets.opinion_strength` and `tweet_edit_history.old_content` that **no migration creates**; the UI never
  called the likes/retweets/search/analytics APIs; no register page; no socket client; polls were UI-only;
  `.env.example` contained a real-looking DB password; tweet partitions only existed until ~Nov 2026.

### Stage 1 — Database: `backend/src/migrations/007_schema_sync_and_integrity.sql` (NEW)
One idempotent, non-destructive migration (tested twice in a row on a copy of the 001–006 schema with data):
- **Schema sync:** adds `users.role`, `tweets.sentiment`, `tweets.opinion_strength`, the `reports` table, and makes
  `tweet_edit_history.old_content` (if it exists in your hand-patched DB) nullable.
- **Normalization fixes from `docs/NORMALIZATION.md` §9 applied:** drops `feed_entries.author_id`, drops the derivable
  `tweets.is_reply`, adds the `chk_notifications_tweet_target` CHECK (added `NOT VALID`, then validated; if old rows
  violate it you get a NOTICE with the fix instead of a failure).
- **Trigger fixes:** like/retweet counters now include `created_at` (single-partition pruning); soft-deleting a post now
  decrements `posts_count` / parent `reply_count`; new `trg_tweets_parent_exists` makes "reply must have an existing
  parent" a database rule; fan-out only for top-level posts; new follow/unfollow triggers back-fill/clean `feed_entries`
  so fan-out and pull feeds return the same posts; one-time back-fill + counter re-sync.
- **Partitions:** `ensure_tweets_partitions(12)` creates months from -2 to +12. The original script only went ~2 months
  past the day you created the DB — **inserts would have started failing in December 2026**. The server also calls this
  on every start.
- **Scheduled posts:** `scheduled_tweets` is a database-backed job queue. A worker inside the API (every 15 s) claims due rows with
  `SELECT ... FOR UPDATE SKIP LOCKED`, publishes them through the same `createTweet()` code path as a normal post, and marks them
  `published` / `failed`. Cancelling is one conditional `UPDATE ... WHERE status='pending'`, so it can never race the worker. Rows stuck in
  `publishing` after a crash are released on the next start.
- **Polls:** `polls`, `poll_options`, `poll_votes` (one vote per user per poll via PK, voting after expiry blocked by a
  trigger, `vote_count` kept by a trigger).

### Stage 2 — Backend (all under `backend/src/`)
**Important bug found & fixed (timestamp round-trip).** Node's `pg` turns Postgres timestamps (microseconds) into JS `Date`
(milliseconds). The old code read `tweets.created_at`, passed it back as a parameter and compared with `=` against the
partition key, so those comparisons silently never matched. Likes/bookmarks/hashtags/edit history/reports stored
*truncated* copies, so **trending, the bookmark list, `isLiked` flags and post editing lost rows**. Now `created_at` is read as
text (`created_at::text`) and cast back with `::timestamptz` (`routes/engagement.js`, `bookmarks.js`, `tweets.js`,
`reports.js`, `utils/polls.js`); migration 007 section G **repairs existing rows** (only rows that differ are touched).

New files: `realtime.js`, `utils/language.js`, `utils/tweetShape.js`, `utils/polls.js`, `utils/notify.js`,
`routes/polls.js`, `scripts/migrate.js`, `scripts/schemaReport.js`, `scripts/makeAdmin.js`, `scripts/isolationDemo.js`.

| File | Change |
|---|---|
| `middleware/auth.js` | `requireAuth` now also checks the account still exists / is not disabled (old tokens of disabled users were still valid). Reads only `deleted_at`, so it works before migration 007. |
| `routes/auth.js` | Validation (username rule = DB CHECK, password >= 8, email format); case-insensitive email login; `try/catch` around login (a DB error used to crash the request); 400 instead of 500 for CHECK violations. |
| `routes/engagement.js` | Likes/reposts return the new counts; **new `DELETE /api/retweets/:id`**; notification only on a *new* like/repost; Redis rate-limit **fails open** if Redis is down. |
| `routes/follows.js`, `routes/profiles.js` | Shared `followUser()`; notification only for a new follow; **new `GET /api/profiles/suggestions`**; profile posts use the common tweet shape (flags + polls). |
| `routes/tweets.js` | Tweet + poll + hashtags in **one transaction**; `old_content` bug removed (edit works); hashtags re-synced on edit; `@mention` notifications; reply to a missing parent -> 404 (DB trigger); thread ignores deleted replies; correct edit history; image extension from verified MIME; uploaded files cleaned up when a post is rejected. |
| `routes/feed.js` | One shared query builder for `pull` / `fanout`; viewer flags; microsecond-exact cursor; `nextCursor` is `null` on the last page; cache only for older pages; **benchmark now runs N iterations (avg/median/p95/min/max) and `?explain=1` returns `EXPLAIN (ANALYZE, BUFFERS)`**. |
| `routes/search.js` | `GET /api/search?q=` now returns `{tweets, users, hashtags}`: prefix full-text search, `#tag` lookup, user search. |
| `routes/trending.js` | Decision recorded: **Postgres is the source of truth, Redis is a 30 s cache-aside** (fails open). |
| `routes/analytics.js` | Author names on top tweets; **new** `POST /refresh` (materialized view), `GET /overview` (totals, rows per partition, 14-day running total via window function). |
| `routes/bookmarks.js`, `routes/messages.js` | Common tweet shape; demo "fake conversations" are now **off** unless `SEED_DEMO_MESSAGES=true`; live `message` socket event. |
| `server.js` | **Sockets now require the JWT** (the old `identify` event let anyone join anyone's room); `/api/health` reports Postgres and Redis separately; partitions auto-created at start and every 12 h; Redis errors logged (throttled) instead of spamming; `/api/polls` mounted. |
| `package.json`, `.env.example` | Scripts `migrate:sync`, `schema-report`, `iso-demo`, `make-admin`. `.env.example` no longer contains a real password. |
| `scripts/seed.js` | Seeds hashtag links (trending/search have data) and makes the first demo user an admin. |

Tested against a throw-away PostgreSQL 16 + Redis: **78 end-to-end API checks pass** (auth, polls, pull vs fan-out parity,
pagination, likes/reposts, search, trending cache, edit/history, soft-delete counters, unfollow clean-up, disabled-account
tokens, admin/reports, authenticated sockets, live notification + message events). Migration 007 was also run on a
simulated hand-patched database (existing `role` column kept, partial `reports` table completed, `old_content` made nullable).

### Stage 3 — Frontend (all under `frontend/src/`)
New: `context/SocketContext.jsx` (authenticated socket + `useSocketEvent`), `utils/format.js`, `components/Social/FollowButton.jsx`,
`pages/Analytics.jsx/.css`, `frontend/.env.example`. Added `socket.io-client` to `package.json`.

| File | Change |
|---|---|
| `api/client.js`, `main.jsx` | exports `API_ORIGIN`; 401 interceptor logs out; `SocketProvider` mounted |
| `context/AuthContext.jsx`, `pages/Login.jsx`, `App.jsx` | **registration** (login/sign-up in one page, `/register`), `/analytics` route |
| `components/Post/PostCard.jsx` | likes/reposts **persist** (optimistic with rollback), share copies link, real edit history, delete own post |
| `components/Post/PollComponent.jsx`, `ComposePost.jsx` | real polls (vote persists, duration, options) |
| `pages/HomeFeed.jsx` (+css) | pull / fan-out switch with timing, "Load more" (cursor), live "N new posts" pill |
| `pages/Explore.jsx`, `components/Layout/RightPanel.jsx` | real search (tweets/users/hashtags), real trending and who-to-follow |
| `pages/Profile.jsx`, `Notifications.jsx`, `Messages.jsx`, `PostDetail.jsx` | mock data removed; live socket events; `?user=` deep link; thread indentation + parent link |
| `components/Layout/Sidebar.jsx` | live unread badges, Analytics/Admin links, one working logout |
| `pages/Analytics.jsx` | totals, partitions, pull-vs-fan-out benchmark with `EXPLAIN`, window-function rankings, materialized view refresh |
| `frontend/src/data/mockData.js` | **no longer imported anywhere — delete it** |

Backend follow-up in this stage: posting or editing a post with hashtags now clears the trending cache (`invalidateTrendingCache()`),
because the 30 s cache showed an empty list right after the first hashtag post.

**Tests (throw-away Postgres 16 + Redis):** 78/78 API checks and 22/22 browser (Playwright) checks pass — register, poll, like/repost/vote
survive reload, live "followed you" notification, live new-post pill, fan-out mode, trending -> hashtag search, analytics benchmark,
message deep link, logout. Frontend production build passes.

### Docs
- `README.md` is now the only README (this file). `docs/NORMALIZATION.md` §9 updated: migration 007 is applied, `poll_votes` denormalization explained.

### 2026-11-29 — Fix: seed failed with `tweets_sentiment_check`
Cause: your database already had a hand-made `tweets.sentiment` column whose default (`'neutral'`, lowercase) did not satisfy
its own CHECK (`Positive/Negative/Neutral/Mixed`). Migration 007 (section A2) now drops the old check, sets the default to `'Neutral'`,
normalises existing values, and re-adds the check. Re-run `npm run migrate:sync`, then `npm run seed`. Tested on a simulated copy of that state.

### 2026-11-29 — Fix: Trending empty right after seeding
`scripts/seed.js` had the same millisecond-vs-microsecond timestamp bug as the old routes (it passed a JS `Date` back as the
partition key), so seeded hashtags/likes did not match their tweets and Trending stayed empty. Seed now uses `created_at::text` / `::timestamptz`.
For a database that was already seeded with the old script: run `npm run migrate:sync` once more (section G repairs the truncated keys), then reload.

### 2026-11-29 — Fix: "Could not create post" when a post had a poll
Backend log: `null value in column "question" of relation "polls" violates not-null constraint` and `column o.label does not exist`.
Cause: the database already contained an older, hand-made poll schema (`polls.question NOT NULL`, `poll_options` without `label`) that no
migration file defines, so `CREATE TABLE IF NOT EXISTS` skipped the correct tables. Migration 007 (new section E0) now detects that shape,
renames the old tables to `polls_legacy`, `poll_options_legacy`, `poll_votes_legacy` (data kept, nothing dropped) and creates the new ones.
Runs once; re-running is a no-op. Tested on a simulated copy of the old schema, including a real post with text + emoji + image + poll.
You can drop the `*_legacy` tables later if you do not need them.

### 2026-11-29 — New feature: scheduled posts
- **Database:** `backend/src/migrations/008_scheduled_posts.sql` (new, idempotent). Table `scheduled_tweets` (status CHECK: pending / publishing /
  published / failed / cancelled), partial index on pending rows only, no FK to `tweets` (partitioned table, same reason as polls).
  `npm run migrate:sync` now applies 007 then 008.
- **Backend:** new `utils/createTweet.js` = the single place a post is created (moved out of `routes/tweets.js`, behaviour unchanged);
  new `utils/scheduler.js` (worker, `SKIP LOCKED`, crash recovery), `utils/uploads.js` (shared image upload), `routes/scheduled.js`;
  `server.js` starts the worker; `schemaReport.js` also reports `migration008Applied`. Limits: 1 minute to 1 year ahead, max 50 pending per user.
  A scheduled poll starts counting its duration when the post is published, not when it was scheduled.
- **Frontend:** clock button in the composer (datetime picker, button becomes "Schedule"), new page `/scheduled` (change time, publish now, cancel,
  recent history, live update over the socket), sidebar link, helpers in `utils/format.js`.
- **Tests:** 9/9 new browser checks, 78/78 API checks and 22/22 earlier browser checks still pass after the refactor. Two workers started at the
  same moment published 8 due posts exactly once each; a row stuck in `publishing` was recovered on restart.

### 2026-11-30 — Fix: "A valid report reason is required" when reporting a post
The report dialog sent the reason as a number (`1`..`7`) but the API only accepts text. `reportReasons` in `frontend/src/utils/format.js` now uses
text ids (`spam`, `harassment`, `hate_speech`, `misinformation`, `violence`, `nsfw`, `other`); `routes/reports.js` accepts exactly that list;
the admin panel shows the reason with spaces. Tested: numeric reason -> 400, valid reasons -> report saved, unknown reason -> 400.

### 2026-12-02 — New feature: sentiment analysis v2
- **Engine:** new `utils/sentiment.js` + `utils/sentimentLexicon.js` (about 330 English and 55 Hinglish words, 60 emoji, negators, intensifiers, sarcasm openers).
  `utils/language.js` still exports `analyzeLanguage()` / `normalizeIntent()` with the same three fields, plus new ones:
  `sentimentScore`, `confidence`, `emotion`, `language`, `sarcasmLikely`, `cues`. Old code and old UI keep working.
- **Accuracy, measured honestly** (`npm run test:sentiment`, labels Positive / Negative / Neutral / Mixed):

  | Test set | Old engine | New engine |
  |---|---|---|
  | Set 1 (70 sentences; the word lists were written while looking at these, so this number is flattering) | 34/70 (49%) | 69/70 |
  | Set 2 (47 sentences written after tuning, first run) | 13/47 (28%) | 35/47 (74%) |
  | Set 3 (40 blind sentences, first run) | 13/40 (33%) | 26/40 (65%) |

  After sets 2 and 3 exposed missing words/rules, those were added (suffix stripping, hedging, "can't believe", more vocabulary), so sets 2 and 3 now pass
  (36/40 on set 3) but are no longer unseen. A realistic expectation on new text is roughly **65-75%**, against about 30% before.
  The limit is vocabulary: this is a lexicon, not a trained model, and sarcasm, slang and long sentences will still fool it.
- **Database:** `009_sentiment_v2.sql` (additive, idempotent): `tweets.sentiment_score`, `sentiment_confidence`, `emotion`, `text_language`, `analysis_version`
  (1 = old engine, 2 = new), two NOT VALID CHECKs, and a partial index for mood queries. `utils/sentimentStore.js` writes the new columns only when they exist, so
  posting and editing keep working before the migration is applied. `npm run reanalyze` upgrades old posts (keyset batches, one UPDATE per 500 rows, matched on `(id, created_at)`).
- **Mood analytics (SQL):** `/analytics/sentiment/*` use GROUP BY with FILTER, a 3-day moving average (`AVG() OVER (... ROWS BETWEEN 2 PRECEDING AND CURRENT ROW)`),
  `RANK()` over per-hashtag and per-author averages, joined on `(tweet_id, created_at)` so partitions prune.
- **UI:** mood chip on every post (click: the words and why), live "Mood preview" in the composer, new "Mood of Chirp" section on Analytics.
- **Also:** report reasons are now case/space tolerant (`Spam`, `Hate Speech`).
- **Tests:** 78/78 API, 22/22 + 9/9 + 6/6 browser checks pass.

### 2026-12-02 — New features: co-authored posts, emoji reactions, guest login
- **Database:** `backend/src/migrations/010_guest_reactions_coauthors.sql` (new, idempotent, non-destructive). Widens the `users.role` check to
  allow `guest` and inserts one shared guest user whose `password_hash` is `!` (it can never be logged into with a password). New tables
  `reactions` (one row per user per post, emoji from a fixed set of 6), `coauthor_invites` (the private holding area) and `tweet_coauthors`
  (links a published post to its co-author). No foreign keys point at the partitioned `tweets` table (same reason as section 8 of `docs/NORMALIZATION.md`).
- **Guest login:** `POST /auth/guest` (rate limited). `middleware/auth.js` refuses every non-GET request for a guest with `403 GUEST_READ_ONLY`
  (except the harmless `/analyze` preview) and blocks messages and notifications. This is enforced on the server, so hiding buttons is only cosmetic.
  Guests are hidden from search and suggestions, and their Home shows the newest public posts because they follow nobody.
- **Reactions:** `routes/reactions.js`; counts are computed by `GROUP BY` (no stored counters, nothing to drift). Likes are unchanged.
  `utils/tweetExtras.js` adds `reactions`, `myReaction` and `coAuthor` to every API tweet in a fixed number of queries.
- **Co-authored posts:** the invite sits in `coauthor_invites` and is **not** in `tweets`, so nobody can see it until the invitee accepts. Accepting
  is atomic (one claim UPDATE, then `createTweet` with the co-author) and the post then appears on both profiles and in the feeds of both
  users' followers. Pending invites expire after 7 days (shown as "expired" when read).
- **Frontend:** "Continue as guest" on the login page, guest banner, restricted sidebar/composer/buttons for guests; `ReactionBar` on every post;
  people-icon in the composer (invite a co-author; cannot be combined with scheduling); new page `/collaborations` (received / sent, accept,
  decline, withdraw) with a badge in the sidebar; new notification types (reaction, co-author invite, co-author accepted).
- **Design decisions:** one shared guest account; one co-author per post; one reaction per user per post; only the author can edit or delete a
  co-authored post; `posts_count` is not changed for the co-author.
- **Apply:** back up the DB, extract the zip, `cd backend && npm run migrate:sync` (now runs 007-011), `cd frontend && npm install`, restart both servers.
- **Tests:** 78/78 API, 16/16 new browser checks (reactions, invite-accept flow, guest read-only), plus 22/22 + 9/9 + 6/6 existing browser checks pass.

### 2026-12-02 — New feature: bot prevention (burst-posting flag)
- **Rule:** an account that creates **more than 10 posts within 5 minutes** (the 11th post inside any 5-minute window) is flagged. Replies and scheduled
  or co-authored posts count too, and deleted posts still count so deleting cannot hide a burst.
- **Database:** `backend/src/migrations/011_bot_detection.sql` (new, idempotent). Table `bot_flags` (status open / confirmed / dismissed, post count, window,
  reviewer) with a partial unique index, so a user has at most one open flag and later bursts update it. The rule is a trigger on `tweets`
  (`trg_bot_burst_check`, one index range scan on `idx_tweets_user_created`), so every route to a new post is covered. The limit and window are two tiny
  functions (`bot_rule_limit()`, `bot_rule_window()`); change the numbers there and re-run the file. The trigger never blocks a post if it fails.
- **Backend:** `GET /admin/bot-flags` and `PATCH /admin/bot-flags/:id` (staff only, in `routes/admin.js`).
- **Frontend:** new "Bot flags" tab in Admin (open count in the tab, sample posts, Confirm bot / Dismiss / Re-open) in `pages/BotFlags.jsx`.
- **Important:** a flag only marks the account for review. It does **not** block posting and the flagged user is not told. Blocking would be easy to add but
  would also stop real people who post a lot, so a human decides.
- **Also:** `seed.js` now spaces the demo posts 1 minute apart; inserting them all in one second would have flagged the demo users.
- **Apply:** `cd backend && npm run migrate:sync` (now 007-011), then restart the backend and rebuild/restart the frontend.
- **Tests:** 10/10 new checks (10 posts = no flag, 11 = flagged once, slow poster not flagged, bot not blocked, normal user gets 403, admin sees and confirms in the UI); 78/78 API and 16/16 + 22/22 browser checks still pass.
