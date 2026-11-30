import { useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { apiClient } from '../../api/client';
import './PollComponent.css';

export default function PollComponent({ poll }) {
  const [hasVoted, setHasVoted] = useState(poll.hasVoted);
  const [votedOptionId, setVotedOptionId] = useState(poll.votedOptionId);
  const [options, setOptions] = useState(poll.options);
  const [totalVotes, setTotalVotes] = useState(poll.totalVotes);

  const timeLeft = formatDistanceToNow(new Date(poll.endsAt));
  const isExpired = new Date(poll.endsAt) < new Date();

  const [error, setError] = useState('');

  // The vote is stored in PostgreSQL: one vote per user per poll is enforced by the table's
  // primary key and a closed poll is refused by a trigger. The server returns the fresh counts.
  const handleVote = async (optionId) => {
    if (hasVoted || isExpired) return;
    setError('');
    try {
      const { data } = await apiClient.post(`/polls/${poll.id}/vote`, { optionId });
      setVotedOptionId(data.poll.votedOptionId);
      setHasVoted(true);
      setOptions(data.poll.options);
      setTotalVotes(data.poll.totalVotes);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not record your vote.');
      if (err.response?.status === 409) setHasVoted(true);
    }
  };

  const showResults = hasVoted || isExpired;

  return (
    <div className="poll-component" onClick={(e) => e.stopPropagation()}>
      <div className="poll-options">
        {options.map((option) => {
          const percentage = totalVotes > 0 ? Math.round((option.votes / totalVotes) * 100) : 0;
          const isSelected = votedOptionId === option.id;
          const isWinning = showResults && option.votes === Math.max(...options.map((o) => o.votes));

          return (
            <button
              key={option.id}
              className={`poll-option ${showResults ? 'voted' : ''} ${isSelected ? 'selected' : ''} ${isWinning ? 'winning' : ''}`}
              onClick={() => handleVote(option.id)}
              disabled={hasVoted || isExpired}
            >
              {showResults && (
                <div className="poll-bar" style={{ width: `${percentage}%` }} />
              )}
              <span className="poll-option-text">{option.text}</span>
              {showResults && (
                <span className="poll-percentage font-semibold">{percentage}%</span>
              )}
            </button>
          );
        })}
      </div>
      {error && <p className="text-danger text-sm">{error}</p>}
      <div className="poll-footer text-sm text-tertiary">
        <span>{totalVotes.toLocaleString()} votes</span>
        <span>·</span>
        <span>{isExpired ? 'Final results' : `${timeLeft} left`}</span>
      </div>
    </div>
  );
}
