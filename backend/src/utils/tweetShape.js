import { analyzeLanguage } from './language.js';

// Public origin used to turn "/uploads/x.png" into a full URL.
// Defaults to the same value the old code hard-coded; override with PUBLIC_API_URL if you deploy.
const origin = () => process.env.PUBLIC_API_URL || `http://localhost:${process.env.PORT || 5000}`;

export const absoluteUrl = (url) =>
  /^https?:\/\//i.test(url) ? url : `${origin()}${String(url).startsWith('/') ? '' : '/'}${url}`;

// Columns every tweet-listing query selects (needs aliases t = tweets, u = users).
export const TWEET_COLUMNS = `
  t.id, t.user_id, t.content, t.parent_tweet_id, t.intent, t.edit_count,
  t.like_count, t.retweet_count, t.reply_count, t.created_at,
  COALESCE(t.image_urls, ARRAY[]::TEXT[]) AS image_urls,
  u.username, u.display_name, u.avatar_url, u.is_verified`;

// Per-viewer flags. `param` is the placeholder holding the viewer id, e.g. '$1'.
// created_at is included so Postgres only touches one partition.
export const viewerFlags = (param) => `
  EXISTS (SELECT 1 FROM likes l WHERE l.user_id = ${param}::uuid AND l.tweet_id = t.id AND l.tweet_created_at = t.created_at) AS is_liked,
  EXISTS (SELECT 1 FROM retweets r WHERE r.user_id = ${param}::uuid AND r.tweet_id = t.id AND r.tweet_created_at = t.created_at) AS is_reposted,
  EXISTS (SELECT 1 FROM bookmarks b WHERE b.user_id = ${param}::uuid AND b.tweet_id = t.id AND b.tweet_created_at = t.created_at) AS is_bookmarked`;

// One tweet shape for every endpoint (feed, thread, profile, bookmarks, search, create).
// Both naming styles (likes / likeCount ...) are returned so older UI code keeps working.
export function toApiTweet(t) {
  const analysis = analyzeLanguage(t.content || '');
  const imageUrls = t.image_urls || [];
  return {
    id: t.id,
    userId: t.user_id,
    content: t.content,
    parentTweetId: t.parent_tweet_id,
    intent: t.intent || 'discussion',
    ...analysis,
    editCount: t.edit_count || 0,
    isEdited: (t.edit_count || 0) > 0,
    likes: t.like_count || 0,
    reposts: t.retweet_count || 0,
    comments: t.reply_count || 0,
    likeCount: t.like_count || 0,
    retweetCount: t.retweet_count || 0,
    replyCount: t.reply_count || 0,
    createdAt: t.created_at,
    imageUrls,
    images: imageUrls.map(absoluteUrl),
    isLiked: Boolean(t.is_liked),
    isReposted: Boolean(t.is_reposted),
    isBookmarked: Boolean(t.is_bookmarked),
    poll: null,
    user: t.username
      ? {
          id: t.user_id,
          username: t.username,
          displayName: t.display_name || t.username,
          handle: `@${t.username}`,
          avatar: t.avatar_url || '',
          isVerified: Boolean(t.is_verified),
        }
      : undefined,
  };
}
