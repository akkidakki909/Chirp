import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../api/client';

// Admin > Bot flags: accounts that posted more than 10 times in 5 minutes (flagged by a database trigger).
export default function BotFlags({ onCount }) {
  const [status, setStatus] = useState('open');
  const [items, setItems] = useState([]);
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    try {
      setError('');
      const { data } = await apiClient.get('/admin/bot-flags', { params: { status } });
      setItems(data.items || []);
      setAvailable(data.available !== false);
      onCount?.(data.openCount || 0);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not load bot flags.');
    } finally {
      setLoading(false);
    }
  }, [status, onCount]);

  useEffect(() => { setLoading(true); load(); }, [load]);

  const review = async (id, next) => {
    setBusyId(id);
    setError('');
    try { await apiClient.patch(`/admin/bot-flags/${id}`, { status: next }); await load(); }
    catch (err) { setError(err.response?.data?.error || 'That did not work. Please try again.'); }
    finally { setBusyId(null); }
  };

  if (!available) return <p className="text-secondary" style={{ padding: 16 }}>Bot detection is not set up yet. Run <code>npm run migrate:sync</code> in the backend folder.</p>;

  return (
    <div id="bot-flags">
      <p className="text-secondary text-sm" style={{ padding: '8px 0' }}>
        Accounts that posted more than 10 times within 5 minutes. A flag only marks the account for review; it does not block it.
      </p>
      <div style={{ margin: '8px 0 16px', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {['open', 'confirmed', 'dismissed'].map((s) => (
          <button key={s} type="button" className={`tab ${status === s ? 'active' : ''}`} onClick={() => setStatus(s)}>
            {s[0].toUpperCase() + s.slice(1)}
          </button>
        ))}
      </div>
      {error && <p role="alert" className="text-danger">{error}</p>}
      {loading ? <p className="text-secondary">Loading…</p> : items.length === 0 ? (
        <p className="text-secondary" style={{ padding: 16 }}>No {status} bot flags.</p>
      ) : items.map((f) => (
        <article key={f.id} className="post-card post-border" style={{ display: 'block', padding: 16, marginBottom: 12 }} data-status={f.status}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <strong>@{f.username}{f.disabled ? ' (disabled)' : ''}</strong>
            <span className="text-sm"><strong>{f.postCount}</strong> posts in 5 minutes</span>
          </div>
          <p className="text-secondary text-sm" style={{ marginTop: 6 }}>
            Flagged {new Date(f.createdAt).toLocaleString()}
            {f.reviewedBy ? ` · reviewed by @${f.reviewedBy}` : ''}
          </p>
          {f.sample?.length > 0 && (
            <ul className="text-sm text-secondary" style={{ margin: '8px 0 0 18px' }}>
              {f.sample.map((t, i) => <li key={i}>{t}</li>)}
            </ul>
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            {f.status === 'open' ? (
              <>
                <button className="btn btn-primary btn-sm" disabled={busyId === f.id} onClick={() => review(f.id, 'confirmed')}>Confirm bot</button>
                <button className="btn btn-secondary btn-sm" disabled={busyId === f.id} onClick={() => review(f.id, 'dismissed')}>Dismiss</button>
              </>
            ) : (
              <button className="btn btn-secondary btn-sm" disabled={busyId === f.id} onClick={() => review(f.id, 'open')}>Re-open</button>
            )}
          </div>
        </article>
      ))}
    </div>
  );
}
