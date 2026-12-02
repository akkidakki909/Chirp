import { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import { formatCount } from '../../utils/format';
import { formatDistanceToNow } from 'date-fns';
import {
  FiMessageCircle, FiRepeat, FiHeart, FiBookmark,
  FiShare, FiMoreHorizontal, FiEdit3, FiFlag, FiTrash2
} from 'react-icons/fi';
import { FaHeart } from 'react-icons/fa';
import PollComponent from './PollComponent';
import MoodChip from './MoodChip';
import ReactionBar from './ReactionBar';
import './ReactionBar.css';
import './MoodChip.css';
import EditHistoryModal from './EditHistoryModal';
import ReportModal from '../Moderation/ReportModal';
import './PostCard.css';
import { apiClient } from '../../api/client';
import { mediaUrl } from '../../utils/media';

export default function PostCard({ post, onLike, onRepost, onBookmark, onDelete }) {
  const user = post.user;
  const { user: currentUser, isGuest } = useAuth();
  const [guestHint, setGuestHint] = useState(false);
  const blockGuest = (e) => { e?.stopPropagation?.(); setGuestHint(true); };
  const navigate = useNavigate();
  const [liked, setLiked] = useState(post.isLiked);
  const [likesCount, setLikesCount] = useState(
  post.likes ?? post.likeCount ?? 0
   );
  const [reposted, setReposted] = useState(post.isReposted);
  const [repostsCount, setRepostsCount] = useState(
  post.reposts ?? post.retweetCount ?? 0
  );
  const [bookmarked, setBookmarked] = useState(post.isBookmarked);
  const [showMenu, setShowMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editContent, setEditContent] = useState(post.content || '');
  const [editIntent, setEditIntent] = useState(post.intent || 'discussion');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');
  const [displayContent, setDisplayContent] = useState(post.content || '');
  const [editCount, setEditCount] = useState(post.editCount || 0);
  const [hasBeenEdited, setHasBeenEdited] = useState(Boolean(post.isEdited || post.editCount > 0));
  const [showReport, setShowReport] = useState(false);
  const [animateLike, setAnimateLike] = useState(false);
  const [history, setHistory] = useState(null);
  const [deleted, setDeleted] = useState(false);
  const [copied, setCopied] = useState(false);

  // keep local counters in sync if the parent reloads this post (e.g. after a feed refresh)
  useEffect(() => {
    setLiked(Boolean(post.isLiked));
    setReposted(Boolean(post.isReposted));
    setBookmarked(Boolean(post.isBookmarked));
    setLikesCount(post.likes ?? post.likeCount ?? 0);
    setRepostsCount(post.reposts ?? post.retweetCount ?? 0);
  }, [post.id, post.isLiked, post.isReposted, post.isBookmarked, post.likes, post.reposts, post.likeCount, post.retweetCount]);

  if (!user || deleted) return null;

  const isOwner = String(currentUser?.id) === String(post.userId ?? user.id);
  const saveEdit = async (e) => {
    e.stopPropagation();
    if (!editContent.trim() || editContent.trim().length > 280) { setEditError('Post must contain 1–280 characters.'); return; }
    setSavingEdit(true); setEditError('');
    try {
      const response = await apiClient.patch(`/tweets/${post.id}`, { content: editContent.trim(), intent: editIntent });
      setDisplayContent(response.data.content);
      setEditCount(response.data.editCount ?? editCount + 1);
      setHasBeenEdited(true);
      setEditing(false);
    } catch (error) { setEditError(error.response?.data?.error || 'Could not save edit.'); }
    finally { setSavingEdit(false); }
  };

  const timeAgo = formatDistanceToNow(new Date(post.createdAt), { addSuffix: true });

  // Likes and reposts are saved in PostgreSQL (the like_count / retweet_count columns are kept
  // by database triggers). The UI updates instantly and rolls back if the server refuses.
  const handleLike = async (e) => {
    e.stopPropagation();
    if (isGuest) return blockGuest();
    const next = !liked;
    setLiked(next);
    setLikesCount((prev) => Math.max(prev + (next ? 1 : -1), 0));
    if (next) {
      setAnimateLike(true);
      setTimeout(() => setAnimateLike(false), 500);
    }
    try {
      const { data } = next
        ? await apiClient.post(`/likes/${post.id}`)
        : await apiClient.delete(`/likes/${post.id}`);
      if (typeof data?.likes === 'number') setLikesCount(data.likes);
      onLike?.(post.id, next);
    } catch (error) {
      setLiked(!next);
      setLikesCount((prev) => Math.max(prev + (next ? -1 : 1), 0));
      console.error('Like failed:', error.response?.data || error.message);
    }
  };

  const handleRepost = async (e) => {
    e.stopPropagation();
    if (isGuest) return blockGuest();
    const next = !reposted;
    setReposted(next);
    setRepostsCount((prev) => Math.max(prev + (next ? 1 : -1), 0));
    try {
      const { data } = next
        ? await apiClient.post(`/retweets/${post.id}`)
        : await apiClient.delete(`/retweets/${post.id}`);
      if (typeof data?.reposts === 'number') setRepostsCount(data.reposts);
      onRepost?.(post.id, next);
    } catch (error) {
      setReposted(!next);
      setRepostsCount((prev) => Math.max(prev + (next ? -1 : 1), 0));
      console.error('Repost failed:', error.response?.data || error.message);
    }
  };

  const handleShare = async (e) => {
    e.stopPropagation();
    const link = `${window.location.origin}/post/${post.id}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      window.prompt('Copy this link:', link);
    }
  };

  const openHistory = async (e) => {
    e.stopPropagation();
    try {
      const { data } = await apiClient.get(`/tweets/${post.id}/history`);
      setHistory(data.history || []);
    } catch (error) {
      console.error('Could not load edit history:', error.response?.data || error.message);
    }
  };

  // If a parent passes onDelete it performs the API call (HomeFeed does); otherwise do it here.
  const handleDelete = async (e) => {
    e?.stopPropagation();
    setShowMenu(false);
    if (onDelete) { onDelete(post.id); return; }
    if (!window.confirm('Delete this post?')) return;
    try {
      await apiClient.delete(`/tweets/${post.id}`);
      setDeleted(true);
    } catch (error) {
      console.error('Delete failed:', error.response?.data || error.message);
    }
  };

  const handleBookmark = async (e) => {
    e.stopPropagation();
    if (isGuest) return blockGuest();
    const next = !bookmarked;
    setBookmarked(next);
    try {
      if (next) await apiClient.post(`/bookmarks/${post.id}`);
      else await apiClient.delete(`/bookmarks/${post.id}`);
      onBookmark?.(post.id);
    } catch (error) {
      setBookmarked(!next);
      console.error('Bookmark update failed:', error.response?.data || error.message);
    }
  };

  const goToPost = () => navigate(`/post/${post.id}`);
  const goToProfile = (e) => {
    e.stopPropagation();
    navigate(`/profile/${user.username}`);
  };

  return (
    <>
      <article className="post-card post-border" onClick={goToPost} id={`post-${post.id}`}>
        <div className="post-avatar" onClick={goToProfile}>
          <img src={user.avatar} alt={user.displayName} className="avatar avatar-lg" />
        </div>
        <div className="post-body">
          {/* Header */}
          <div className="post-header">
            <div className="post-user-info" onClick={goToProfile}>
              <span className="post-display-name font-semibold">{user.displayName}</span>
              {user.isVerified && <span className="verified-badge" title="Verified">✓</span>}
              <span className="post-handle text-secondary">{user.handle}</span>
              <span className="post-separator text-tertiary">·</span>
              <span className="post-time text-tertiary">{timeAgo}</span>
              {hasBeenEdited && (
                <button
                  className="post-edited badge badge-accent"
                  onClick={openHistory}
                  title="View edit history"
                >
                  <FiEdit3 size={10} /> Edited · {editCount} {editCount === 1 ? 'time' : 'times'}
                </button>
              )}
            </div>
            <button
              className="post-menu-btn btn-ghost"
              onClick={(e) => { e.stopPropagation(); setShowMenu(!showMenu); }}
            >
              <FiMoreHorizontal size={18} />
            </button>
            {showMenu && (
              <div className="post-menu animate-slide-down" onClick={(e) => e.stopPropagation()}>
                <button className="post-menu-item" onClick={() => { setShowMenu(false); if (isGuest) setGuestHint(true); else setShowReport(true); }}>
                  <FiFlag size={16} /> Report post
                </button>
                {isOwner && <button className="post-menu-item" onClick={() => { setEditContent(displayContent); setEditIntent(post.intent || 'discussion'); setEditing(true); setShowMenu(false); }}><FiEdit3 size={16} /> Edit post</button>}
                {isOwner && <button className="post-menu-item text-danger" onClick={handleDelete}><FiTrash2 size={16} /> Delete post</button>}
              </div>
            )}
          </div>

          {/* Content */}
          {editing ? <div className="post-edit-form" onClick={(e) => e.stopPropagation()}>
            <textarea maxLength={280} value={editContent} onChange={(e) => setEditContent(e.target.value)} rows={4} aria-label="Edit post text" />
            <select value={editIntent} onChange={(e) => setEditIntent(e.target.value)} aria-label="Post intent">
              <option value="inform">Inform</option><option value="opinion">Opinion</option><option value="question">Question</option><option value="discussion">Discussion</option><option value="experience">Experience</option><option value="humor">Humor / satire</option>
            </select>
            {editError && <p className="post-edit-error">{editError}</p>}
            <div className="post-edit-buttons"><button type="button" className="btn btn-secondary btn-sm" onClick={() => { setEditing(false); setEditError(''); }}>Cancel</button><button type="button" className="btn btn-primary btn-sm" disabled={savingEdit} onClick={saveEdit}>{savingEdit ? 'Saving…' : 'Save edit'}</button></div>
          </div> : <div className="post-content">
            <p className="post-text">{displayContent}</p>
            <div className="post-metadata"><span className="post-intent">Intent: {post.intent || 'discussion'}</span></div>
            <MoodChip analysis={post} />
          </div>}

          {/* Images */}
          {post.images && post.images.length > 0 && (
            <div className={`post-images post-images-${Math.min(post.images.length, 4)}`}>
              {post.images.map((img, i) => (
                <img key={i} src={mediaUrl(img)} alt={`Post image ${i + 1}`} className="post-image" />
              ))}
            </div>
          )}

          {/* Poll */}
          {post.poll && <PollComponent poll={post.poll} />}

          {post.coAuthor && (
            <div className="coauthor-line" onClick={(e) => e.stopPropagation()}>
              Co-authored with <a href={`/profile/${post.coAuthor.username}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/profile/${post.coAuthor.username}`); }}>@{post.coAuthor.username}</a>
            </div>
          )}

          <ReactionBar post={post} disabled={isGuest} onBlocked={() => setGuestHint(true)} />

          {/* Actions */}
          <div className="post-actions">
            <button className="post-action action-reply" onClick={(e) => { e.stopPropagation(); goToPost(); }}>
              <FiMessageCircle size={18} />
              <span>{formatCount(post.comments ?? post.replyCount ?? 0)}</span>
            </button>
            <button className={`post-action action-repost ${reposted ? 'reposted' : ''}`} onClick={handleRepost}>
              <FiRepeat size={18} />
              <span>{formatCount(repostsCount)}</span>
            </button>
            <button className={`post-action action-like ${liked ? 'liked' : ''}`} onClick={handleLike}>
              {liked ? (
                <FaHeart size={18} className={animateLike ? 'animate-heart' : ''} />
              ) : (
                <FiHeart size={18} />
              )}
              <span>{formatCount(likesCount)}</span>
            </button>
            <button className={`post-action action-bookmark ${bookmarked ? 'bookmarked' : ''}`} onClick={handleBookmark}>
              <FiBookmark size={18} />
            </button>
            <button className="post-action action-share" onClick={handleShare} title="Copy link">
              <FiShare size={18} />
              {copied && <span>Copied</span>}
            </button>
          </div>
          {guestHint && (
            <div className="guest-hint" onClick={(e) => e.stopPropagation()}>
              Guests can only browse. <a href="/register" onClick={(e) => { e.preventDefault(); navigate('/register'); }}>Sign up</a> to interact.
            </div>
          )}
        </div>
      </article>

      {history && (
        <EditHistoryModal
          editHistory={history}
          onClose={() => setHistory(null)}
        />
      )}

      {showReport && (
        <ReportModal
          postId={post.id}
          onClose={() => setShowReport(false)}
        />
      )}
    </>
  );
}
