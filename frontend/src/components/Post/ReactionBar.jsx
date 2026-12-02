import { useState } from 'react';
import { apiClient } from '../../api/client';

export const REACTION_EMOJIS = ['😂', '😮', '😢', '😡', '👏', '🔥'];

// Emoji reactions, in addition to the like button. One reaction per person per post (tap another to switch,
// tap yours again to remove). Counts come from a GROUP BY in PostgreSQL; the UI updates first and rolls back on error.
export default function ReactionBar({ post, disabled = false, onBlocked }) {
  const [counts, setCounts] = useState(post.reactions || {});
  const [mine, setMine] = useState(post.myReaction || null);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);

  const total = Object.values(counts).reduce((n, v) => n + v, 0);
  const shown = Object.entries(counts).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);

  const choose = async (emoji) => {
    setPicker(false);
    if (disabled) { onBlocked?.(); return; }
    if (busy) return;
    const before = { counts, mine };
    const removing = mine === emoji;
    const next = { ...counts };
    if (mine) next[mine] = Math.max((next[mine] || 1) - 1, 0);
    if (!removing) next[emoji] = (next[emoji] || 0) + 1;
    setCounts(next);
    setMine(removing ? null : emoji);
    setBusy(true);
    try {
      const { data } = removing
        ? await apiClient.delete(`/reactions/${post.id}`)
        : await apiClient.put(`/reactions/${post.id}`, { emoji });
      setCounts(data.reactions || {});
      setMine(data.myReaction || null);
    } catch (error) {
      setCounts(before.counts);
      setMine(before.mine);
      console.error('Reaction failed:', error.response?.data || error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="reaction-bar" onClick={(e) => e.stopPropagation()}>
      {shown.map(([emoji, n]) => (
        <button
          key={emoji}
          type="button"
          className={`reaction-chip ${mine === emoji ? 'mine' : ''}`}
          onClick={() => choose(emoji)}
          aria-pressed={mine === emoji}
          title={mine === emoji ? 'Remove your reaction' : 'React with this'}
        >
          <span>{emoji}</span><span className="reaction-n">{n}</span>
        </button>
      ))}
      <div className="reaction-add-wrap">
        <button
          type="button"
          className="reaction-chip reaction-add"
          onClick={() => (disabled ? onBlocked?.() : setPicker((v) => !v))}
          aria-label="Add a reaction"
          aria-expanded={picker}
          title={disabled ? 'Sign up to react' : 'Add a reaction'}
        >
          {mine && total ? mine : '☺'}<span aria-hidden="true">+</span>
        </button>
        {picker && (
          <div className="reaction-picker" role="menu">
            {REACTION_EMOJIS.map((emoji) => (
              <button key={emoji} type="button" role="menuitem" className={mine === emoji ? 'mine' : ''} onClick={() => choose(emoji)}>
                {emoji}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
