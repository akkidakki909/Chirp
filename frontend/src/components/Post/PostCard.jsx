import { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import { formatCount } from '../../data/mockData';
import { formatDistanceToNow } from 'date-fns';
import {
  FiMessageCircle, FiRepeat, FiHeart, FiBookmark,
  FiShare, FiMoreHorizontal, FiEdit3, FiFlag, FiTrash2
} from 'react-icons/fi';
import { FaHeart } from 'react-icons/fa';
import PollComponent from './PollComponent';
import EditHistoryModal from './EditHistoryModal';
import ReportModal from '../Moderation/ReportModal';
import './PostCard.css';
import { apiClient } from '../../api/client';
import { mediaUrl } from '../../utils/media';

export default function PostCard({ post, onLike, onRepost, onBookmark, onDelete }) {
  const user = post.user;
  const { user: currentUser } = useAuth();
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
  const [showEditHistory, setShowEditHistory] = useState(false);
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

  if (!user) return null;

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

  const handleLike = (e) => {
    e.stopPropagation();
    setLiked(!liked);
    setLikesCount((prev) => (liked ? prev - 1 : prev + 1));
    if (!liked) {
      setAnimateLike(true);
      setTimeout(() => setAnimateLike(false), 500);
    }
    onLike?.(post.id);
  };

  const handleRepost = (e) => {
    e.stopPropagation();
    setReposted(!reposted);
    setRepostsCount((prev) => (reposted ? prev - 1 : prev + 1));
    onRepost?.(post.id);
  };

  const handleBookmark = async (e) => {
    e.stopPropagation();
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
                  onClick={(e) => { e.stopPropagation(); setShowEditHistory(true); }}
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
                <button className="post-menu-item" onClick={() => { setShowReport(true); setShowMenu(false); }}>
                  <FiFlag size={16} /> Report post
                </button>
                {isOwner && <button className="post-menu-item" onClick={() => { setEditContent(displayContent); setEditIntent(post.intent || 'discussion'); setEditing(true); setShowMenu(false); }}><FiEdit3 size={16} /> Edit post</button>}
                {isOwner && <button className="post-menu-item text-danger" onClick={() => onDelete?.(post.id)}><FiTrash2 size={16} /> Delete post</button>}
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
            <div className="post-metadata"><span className="post-intent">Intent: {post.intent || 'discussion'}</span><span className="post-neutrality" title="A lightweight word-list estimate of wording, not a fact-check">Language analysis: {post.neutralityScore ?? 50}/100 neutral · {post.sentiment || 'Neutral'} sentiment · {post.opinionStrength ?? 15}/100 opinion strength</span></div>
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
            <button className="post-action action-share" onClick={(e) => e.stopPropagation()}>
              <FiShare size={18} />
            </button>
          </div>
        </div>
      </article>

      {showEditHistory && (
        <EditHistoryModal
          editHistory={post.editHistory}
          onClose={() => setShowEditHistory(false)}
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
