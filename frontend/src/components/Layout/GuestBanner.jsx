import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

// Shown on every page while browsing as a guest.
export default function GuestBanner() {
  const { isGuest, logout } = useAuth();
  const navigate = useNavigate();
  if (!isGuest) return null;
  const signUp = () => { logout(); navigate('/register', { replace: true }); };
  return (
    <div className="guest-banner" role="status">
      <span>You are browsing as a <strong>guest</strong> (read-only). </span>
      <button type="button" className="guest-banner-link" onClick={signUp}>Create a free account</button>
      <span> to post, like, react, follow and message, or </span>
      <Link to="/login" onClick={logout} className="guest-banner-link">log in</Link>.
    </div>
  );
}
