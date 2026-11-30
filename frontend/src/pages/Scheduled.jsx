import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FiClock, FiImage, FiBarChart2, FiSend, FiTrash2, FiEdit2 } from 'react-icons/fi';
import { apiClient } from '../api/client';
import { useSocketEvent } from '../context/SocketContext';
import { formatWhen, toLocalInputValue, fromLocalInput, minScheduleValue } from '../utils/format';
import './Scheduled.css';

export default function Scheduled() {
  const [pending, setPending] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [editValue, setEditValue] = useState('');
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    try {
      setError('');
      const [p, h] = await Promise.all([
        apiClient.get('/scheduled'),
        apiClient.get('/scheduled', { params: { status: 'history' } }),
      ]);
      setPending(p.data.items || []);
      setHistory(h.data.items || []);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not load scheduled posts.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // The server worker tells us when one of my posts went live (or failed).
  useSocketEvent('scheduled', () => { load(); });

  const run = async (id, fn) => {
    setBusyId(id);
    setError('');
    try { await fn(); await load(); }
    catch (err) { setError(err.response?.data?.error || 'That did not work. Please try again.'); }
    finally { setBusyId(null); }
  };

  const cancel = (id) => run(id, () => apiClient.delete(`/scheduled/${id}`));
  const publishNow = (id) => run(id, () => apiClient.post(`/scheduled/${id}/publish-now`));
  const saveTime = (id) => run(id, async () => {
    await apiClient.patch(`/scheduled/${id}`, { scheduledFor: fromLocalInput(editValue) });
    setEditingId(null);
  });

  return (
    <div className="page-enter sched-page" id="scheduled-page">
      <div className="page-header"><h1>Scheduled posts</h1></div>

      {error && <p role="alert" className="text-danger sched-pad">{error}</p>}
      {loading && <div className="sched-pad text-secondary">Loading…</div>}

      {!loading && (
        <>
          <section className="sched-section">
            <h2 className="sched-h">Waiting to be published</h2>
            {pending.length === 0 && (
              <div className="empty-state">
                <div className="empty-state-icon"><FiClock /></div>
                <p className="font-semibold">Nothing scheduled</p>
                <p className="text-sm text-tertiary">
                  Write a post on <Link to="/">Home</Link> and tap the clock icon to pick a time.
                </p>
              </div>
            )}
            {pending.map((item) => (
              <article key={item.id} className="sched-item" data-status={item.status}>
                <div className="sched-when"><FiClock size={14} /> {formatWhen(item.scheduledFor)}
                  {item.status === 'publishing' && <span className="sched-chip">publishing…</span>}
                </div>
                <p className="sched-text">{item.content}</p>
                <div className="sched-meta">
                  {item.imageUrls?.length > 0 && <span className="sched-chip"><FiImage size={12} /> {item.imageUrls.length}</span>}
                  {item.poll && <span className="sched-chip"><FiBarChart2 size={12} /> poll · {item.poll.options?.length} options</span>}
                  <span className="sched-chip">{item.intent}</span>
                </div>

                {editingId === item.id ? (
                  <div className="sched-edit">
                    <input
                      type="datetime-local" value={editValue} min={minScheduleValue()}
                      onChange={(e) => setEditValue(e.target.value)}
                    />
                    <button className="btn btn-primary btn-sm" disabled={!editValue || busyId === item.id} onClick={() => saveTime(item.id)}>Save</button>
                    <button className="btn btn-secondary btn-sm" onClick={() => setEditingId(null)}>Close</button>
                  </div>
                ) : (
                  <div className="sched-actions">
                    <button className="btn btn-secondary btn-sm" disabled={busyId === item.id || item.status !== 'pending'}
                      onClick={() => { setEditingId(item.id); setEditValue(toLocalInputValue(item.scheduledFor)); }}>
                      <FiEdit2 size={13} /> Change time
                    </button>
                    <button className="btn btn-secondary btn-sm" disabled={busyId === item.id || item.status !== 'pending'} onClick={() => publishNow(item.id)}>
                      <FiSend size={13} /> Publish now
                    </button>
                    <button className="btn btn-secondary btn-sm sched-danger" disabled={busyId === item.id || item.status !== 'pending'} onClick={() => cancel(item.id)}>
                      <FiTrash2 size={13} /> Cancel
                    </button>
                  </div>
                )}
              </article>
            ))}
          </section>

          {history.length > 0 && (
            <section className="sched-section">
              <h2 className="sched-h">Recent</h2>
              {history.map((item) => (
                <article key={item.id} className="sched-item sched-done" data-status={item.status}>
                  <div className="sched-when">
                    <span className={`sched-badge sched-${item.status}`}>{item.status}</span>
                    {item.status === 'published' ? formatWhen(item.publishedAt) : formatWhen(item.scheduledFor)}
                  </div>
                  <p className="sched-text">{item.content}</p>
                  {item.status === 'published' && item.publishedTweetId && (
                    <Link to={`/post/${item.publishedTweetId}`} className="sched-link">View post</Link>
                  )}
                  {item.status === 'failed' && <p className="text-danger text-sm">{item.error || 'Publishing failed.'}</p>}
                </article>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}
