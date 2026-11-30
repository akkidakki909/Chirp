// Small shared formatters / constants (replaces the old data/mockData.js, which only still
// provided these two things after every page was moved to the real API).

export function formatCount(num) {
  const n = Number(num) || 0;
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

export const reportReasons = [
  { id: 1, label: 'Spam', description: 'Repetitive or unsolicited content' },
  { id: 2, label: 'Harassment', description: 'Targeted harassment or bullying' },
  { id: 3, label: 'Hate Speech', description: 'Content promoting hatred based on identity' },
  { id: 4, label: 'Misinformation', description: 'False or misleading information' },
  { id: 5, label: 'Violence', description: 'Threats of or promoting violence' },
  { id: 6, label: 'NSFW Content', description: 'Inappropriate or explicit content' },
  { id: 7, label: 'Other', description: 'Something else not listed above' },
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
