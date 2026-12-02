
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import Layout from './components/Layout/Layout';
import HomeFeed from './pages/HomeFeed';
import Explore from './pages/Explore';
import Notifications from './pages/Notifications';
import Messages from './pages/Messages';
import Bookmarks from './pages/Bookmarks';
import Profile from './pages/Profile';
import PostDetail from './pages/PostDetail';
import AdminPanel from './pages/AdminPanel';
import Analytics from './pages/Analytics';
import Scheduled from './pages/Scheduled';
import Collaborations from './pages/Collaborations';
import Login from './pages/Login.jsx';
import './App.css';

function ProtectedLayout() {
  const { loading, isAuthenticated } = useAuth();

  if (loading) return <div style={{ padding: 32, textAlign: 'center' }}>Checking your session…</div>;
  if (!isAuthenticated) return <Navigate to="/login" replace />;

  return <Layout />;
}

function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Login mode="register" />} />

      <Route element={<ProtectedLayout />}>
        <Route path="/" element={<HomeFeed />} />
        <Route path="/admin" element={<AdminPanel />} />
        <Route path="/analytics" element={<Analytics />} />
        <Route path="/scheduled" element={<Scheduled />} />
        <Route path="/collaborations" element={<Collaborations />} />
        <Route path="/explore" element={<Explore />} />
        <Route path="/notifications" element={<Notifications />} />
        <Route path="/messages" element={<Messages />} />
        <Route path="/bookmarks" element={<Bookmarks />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/profile/:username" element={<Profile />} />
        <Route path="/post/:id" element={<PostDetail />} />
      </Route>
    </Routes>
  );
}

export default App;
