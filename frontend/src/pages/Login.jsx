import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

const fieldStyle = { display: 'block', width: '100%', marginTop: 6, padding: 12 };

// One component for both screens: /login and /register
export default function Login({ mode = 'login' }) {
  const { login, register, loginAsGuest, isAuthenticated, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const isRegister = mode === 'register';

  const [form, setForm] = useState({ username: '', displayName: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (loading) return <p style={{ padding: 24 }}>Checking session…</p>;
  if (isAuthenticated) return <Navigate to="/" replace />;

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const continueAsGuest = async () => {
    setError('');
    setSubmitting(true);
    try {
      await loginAsGuest();
      navigate('/', { replace: true });
    } catch (err) {
      setError(err.response?.data?.error || 'Could not start a guest session.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      if (isRegister) {
        await register({
          username: form.username.trim(),
          displayName: form.displayName.trim(),
          email: form.email.trim(),
          password: form.password,
        });
      } else {
        await login(form.email.trim(), form.password);
      }
      navigate(location.state?.from || '/', { replace: true });
    } catch (err) {
      setError(err.response?.data?.error || (isRegister ? 'Sign up failed. Please try again.' : 'Login failed. Please try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main style={{ maxWidth: 420, margin: '64px auto', padding: 24 }}>
      <h1 className="font-heading">{isRegister ? 'Join Chirp' : 'Welcome back to Chirp'}</h1>
      <p className="text-secondary">{isRegister ? 'Create your account.' : 'Log in to continue.'}</p>

      <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 16, marginTop: 24 }}>
        {isRegister && (
          <>
            <label>
              Username
              <input
                value={form.username}
                onChange={set('username')}
                autoComplete="username"
                required
                minLength={3}
                maxLength={20}
                pattern="[A-Za-z0-9_]{3,20}"
                title="3-20 characters: letters, numbers or underscore"
                style={fieldStyle}
              />
            </label>
            <label>
              Display name
              <input value={form.displayName} onChange={set('displayName')} required maxLength={50} style={fieldStyle} />
            </label>
          </>
        )}

        <label>
          Email
          <input
            type="email"
            value={form.email}
            onChange={set('email')}
            autoComplete={isRegister ? 'email' : 'username'}
            required
            style={fieldStyle}
          />
        </label>

        <label>
          Password
          <input
            type="password"
            value={form.password}
            onChange={set('password')}
            autoComplete={isRegister ? 'new-password' : 'current-password'}
            required
            minLength={isRegister ? 8 : undefined}
            style={fieldStyle}
          />
          {isRegister && <span className="text-xs text-tertiary">At least 8 characters.</span>}
        </label>

        {error && <p role="alert" className="text-danger">{error}</p>}

        <button className="btn btn-primary btn-full" type="submit" disabled={submitting}>
          {submitting ? (isRegister ? 'Creating account…' : 'Logging in…') : (isRegister ? 'Sign up' : 'Log in')}
        </button>
      </form>

      {!isRegister && (
        <div style={{ marginTop: 16 }}>
          <button type="button" className="btn btn-secondary btn-full" id="guest-login" onClick={continueAsGuest} disabled={submitting}>
            Continue as guest
          </button>
          <p className="text-xs text-tertiary" style={{ marginTop: 6 }}>
            Browse posts, profiles and trends without an account. Guests cannot post, like, react, follow or message.
          </p>
        </div>
      )}

      <p className="text-secondary text-sm" style={{ marginTop: 20 }}>
        {isRegister
          ? <>Already have an account? <Link to="/login">Log in</Link></>
          : <>New to Chirp? <Link to="/register">Create an account</Link></>}
      </p>
    </main>
  );
}
