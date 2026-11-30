import { FiSearch } from 'react-icons/fi';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiClient } from '../../api/client';
import FollowButton from '../Social/FollowButton';
import './RightPanel.css';

export default function RightPanel() {
  const [searchQuery, setSearchQuery] = useState('');
  const [trending, setTrending] = useState([]);
  const [suggested, setSuggested] = useState([]);
  const navigate = useNavigate();

  // Real data: hashtags from PostgreSQL (cached 30 s in Redis) and users the viewer does not follow yet.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const hourly = await apiClient.get('/trending', { params: { period: 'hourly' } });
        let items = hourly.data.items || [];
        if (!items.length) {
          const daily = await apiClient.get('/trending', { params: { period: 'daily' } });
          items = daily.data.items || [];
        }
        if (alive) setTrending(items.slice(0, 5));
      } catch (error) {
        console.warn('Trending unavailable:', error.message);
      }
      try {
        const { data } = await apiClient.get('/profiles/suggestions', { params: { limit: 3 } });
        if (alive) setSuggested(data.users || []);
      } catch (error) {
        console.warn('Suggestions unavailable:', error.message);
      }
    })();
    return () => { alive = false; };
  }, []);

  const openProfile = (user) => navigate(`/profile/${encodeURIComponent(user.username)}`);
  const search = (query) => navigate(`/explore?q=${encodeURIComponent(query)}`);

  return (
    <aside className="right-panel" id="right-panel">
      <form
        className="rp-search-wrapper"
        onSubmit={(event) => {
          event.preventDefault();
          if (searchQuery.trim()) search(searchQuery.trim());
        }}
      >
        <FiSearch className="rp-search-icon" />
        <input
          type="text"
          placeholder="Search Chirp"
          className="search-input"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          id="search-input"
        />
      </form>

      <div className="rp-card">
        <h2 className="rp-card-title font-heading">Trending</h2>
        {trending.length === 0 && (
          <p className="text-sm text-tertiary" style={{ padding: '8px 16px' }}>
            No hashtags yet. Post something with a #hashtag!
          </p>
        )}
        {trending.map((item) => (
          <button
            key={item.id}
            type="button"
            className="rp-trending-item"
            onClick={() => search(item.tag)}
            style={{ width: '100%', border: 0, textAlign: 'left', cursor: 'pointer', background: 'transparent', font: 'inherit' }}
          >
            <span className="rp-trending-category text-sm text-tertiary">{item.category}</span>
            <span className="rp-trending-tag font-semibold">{item.tag}</span>
            <span className="rp-trending-count text-sm text-tertiary">
              {item.postsCount.toLocaleString()} posts
            </span>
          </button>
        ))}
        <button type="button" className="rp-show-more" onClick={() => navigate('/explore')}>
          Show more
        </button>
      </div>

      <div className="rp-card">
        <h2 className="rp-card-title font-heading">Who to follow</h2>
        {suggested.length === 0 && (
          <p className="text-sm text-tertiary" style={{ padding: '8px 16px' }}>
            You follow everyone here. Invite a friend to join Chirp!
          </p>
        )}
        {suggested.map((user) => (
          <div key={user.id} className="rp-user-item">
            <button
              type="button"
              onClick={() => openProfile(user)}
              aria-label={`Open ${user.displayName}'s profile`}
              style={{ display: 'flex', alignItems: 'center', flexShrink: 0, padding: 0, border: 0, background: 'transparent', cursor: 'pointer' }}
            >
              <img src={user.avatar} alt={user.displayName} className="avatar avatar-md" />
            </button>

            <div className="rp-user-info">
              <button
                type="button"
                className="rp-user-name font-semibold truncate"
                onClick={() => openProfile(user)}
                style={{ cursor: 'pointer', background: 'none', border: 0, padding: 0, textAlign: 'left', color: 'inherit' }}
              >
                {user.displayName}
              </button>
              <button
                type="button"
                className="rp-user-handle text-sm text-secondary truncate"
                onClick={() => openProfile(user)}
                style={{ cursor: 'pointer', background: 'none', border: 0, padding: 0, textAlign: 'left' }}
              >
                {user.handle}
              </button>
            </div>

            <FollowButton userId={user.id} />
          </div>
        ))}
        <button type="button" className="rp-show-more" onClick={() => navigate('/explore')}>
          Show more
        </button>
      </div>

      <div className="rp-footer text-xs text-tertiary">
        <span>Terms of Service</span>
        <span>Privacy Policy</span>
        <span>Cookie Policy</span>
        <span>Accessibility</span>
        <span>© 2026 Chirp, Inc.</span>
      </div>
    </aside>
  );
}
