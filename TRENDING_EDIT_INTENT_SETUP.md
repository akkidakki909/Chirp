# Chirp: trending, editing, and intent update

## Included changes
- Hourly/daily hashtag trending now queries real posts in PostgreSQL and no longer inserts hard-coded demo trends when the window is empty.
- Trending refreshes every 30 seconds in Explore.
- Post composer includes an intent selector and persists intent.
- Post cards display the intent and a clearly labelled estimated neutrality score.
- Authors can edit their own post text/intent; edits are recorded and `edit_count` increases.

## Required database migration
1. Back up your `chirp` database first in pgAdmin (Backup…; do not drop/reset the database).
2. Open pgAdmin → chirp → Query Tool.
3. Open and execute `backend/src/migrations/006_trending_edit_intent_neutrality.sql`.
4. Confirm it finishes successfully before starting the backend.

## Start/test
1. Restart backend (`cd backend` then `npm run dev` or your existing start command).
2. Restart frontend (`cd frontend` then `npm run dev`).
3. Create a post with a hashtag, such as `#Chirp`; choose an intent; publish it.
4. Check Explore → Hourly/Daily. It will appear only if the hashtagged post falls within that window. Daily includes the last 24 hours; hourly includes the last 60 minutes.
5. On your own post, open the three-dot menu → Edit post → Save edit. Refresh and verify the updated text remains.
6. Confirm edit count and columns in pgAdmin with:
   `SELECT id, content, intent, neutrality_score, edit_count, created_at FROM tweets ORDER BY created_at DESC LIMIT 20;`
   `SELECT tweet_id, previous_content, new_content, edited_at FROM tweet_edit_history ORDER BY edited_at DESC LIMIT 20;`

## Important limitations / validation
- Neutrality score is a transparent text heuristic, not a trained model, fact-check, or proof of genuineness. It should not be presented as verifying truth.
- Trending is hashtag-based: a post needs a hashtag for its tag to appear in trending.
- This patch was prepared from the uploaded source ZIP but could not be exercised against your live PostgreSQL database or browser here. Run the migration first and test on your local copy. If any backend error appears, stop and share the error text before changing data.
