import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiClient } from '../api/client';
import PostCard from '../components/Post/PostCard';
import { normalizeTweet } from '../utils/format';
import { FiArrowLeft, FiMessageCircle, FiUserPlus, FiUserCheck } from 'react-icons/fi';
import './Profile.css';

const mapPost = normalizeTweet;

export default function Profile() {
  const { username } = useParams();
  const { user: currentUser, isGuest } = useAuth();
  const navigate = useNavigate();
  const [profile, setProfile] = useState(null);
  const [posts, setPosts] = useState([]);
  const [error, setError] = useState('');
  const [following, setFollowing] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const target = username || currentUser?.username;
      if (!target) {
        if (alive) setError('Please sign in to view this profile.');
        return;
      }
      setProfile(null);
      setPosts([]);
      setError('');
      try {
        const { data } = await apiClient.get(`/profiles/${encodeURIComponent(target)}`);
        if (!alive) return;
        const loadedProfile = data.user || data.profile || null;
        if (!loadedProfile) throw new Error('Profile response was empty.');
        setProfile(loadedProfile);
        setFollowing(!!(loadedProfile.is_following ?? loadedProfile.isFollowing));
        setPosts((data.posts || []).map(mapPost));
      } catch (e) {
        if (!alive) return;
        setError(e.response?.status === 404 ? 'This user does not exist.' : (e.response?.data?.error || 'Could not load profile.'));
      }
    })();
    return () => { alive = false; };
  }, [username, currentUser?.username]);

  const isOwnProfile = String(profile?.id) === String(currentUser?.id);
  const toggleFollow = async () => {
    if (!profile || busy) return;
    setBusy(true);
    try {
      if (following) await apiClient.delete(`/profiles/${profile.id}/follow`);
      else await apiClient.post(`/profiles/${profile.id}/follow`);
      setFollowing(!following);
      setProfile((p) => (p ? { ...p, followers_count: Math.max((p.followers_count ?? 0) + (following ? -1 : 1), 0) } : p));
    } catch (e) {
      setError(e.response?.data?.error || 'Could not update follow status.');
    } finally {
      setBusy(false);
    }
  };

  const displayName = profile?.display_name || profile?.displayName || profile?.username || 'Profile';
  const usernameLabel = profile?.username || '';
  const avatar = profile?.avatar_url || profile?.avatar || `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(usernameLabel)}`;

  return (
    <div className="feed-container page-enter" id="profile-page">
      <div className="page-header">
        <button className="btn-ghost" onClick={() => navigate(-1)} aria-label="Go back"><FiArrowLeft /></button>
        <h1>{displayName}</h1>
      </div>
      {error && <p className="text-danger text-sm" role="alert">{error}</p>}
      {profile && <section className="profile-summary" style={{ padding: '16px 0' }}>
        {(profile.banner_url || profile.banner) && <img src={profile.banner_url || profile.banner} alt="Profile banner" style={{ width: '100%', maxHeight: 180, objectFit: 'cover', borderRadius: 12 }} />}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <img src={avatar} alt={`${displayName}'s avatar`} className="avatar avatar-lg" />
            <div><strong>{displayName}</strong><div className="text-secondary text-sm">@{usernameLabel}</div></div>
          </div>
          {!isOwnProfile && !isGuest && <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/messages?user=${profile.id}`)}><FiMessageCircle /> Message</button>
            <button className="btn btn-primary btn-sm" onClick={toggleFollow} disabled={busy}>{following ? <FiUserCheck /> : <FiUserPlus />}{following ? ' Following' : ' Follow'}</button>
          </div>}
        </div>
        {profile.bio && <p style={{ marginTop: 12 }}>{profile.bio}</p>}
        <p className="text-secondary text-sm" style={{ marginTop: 8 }}>{profile.followers_count ?? 0} followers · {profile.following_count ?? 0} following · {profile.posts_count ?? posts.length} posts</p>
      </section>}
      <div className="tabs"><button className="tab active">Posts</button></div>
      {posts.length ? posts.map((post) => <PostCard key={`${post.id}-${post.createdAt || post.created_at || ''}`} post={post} />) : profile && <div className="empty-state"><div className="empty-state-icon">👤</div><p className="font-semibold">No posts yet</p></div>}
    </div>
  );
}
