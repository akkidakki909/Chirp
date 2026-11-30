import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import apiClient from '../api/client';
import PostCard from '../components/Post/PostCard';
import FollowButton from '../components/Social/FollowButton';
import { normalizeTweet } from '../utils/format';
import { FiSearch, FiTrendingUp } from 'react-icons/fi';
import './Explore.css';

function UserRow({ user, showFollow = true }) {
  const navigate = useNavigate();
  const open = () => navigate(`/profile/${encodeURIComponent(user.username)}`);
  return (
    <div className="explore-user-card">
      <button type="button" onClick={open} aria-label={`Open ${user.displayName}'s profile`}
        style={{ flexShrink: 0, padding: 0, border: 0, background: 'transparent', cursor: 'pointer' }}>
        <img src={user.avatar} alt={user.displayName} className="avatar avatar-lg" />
      </button>
      <div className="explore-user-info">
        <div className="explore-user-top">
          <button type="button" className="font-semibold" onClick={open}
            style={{ padding: 0, border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', textAlign: 'left' }}>
            {user.displayName}
          </button>
          {user.isVerified && <span className="verified-badge" title="Verified">✓</span>}
        </div>
        <button type="button" className="text-sm text-secondary" onClick={open}
          style={{ display: 'block', padding: 0, border: 0, background: 'transparent', cursor: 'pointer', textAlign: 'left' }}>
          {user.handle}
        </button>
        {user.bio && <p className="text-sm text-secondary explore-user-bio">{user.bio}</p>}
      </div>
      {showFollow && <FollowButton userId={user.id} initialFollowing={Boolean(user.isFollowing)} />}
    </div>
  );
}

export default function Explore() {
  const [params, setParams] = useSearchParams();
  const urlQuery = params.get('q') || '';
  const [searchQuery, setSearchQuery] = useState(urlQuery);
  const [results, setResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');

  const [trendPeriod, setTrendPeriod] = useState('hourly');
  const [trendingItems, setTrendingItems] = useState([]);
  const [trendingError, setTrendingError] = useState('');
  const [trendingLoading, setTrendingLoading] = useState(true);
  const [people, setPeople] = useState([]);

  // keep the box in sync when the URL changes (RightPanel search, clicking a hashtag, back button)
  useEffect(() => { setSearchQuery(urlQuery); }, [urlQuery]);

  // debounced search -> GET /api/search (PostgreSQL full-text search + trigram user search)
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) { setResults(null); setSearchError(''); return undefined; }
    let alive = true;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const { data } = await apiClient.get('/search', { params: { q } });
        if (!alive) return;
        setResults({ ...data, tweets: (data.tweets || []).map(normalizeTweet) });
        setSearchError('');
      } catch (error) {
        if (alive) setSearchError(error.response?.data?.error || 'Search failed. Is the backend running?');
      } finally {
        if (alive) setSearching(false);
      }
    }, 300);
    return () => { alive = false; clearTimeout(timer); };
  }, [searchQuery]);

  const onSearchChange = (value) => {
    setSearchQuery(value);
    setParams(value.trim() ? { q: value } : {}, { replace: true });
  };

  useEffect(() => {
    let alive = true;
    const loadTrending = async () => {
      try {
        const response = await apiClient.get('/trending', { params: { period: trendPeriod } });
        if (alive) { setTrendingItems(response.data.items || []); setTrendingError(''); }
      } catch (error) {
        if (alive) setTrendingError(error.response?.data?.error || 'Could not load live trends.');
      } finally {
        if (alive) setTrendingLoading(false);
      }
    };
    setTrendingLoading(true);
    loadTrending();
    const timer = setInterval(loadTrending, 30000);
    return () => { alive = false; clearInterval(timer); };
  }, [trendPeriod]);

  useEffect(() => {
    let alive = true;
    apiClient.get('/profiles/suggestions', { params: { limit: 8 } })
      .then(({ data }) => { if (alive) setPeople(data.users || []); })
      .catch((error) => console.warn('Suggestions unavailable:', error.message));
    return () => { alive = false; };
  }, []);

  const total = results ? results.tweets.length + results.users.length : 0;

  return (
    <div className="feed-container page-enter" id="explore-page">
      <div className="page-header">
        <h1>Explore</h1>
      </div>

      <div className="explore-search">
        <FiSearch className="explore-search-icon" />
        <input
          type="text"
          placeholder="Search posts, people, hashtags..."
          className="search-input explore-search-input"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          id="explore-search-input"
        />
      </div>

      {searchQuery.trim() ? (
        <div className="explore-results">
          <h2 className="explore-section-title">
            Results for "{searchQuery.trim()}" {results && <span className="text-tertiary text-sm">({total})</span>}
          </h2>
          {searching && !results && <p className="explore-trend-empty">Searching…</p>}
          {searchError && <p role="alert" className="text-danger text-sm">{searchError}</p>}

          {results && results.hashtags.length > 0 && (
            <div className="explore-categories" style={{ flexWrap: 'wrap' }}>
              {results.hashtags.map((h) => (
                <button key={h.tag} className="explore-category-btn" onClick={() => onSearchChange(h.tag)}>
                  {h.tag} · {h.postsCount}
                </button>
              ))}
            </div>
          )}

          {results && results.users.length > 0 && (
            <>
              <h3 className="explore-section-title text-sm">People</h3>
              {results.users.map((u) => <UserRow key={u.id} user={u} />)}
            </>
          )}

          {results && results.tweets.length > 0 && (
            <>
              <h3 className="explore-section-title text-sm">Posts</h3>
              {results.tweets.map((post) => <PostCard key={post.id} post={post} />)}
            </>
          )}

          {results && total === 0 && !searchError && (
            <div className="empty-state">
              <div className="empty-state-icon">🔍</div>
              <p className="font-semibold">No results found</p>
              <p className="text-sm text-tertiary">Try a different word, a #hashtag or a username.</p>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="explore-trending">
            <h2 className="explore-section-title"><FiTrendingUp size={20} /> Trending <span className="live-trending-note">Live · refreshes every 30s</span></h2>
            <div className="explore-categories">
              <button className={`explore-category-btn ${trendPeriod === 'hourly' ? 'active' : ''}`} onClick={() => setTrendPeriod('hourly')}>Hourly</button>
              <button className={`explore-category-btn ${trendPeriod === 'daily' ? 'active' : ''}`} onClick={() => setTrendPeriod('daily')}>Daily</button>
            </div>
            {trendingLoading ? <p className="explore-trend-empty">Loading live trends…</p>
              : trendingError ? <p className="explore-trend-empty">{trendingError}</p>
              : trendingItems.length === 0 ? <p className="explore-trend-empty">No hashtags have activity in this time window yet.</p>
              : trendingItems.map((item, index) => (
                <button key={item.id} type="button" className="explore-trend-item" onClick={() => onSearchChange(item.tag)}
                  style={{ width: '100%', border: 0, background: 'transparent', textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit' }}>
                  <span className="explore-trend-rank text-tertiary">{index + 1}</span>
                  <div className="explore-trend-info">
                    <span className="explore-trend-category text-xs text-tertiary">{item.category}</span>
                    <span className="explore-trend-tag font-semibold">{item.tag}</span>
                    <span className="explore-trend-count text-sm text-tertiary">
                      {item.postsCount.toLocaleString()} posts · {item.engagement || 0} engagement
                    </span>
                  </div>
                </button>
              ))}
          </div>

          <div className="explore-users">
            <h2 className="explore-section-title">People to follow</h2>
            {people.length === 0
              ? <p className="explore-trend-empty">No more people to suggest right now.</p>
              : people.map((u) => <UserRow key={u.id} user={u} />)}
          </div>
        </>
      )}
    </div>
  );
}
