import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useSocketEvent } from '../context/SocketContext';
import { apiClient } from '../api/client';
import ComposePost from '../components/Post/ComposePost';
import PostCard from '../components/Post/PostCard';
import { normalizeTweet } from '../utils/format';
import './HomeFeed.css';

const PAGE_SIZE = 20;

export default function HomeFeed() {
  const { user, loading: authLoading } = useAuth();

  const [activeTab, setActiveTab] = useState('foryou');
  // The two strategies compared in the DBMS report:
  //   pull   = join the follows table at read time
  //   fanout = read the feed_entries table that a trigger filled at write time
  const [mode, setMode] = useState('pull');
  const [feedPosts, setFeedPosts] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [tookMs, setTookMs] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [newPosts, setNewPosts] = useState(0);

  const loadFeed = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const response = await apiClient.get('/feed', { params: { mode, limit: PAGE_SIZE } });
      setFeedPosts((response.data.tweets || []).map(normalizeTweet));
      setNextCursor(response.data.nextCursor || null);
      setTookMs(response.data.tookMs ?? null);
      setNewPosts(0);
    } catch (err) {
      console.error('Failed to load feed:', err);
      setError(err.response?.data?.error || 'Could not load posts from the database.');
    } finally {
      setLoading(false);
    }
  }, [mode]);

  useEffect(() => {
    if (authLoading) return;
    if (user) {
      loadFeed();
    } else {
      setFeedPosts([]);
      setError('Please log in to view your feed.');
      setLoading(false);
    }
  }, [authLoading, user, loadFeed]);

  // Older posts: cursor pagination (keyset on created_at), no OFFSET.
  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    try {
      setLoadingMore(true);
      const response = await apiClient.get('/feed', { params: { mode, limit: PAGE_SIZE, cursor: nextCursor } });
      const more = (response.data.tweets || []).map(normalizeTweet);
      setFeedPosts((prev) => [...prev, ...more.filter((p) => !prev.some((x) => x.id === p.id))]);
      setNextCursor(response.data.nextCursor || null);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not load more posts.');
    } finally {
      setLoadingMore(false);
    }
  };

  // Live: somebody I follow just posted -> show a "new posts" pill instead of jumping the list.
  useSocketEvent('notification', (event) => {
    if (event?.type === 'post') setNewPosts((n) => n + 1);
  });

  const handleDelete = async (postId) => {
    try {
      await apiClient.delete(`/tweets/${postId}`);
      setFeedPosts((prev) => prev.filter((post) => post.id !== postId));
    } catch (err) {
      console.error('Delete failed:', err);
    }
  };

  const displayPosts = activeTab === 'following'
    ? feedPosts.filter((post) => String(post.userId) !== String(user?.id))
    : feedPosts;

  return (
    <div className="feed-container page-enter" id="home-feed">
      <div className="page-header">
        <h1>Home</h1>

        <div className="tabs home-tabs">
          <button
            className={`tab ${activeTab === 'foryou' ? 'active' : ''}`}
            onClick={() => setActiveTab('foryou')}
            id="tab-foryou"
          >
            For you
          </button>
          <button
            className={`tab ${activeTab === 'following' ? 'active' : ''}`}
            onClick={() => setActiveTab('following')}
            id="tab-following"
          >
            Following
          </button>
        </div>

        <div className="feed-mode" title="How the home feed is built (DBMS comparison)">
          <label className="text-xs text-tertiary" htmlFor="feed-mode-select">Feed strategy</label>
          <select id="feed-mode-select" value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="pull">Pull (join at read time)</option>
            <option value="fanout">Fan-out (precomputed at write time)</option>
          </select>
          {tookMs !== null && !loading && (
            <span className="text-xs text-tertiary" id="feed-took">{Number(tookMs).toFixed(2)} ms</span>
          )}
        </div>
      </div>

      <ComposePost onPost={loadFeed} />

      {newPosts > 0 && (
        <button type="button" className="feed-new-posts btn btn-primary btn-sm" onClick={loadFeed}>
          {newPosts} new {newPosts === 1 ? 'post' : 'posts'} — show
        </button>
      )}

      {error && (
        <div style={{ padding: '20px', textAlign: 'center' }}>
          <p role="alert" className="text-danger">{error}</p>
          <button className="btn btn-primary btn-sm" style={{ marginTop: '10px' }} onClick={loadFeed}>
            Retry
          </button>
        </div>
      )}

      {loading && !error && (
        <div style={{ padding: '60px 20px', textAlign: 'center' }} className="text-secondary">
          Loading posts...
        </div>
      )}

      {!loading && !error && (
        <div className="home-feed-list">
          {displayPosts.length > 0 ? (
            displayPosts.map((post) => (
              <PostCard key={post.id} post={post} onDelete={handleDelete} />
            ))
          ) : (
            <div className="empty-state">
              <div className="empty-state-icon">📭</div>
              <p className="font-semibold">No posts yet</p>
              <p className="text-sm text-tertiary">
                Follow some people (try Explore) and their posts will show up here.
              </p>
            </div>
          )}

          {nextCursor && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ margin: '16px auto' }}
              onClick={loadMore}
              disabled={loadingMore}
            >
              {loadingMore ? 'Loading…' : 'Load more'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
