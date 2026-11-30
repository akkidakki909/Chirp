// Small shared formatters / constants (replaces the old data/mockData.js, which only still
// provided these two things after every page was moved to the real API).

export function formatCount(num) {
  const n = Number(num) || 0;
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

export const reportReasons = [
  { id: 'spam', label: 'Spam', description: 'Repetitive or unsolicited content' },
  { id: 'harassment', label: 'Harassment', description: 'Targeted harassment or bullying' },
  { id: 'hate_speech', label: 'Hate Speech', description: 'Content promoting hatred based on identity' },
  { id: 'misinformation', label: 'Misinformation', description: 'False or misleading information' },
  { id: 'violence', label: 'Violence', description: 'Threats of or promoting violence' },
  { id: 'nsfw', label: 'NSFW Content', description: 'Inappropriate or explicit content' },
  { id: 'other', label: 'Other', description: 'Something else not listed above' },
];

// Backend tweet (api shape) -> the shape the PostCard component renders.
// The API already returns this shape; this only fills safe defaults.
export function normalizeTweet(t) {
  return {
    ...t,
    images: t.images || t.imageUrls || [],
    likes: t.likes ?? t.likeCount ?? 0,
    reposts: t.reposts ?? t.retweetCount ?? 0,
    comments: t.comments ?? t.replyCount ?? 0,
    isLiked: Boolean(t.isLiked),
    isReposted: Boolean(t.isReposted),
    isBookmarked: Boolean(t.isBookmarked),
    poll: t.poll || null,
    user: t.user || {
      id: t.userId, username: 'user', displayName: 'User', handle: '@user', avatar: '', isVerified: false,
    },
  };
}

// <input type="datetime-local"> works in the user's LOCAL time without a zone suffix.
// toLocalInputValue(date) -> "2026-11-29T22:30"; fromLocalInput(value) -> ISO string in UTC.
const pad = (n) => String(n).padStart(2, '0');
export function toLocalInputValue(date = new Date()) {
  const d = new Date(date);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const fromLocalInput = (value) => new Date(value).toISOString();
export const minScheduleValue = () => toLocalInputValue(new Date(Date.now() + 2 * 60 * 1000));
export const formatWhen = (iso) =>
  new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
