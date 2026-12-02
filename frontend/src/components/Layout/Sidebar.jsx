import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import {
  FiHome, FiSearch, FiBell, FiMail, FiBookmark,
  FiUser, FiFeather, FiSun, FiMoon, FiMoreHorizontal, FiLogOut, FiBarChart2, FiShield, FiClock, FiUsers
} from 'react-icons/fi';
import { useState, useEffect, useCallback } from 'react';
import { useSocketEvent } from '../../context/SocketContext';
import { apiClient } from '../../api/client';
import './Sidebar.css';

const navItems = [
  { path: '/', icon: FiHome, label: 'Home' },
  { path: '/explore', icon: FiSearch, label: 'Explore' },
  { path: '/notifications', icon: FiBell, label: 'Notifications' },
  { path: '/messages', icon: FiMail, label: 'Messages' },
  { path: '/bookmarks', icon: FiBookmark, label: 'Bookmarks' },
  { path: '/scheduled', icon: FiClock, label: 'Scheduled' },
  { path: '/collaborations', icon: FiUsers, label: 'Co-authored' },
  { path: '/analytics', icon: FiBarChart2, label: 'Analytics' },
  { path: '/profile', icon: FiUser, label: 'Profile' },
];

const adminItem = { path: '/admin', icon: FiShield, label: 'Admin' };

export default function Sidebar() {
  const { user, logout, isGuest } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [counts, setCounts] = useState({ notifications: 0, messages: 0, invites: 0 });
  const loadCounts = useCallback(async () => {
    if (isGuest) return; // guests have no private areas to count
    try {
      const [n, m, c] = await Promise.all([
        apiClient.get('/notifications/unread-count'),
        apiClient.get('/messages/unread-count'),
        apiClient.get('/coauthors/pending-count').catch(() => ({ data: { count: 0 } })),
      ]);
      setCounts({ notifications: n.data.count || 0, messages: m.data.count || 0, invites: c.data.count || 0 });
    } catch (e) {
      console.warn('Could not refresh sidebar counts', e.message);
    }
  }, [isGuest]);

  // Sockets give instant updates; the slow poll + focus refresh is only a safety net.
  useEffect(() => {
    loadCounts();
    const timer = setInterval(loadCounts, 60000);
    window.addEventListener('focus', loadCounts);
    return () => { clearInterval(timer); window.removeEventListener('focus', loadCounts); };
  }, [loadCounts]);
  useSocketEvent('notification', loadCounts);
  useSocketEvent('message', loadCounts);
  useSocketEvent('coauthor', loadCounts);

  const isStaff = user?.role === 'admin' || user?.role === 'moderator';
  // Guests only get the read-only pages
  const GUEST_PATHS = ['/', '/explore', '/analytics', '/profile'];
  const memberItems = isStaff ? [...navItems, adminItem] : navItems;
  const items = isGuest ? navItems.filter((i) => GUEST_PATHS.includes(i.path) && i.path !== '/profile') : memberItems;

  const handleLogout = () => {
    setShowUserMenu(false);
    logout();
    navigate(isGuest ? '/register' : '/login', { replace: true });
  };

  return (
    <aside className="sidebar" id="main-sidebar">
      <div className="sidebar-inner">
        {/* Logo */}
        <div className="sidebar-logo" onClick={() => navigate('/')}>
          <span className="logo-icon">🐦</span>
          <span className="logo-text font-heading">Chirp</span>
        </div>

        {/* Navigation */}
        <nav className="sidebar-nav">
          {items.map((item) => (
            <NavLink
              key={item.path}
              to={item.path}
              className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
              id={`nav-${item.label.toLowerCase()}`}
            >
              <span className="nav-icon-wrapper">
                <item.icon className="nav-icon" />
                {((item.label === 'Notifications' && counts.notifications) || (item.label === 'Messages' && counts.messages) || (item.label === 'Co-authored' && counts.invites)) > 0 && <span className="nav-badge">{item.label === 'Notifications' ? counts.notifications : item.label === 'Messages' ? counts.messages : counts.invites}</span>}
              </span>
              <span className="nav-label">{item.label}</span>
            </NavLink>
          ))}

          {/* Theme toggle */}
          <button className="nav-item theme-toggle" onClick={toggleTheme} id="theme-toggle">
            <span className="nav-icon-wrapper">
              {theme === 'light' ? <FiMoon className="nav-icon" /> : <FiSun className="nav-icon" />}
            </span>
            <span className="nav-label">{theme === 'light' ? 'Dark Mode' : 'Light Mode'}</span>
          </button>
        </nav>

        {/* Post Button */}
        <button className="compose-btn btn btn-primary btn-lg btn-full" onClick={() => (isGuest ? handleLogout() : navigate('/'))} id="compose-btn">
          <FiFeather className="compose-icon-mobile" />
          <span className="compose-text">{isGuest ? 'Sign up' : 'Post'}</span>
        </button>

        {/* User Card */}
        <div className="sidebar-user" onClick={() => setShowUserMenu(!showUserMenu)} id="sidebar-user">
          <img src={user?.avatar} alt={user?.displayName} className="avatar avatar-md" />
          <div className="sidebar-user-info">
            <span className="sidebar-user-name font-semibold truncate">{user?.displayName}</span>
            <span className="sidebar-user-handle text-secondary truncate">{user?.handle}</span>
          </div>
          <FiMoreHorizontal className="sidebar-user-more" />

          {showUserMenu && (
            <div className="user-menu animate-slide-up" id="user-menu">
              <button className="user-menu-item" onClick={() => navigate('/profile')}>
                <FiUser /> View Profile
              </button>
              <button className="user-menu-item text-danger" onClick={handleLogout}>
                <FiLogOut /> Log out
              </button>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
