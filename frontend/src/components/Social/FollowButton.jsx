import { useState } from 'react';
import { apiClient } from '../../api/client';
import { useAuth } from '../../context/AuthContext';

// Follow / unfollow a user. Every click is one INSERT or DELETE on the `follows` table; database
// triggers then keep both users' counters and the fan-out feed in step.
export default function FollowButton({ userId, initialFollowing = false, size = 'sm', onChange }) {
  const [following, setFollowing] = useState(initialFollowing);
  const { isGuest } = useAuth();
  const [busy, setBusy] = useState(false);
  if (isGuest) return null; // guests cannot follow

  const toggle = async (event) => {
    event.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      if (following) await apiClient.delete(`/profiles/${userId}/follow`);
      else await apiClient.post(`/profiles/${userId}/follow`);
      setFollowing(!following);
      onChange?.(!following);
    } catch (error) {
      console.error('Follow update failed:', error.response?.data || error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={`btn ${following ? 'btn-secondary' : 'btn-primary'} btn-${size}`}
      onClick={toggle}
      disabled={busy}
    >
      {following ? 'Following' : 'Follow'}
    </button>
  );
}
