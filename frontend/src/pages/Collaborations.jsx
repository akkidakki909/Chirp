import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FiUsers, FiImage, FiBarChart2, FiCheck, FiX } from 'react-icons/fi';
import { apiClient } from '../api/client';
import { useSocketEvent } from '../context/SocketContext';
import { formatWhen } from '../utils/format';
import './Collaborations.css';

// Co-authored posts. A post invite is private (it lives in coauthor_invites) until the invited person accepts;
// accepting publishes it in one database transaction so it shows on both profiles.
export default function Collaborations() {
  const [tab, setTab] = useState('received');
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    try {
      setError('');
      const { data } = await apiClient.get('/coauthors/invites', { params: { box: tab } });
      setItems(data.items || []);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not load invites.');
    } finally {
      setLoading(false);
    }
  }, [tab]);

  useEffect(() => { setLoading(true); load(); }, [load]);
  useSocketEvent('coauthor', () => { load(); });

  const act = async (id, fn) => {
    setBusyId(id);
    setError('');
    try { await fn(); await load(); }
    catch (err) { setError(err.response?.data?.error || 'That did not work. Please try again.'); }
    finally { setBusyId(null); }
  };

  const accept = (id) => act(id, () => apiClient.post(`/coauthors/invites/${id}/accept`));
  const decline = (id) => act(id, () => apiClient.post(`/coauthors/invites/${id}/decline`));
  const cancel = (id) => act(id, () => apiClient.delete(`/coauthors/invites/${id}`));

  return (
    <div className="page-enter collab-page" id="collab-page">
      <div className="page-header"><h1>Co-authored posts</h1></div>
      <div className="tabs">
        <button className={`tab ${tab === 'received' ? 'active' : ''}`} id="collab-tab-received" onClick={() => setTab('received')}>Received</button>
        <button className={`tab ${tab === 'sent' ? 'active' : ''}`} id="collab-tab-sent" onClick={() => setTab('sent')}>Sent</button>
      </div>

      {error && <p role="alert" className="text-danger collab-pad">{error}</p>}
      {loading && <div className="collab-pad text-secondary">Loading…</div>}

      {!loading && items.length === 0 && (
        <div className="empty-state">
          <div className="empty-state-icon"><FiUsers /></div>
          <p className="font-semibold">{tab === 'received' ? 'No invites yet' : 'Nothing sent'}</p>
          <p className="text-sm text-tertiary">
            {tab === 'received' ? 'When someone invites you to co-author a post it will show up here.' : <>Write a post on <Link to="/">Home</Link> and tap the people icon to invite a co-author.</>}
          </p>
        </div>
      )}

      {!loading && items.map((item) => {
        const other = tab === 'received' ? item.author : item.invitee;
        const pending = item.status === 'pending';
        return (
          <article key={item.id} className="collab-item" data-status={item.status}>
            <div className="collab-head">
              <span>{tab === 'received' ? 'From' : 'To'} <Link to={`/profile/${other.username}`}><strong>@{other.username}</strong></Link></span>
              <span className={`collab-badge collab-${item.status}`}>{item.status}</span>
            </div>
            <p className="collab-text">{item.content}</p>
            <div className="collab-meta">
              {item.imageUrls?.length > 0 && <span className="collab-chip"><FiImage size={12} /> {item.imageUrls.length}</span>}
              {item.poll && <span className="collab-chip"><FiBarChart2 size={12} /> poll</span>}
              <span className="collab-chip">{item.intent}</span>
              {pending && <span className="collab-chip">expires {formatWhen(item.expiresAt)}</span>}
            </div>
            {pending && tab === 'received' && (
              <div className="collab-actions">
                <button className="btn btn-primary btn-sm" disabled={busyId === item.id} onClick={() => accept(item.id)}><FiCheck size={13} /> Accept &amp; publish</button>
                <button className="btn btn-secondary btn-sm" disabled={busyId === item.id} onClick={() => decline(item.id)}><FiX size={13} /> Decline</button>
              </div>
            )}
            {pending && tab === 'sent' && (
              <div className="collab-actions">
                <button className="btn btn-secondary btn-sm" disabled={busyId === item.id} onClick={() => cancel(item.id)}>Withdraw invite</button>
              </div>
            )}
            {item.status === 'accepted' && item.publishedTweetId && <Link to={`/post/${item.publishedTweetId}`} className="collab-link">View post</Link>}
            {item.status === 'failed' && <p className="text-danger text-sm">{item.error || 'Publishing failed.'}</p>}
          </article>
        );
      })}
    </div>
  );
}
