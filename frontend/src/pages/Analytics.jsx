import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { apiClient } from '../api/client';
import './Analytics.css';

const TILES = [
  ['users', 'Users'],
  ['posts', 'Posts'],
  ['replies', 'Replies'],
  ['likes', 'Likes'],
  ['follows', 'Follows'],
  ['feed_entries', 'Fan-out rows'],
];

const short = (text, n = 70) => (text.length > n ? `${text.slice(0, n)}…` : text);

function Section({ title, hint, children, error }) {
  return (
    <section className="an-card">
      <h2 className="an-title font-heading">{title}</h2>
      {hint && <p className="an-hint text-sm text-tertiary">{hint}</p>}
      {error ? <p role="alert" className="text-danger text-sm">{error}</p> : children}
    </section>
  );
}


const MOOD_COLORS = { Positive: '#1a9a5b', Negative: '#d93a3a', Mixed: '#c98a00', Neutral: '#8a94a6' };
const signedNum = (n) => (n > 0 ? `+${n}` : String(n));

// Mood analytics: every number comes from SQL over the tweets table (GROUP BY, FILTER, window functions, RANK).
function MoodSection() {
  const [state, setState] = useState({ loading: true, error: '', overview: null, trend: null, tags: null, authors: null });

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [o, t, h, a] = await Promise.all([
          apiClient.get('/analytics/sentiment/overview'),
          apiClient.get('/analytics/sentiment/trend', { params: { days: 14 } }),
          apiClient.get('/analytics/sentiment/hashtags'),
          apiClient.get('/analytics/sentiment/authors'),
        ]);
        if (alive) setState({ loading: false, error: '', overview: o.data, trend: t.data.days, tags: h.data.hashtags, authors: a.data.authors });
      } catch (err) {
        if (alive) setState((prev) => ({ ...prev, loading: false, error: err.response?.data?.error || 'Could not load mood analytics.' }));
      }
    })();
    return () => { alive = false; };
  }, []);

  const { loading, error, overview, trend, tags, authors } = state;
  if (loading) return <Section title="Mood of Chirp"><p className="text-secondary">Loading…</p></Section>;
  if (error) return <Section title="Mood of Chirp" error={error} />;

  const total = Math.max(1, overview.total);
  const width = 560; const height = 120;
  const pts = trend || [];
  const x = (i) => (pts.length <= 1 ? width / 2 : 20 + (i * (width - 40)) / (pts.length - 1));
  const y = (v) => 10 + ((100 - v) / 200) * (height - 20); // -100..+100 -> bottom..top
  const line = (key) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ');

  return (
    <Section
      title="Mood of Chirp"
      hint={`Sentiment of the last ${overview.days} days. Scores run from -100 (very negative) to +100 (very positive).`}
    >
      <div className="an-tiles">
        <div className="an-tile"><span className="an-tile-value">{signedNum(overview.overallScore)}</span><span className="an-tile-label text-sm text-tertiary">Overall mood</span></div>
        <div className="an-tile"><span className="an-tile-value">{overview.total}</span><span className="an-tile-label text-sm text-tertiary">Posts analysed</span></div>
        <div className="an-tile"><span className="an-tile-value">{overview.mine ? signedNum(overview.mine.avg_score ?? 0) : '–'}</span><span className="an-tile-label text-sm text-tertiary">Your mood ({overview.mine?.posts ?? 0} posts)</span></div>
      </div>

      <h3 className="an-sub">How posts split</h3>
      <div className="mood-bar" role="img" aria-label="Share of positive, negative, neutral and mixed posts">
        {overview.distribution.map((d) => (
          <span key={d.sentiment} style={{ width: `${(d.posts / total) * 100}%`, background: MOOD_COLORS[d.sentiment] }}
            title={`${d.sentiment}: ${d.posts} posts, average ${signedNum(d.avg_score)}`} />
        ))}
      </div>
      <p className="an-hint text-xs text-tertiary">
        {overview.distribution.map((d) => `${d.sentiment} ${Math.round((d.posts / total) * 100)}%`).join(' · ')}
        {overview.emotions.length > 0 && <> &nbsp;|&nbsp; Emotions: {overview.emotions.map((e) => `${e.emotion} ${e.posts}`).join(', ')}</>}
        {overview.languages.some((l) => l.language !== 'en') && <> &nbsp;|&nbsp; Hinglish detected in {overview.languages.filter((l) => l.language !== 'en').reduce((n, l) => n + l.posts, 0)} posts</>}
      </p>

      <h3 className="an-sub">Mood per day (line = 3-day moving average, SQL window function)</h3>
      {pts.length === 0 ? <p className="text-sm text-tertiary">No analysed posts in this period yet. Run <code>npm run reanalyze</code> for older posts.</p> : (
        <svg viewBox={`0 0 ${width} ${height + 22}`} className="an-chart" role="img" aria-label="Average mood per day">
          <line x1="20" x2={width - 20} y1={y(0)} y2={y(0)} stroke="var(--border-color)" strokeDasharray="4 4" />
          <path d={line('avg_score')} fill="none" stroke="var(--text-tertiary)" strokeWidth="1.5" strokeDasharray="2 3" />
          <path d={line('moving_avg_3d')} fill="none" stroke="var(--color-primary)" strokeWidth="2.5" />
          {pts.map((p, i) => (
            <g key={p.day}>
              <circle cx={x(i)} cy={y(p.moving_avg_3d)} r="3.5" fill="var(--color-primary)"><title>{`${p.day}: average ${signedNum(p.avg_score)}, ${p.posts} posts`}</title></circle>
              <text x={x(i)} y={height + 16} textAnchor="middle" fontSize="10" fill="var(--text-tertiary)">{p.day.slice(5)}</text>
            </g>
          ))}
        </svg>
      )}

      <div className="mood-two">
        <div>
          <h3 className="an-sub">Hashtag moods</h3>
          {tags.length === 0 ? <p className="text-sm text-tertiary">No hashtags yet.</p> : (
            <table className="an-table"><thead><tr><th>Tag</th><th>Posts</th><th>Mood</th></tr></thead><tbody>
              {tags.slice(0, 8).map((t) => (
                <tr key={t.tag}><td>#{t.tag}</td><td>{t.posts}</td>
                  <td style={{ color: t.avg_score > 15 ? MOOD_COLORS.Positive : t.avg_score < -15 ? MOOD_COLORS.Negative : 'inherit' }}>{signedNum(t.avg_score)}</td></tr>
              ))}
            </tbody></table>
          )}
        </div>
        <div>
          <h3 className="an-sub">Happiest authors</h3>
          {authors.length === 0 ? <p className="text-sm text-tertiary">Needs authors with 2+ posts.</p> : (
            <table className="an-table"><thead><tr><th>#</th><th>Author</th><th>Posts</th><th>Mood</th></tr></thead><tbody>
              {authors.slice(0, 6).map((a) => (
                <tr key={a.username}><td>{a.mood_rank}</td><td>@{a.username}</td><td>{a.posts}</td><td>{signedNum(a.avg_score)}</td></tr>
              ))}
            </tbody></table>
          )}
        </div>
      </div>
    </Section>
  );
}

function ActivityChart({ rows }) {
  const max = Math.max(1, ...rows.map((r) => r.posts));
  const width = 560;
  const height = 150;
  const slot = width / rows.length;
  return (
    <svg viewBox={`0 0 ${width} ${height + 24}`} className="an-chart" role="img"
      aria-label="Posts per day for the last 14 days">
      {rows.map((r, i) => {
        const h = Math.round((r.posts / max) * height);
        return (
          <g key={r.day}>
            <rect x={i * slot + 4} y={height - h} width={slot - 8} height={Math.max(h, 1)} rx="3" fill="var(--color-primary)">
              <title>{`${r.day}: ${r.posts} posts · running total ${r.running_total}`}</title>
            </rect>
            {r.posts > 0 && (
              <text x={i * slot + slot / 2} y={height - h - 4} textAnchor="middle" fontSize="10" fill="var(--text-secondary)">{r.posts}</text>
            )}
            <text x={i * slot + slot / 2} y={height + 14} textAnchor="middle" fontSize="9" fill="var(--text-tertiary)">{r.day.slice(5)}</text>
          </g>
        );
      })}
    </svg>
  );
}

export default function Analytics() {
  const navigate = useNavigate();
  const [data, setData] = useState({});
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(true);
  const [iterations, setIterations] = useState(20);
  const [bench, setBench] = useState(null);
  const [benchBusy, setBenchBusy] = useState(false);
  const [benchError, setBenchError] = useState('');
  const [showPlan, setShowPlan] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const calls = {
      overview: '/analytics/overview',
      rankings: '/analytics/my-rankings',
      leaderboard: '/analytics/leaderboard',
      top: '/analytics/top-tweets',
    };
    const entries = await Promise.allSettled(Object.values(calls).map((url) => apiClient.get(url)));
    const nextData = {};
    const nextErrors = {};
    Object.keys(calls).forEach((key, i) => {
      const result = entries[i];
      if (result.status === 'fulfilled') nextData[key] = result.value.data;
      else nextErrors[key] = result.reason?.response?.data?.error || 'Could not load this section.';
    });
    setData(nextData);
    setErrors(nextErrors);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const runBenchmark = async () => {
    setBenchBusy(true);
    setBenchError('');
    try {
      const { data: result } = await apiClient.get('/feed/benchmark', { params: { iterations, explain: 1 } });
      setBench(result);
    } catch (e) {
      setBenchError(e.response?.data?.error || 'Benchmark failed.');
    } finally {
      setBenchBusy(false);
    }
  };

  const refreshView = async () => {
    setRefreshing(true);
    try {
      await apiClient.post('/analytics/refresh');
      await load();
    } catch (e) {
      setErrors((prev) => ({ ...prev, top: e.response?.data?.error || 'Could not refresh.' }));
    } finally {
      setRefreshing(false);
    }
  };

  const maxPartition = Math.max(1, ...(data.overview?.partitions || []).map((p) => p.tweets));
  const benchMax = bench ? Math.max(bench.results.pull.avgMs, bench.results.fanout.avgMs, 0.001) : 1;

  return (
    <div className="feed-container page-enter" id="analytics-page">
      <div className="page-header"><h1>Analytics</h1></div>
      {loading && <p className="text-secondary" style={{ padding: 16 }}>Loading analytics…</p>}

      <MoodSection />

      <Section title="Database at a glance" error={errors.overview}>
        {data.overview && (
          <>
            <div className="an-tiles">
              {TILES.map(([key, label]) => (
                <div key={key} className="an-tile">
                  <span className="an-tile-value">{(data.overview.totals[key] ?? 0).toLocaleString()}</span>
                  <span className="an-tile-label text-sm text-tertiary">{label}</span>
                </div>
              ))}
            </div>
            <h3 className="an-sub">Posts per day (last 14 days)</h3>
            <ActivityChart rows={data.overview.activity} />
            <p className="an-hint text-xs text-tertiary">
              Hover a bar for the running total (<code>SUM() OVER (ORDER BY day)</code> window function).
            </p>
          </>
        )}
      </Section>

      <Section
        title="Monthly partitions of tweets"
        hint="tweets is PARTITION BY RANGE (created_at): one child table per month. Old months can be dropped or archived without touching new data."
        error={errors.overview}
      >
        {data.overview && (
          <table className="an-table">
            <thead><tr><th>Partition</th><th>Range</th><th>Rows</th></tr></thead>
            <tbody>
              {data.overview.partitions.map((p) => (
                <tr key={p.partition}>
                  <td><code>{p.partition}</code></td>
                  <td className="text-xs text-tertiary">{p.bounds.replace('FOR VALUES FROM ', '').replace(' TO ', ' → ')}</td>
                  <td>
                    <span className="an-inline-bar" style={{ width: `${(p.tweets / maxPartition) * 80}px` }} />
                    {p.tweets}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section
        title="Feed benchmark: pull vs fan-out"
        hint="Pull joins follows → tweets at read time. Fan-out reads feed_entries that a trigger filled when the post was written. Runs for your account."
        error={benchError}
      >
        <div className="an-row">
          <label className="text-sm" htmlFor="bench-iterations">Runs</label>
          <select id="bench-iterations" value={iterations} onChange={(e) => setIterations(Number(e.target.value))}>
            {[10, 20, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <button className="btn btn-primary btn-sm" onClick={runBenchmark} disabled={benchBusy}>
            {benchBusy ? 'Running…' : 'Run benchmark'}
          </button>
        </div>
        {bench && (
          <>
            <p className="text-sm text-secondary">
              You follow <strong>{bench.following}</strong> people · <strong>{bench.feedEntries}</strong> precomputed feed rows ·{' '}
              <strong>{bench.totalPosts}</strong> posts in total. Winner: <strong>{bench.faster}</strong>.
            </p>
            {['pull', 'fanout'].map((mode) => (
              <div key={mode} className="an-bench-row">
                <span className="an-bench-label">{mode === 'pull' ? 'Pull' : 'Fan-out'}</span>
                <span className="an-bench-bar" style={{ width: `${(bench.results[mode].avgMs / benchMax) * 100}%`, background: mode === 'pull' ? 'var(--color-primary)' : 'var(--color-secondary)' }} />
                <span className="an-bench-num">{bench.results[mode].avgMs} ms</span>
              </div>
            ))}
            <table className="an-table">
              <thead><tr><th /><th>avg</th><th>median</th><th>p95</th><th>min</th><th>max</th><th>rows</th></tr></thead>
              <tbody>
                {['pull', 'fanout'].map((mode) => (
                  <tr key={mode}>
                    <td><strong>{mode}</strong></td>
                    {['avgMs', 'medianMs', 'p95Ms', 'minMs', 'maxMs'].map((k) => <td key={k}>{bench.results[mode][k]}</td>)}
                    <td>{bench.results[mode].rows}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="an-hint text-xs text-tertiary">Times in milliseconds over {bench.iterations} runs (after one warm-up). {bench.note}</p>
            <button className="btn btn-secondary btn-sm" onClick={() => setShowPlan(!showPlan)}>
              {showPlan ? 'Hide' : 'Show'} EXPLAIN (ANALYZE, BUFFERS)
            </button>
            {showPlan && ['pull', 'fanout'].map((mode) => (
              <div key={mode}>
                <h3 className="an-sub">{mode}</h3>
                <pre className="an-plan">{bench.explain?.[mode]}</pre>
              </div>
            ))}
          </>
        )}
      </Section>

      <Section
        title="Your posts, ranked"
        hint="RANK() OVER (ORDER BY …) window functions: by likes, by reposts, and by engagement (likes + 2×reposts + 1.5×replies)."
        error={errors.rankings}
      >
        {data.rankings && (data.rankings.length === 0
          ? <p className="text-sm text-tertiary">You have not posted yet.</p>
          : (
            <table className="an-table">
              <thead><tr><th>Post</th><th>♥</th><th>↻</th><th>💬</th><th>Like rank</th><th>Engagement rank</th></tr></thead>
              <tbody>
                {data.rankings.map((r) => (
                  <tr key={r.id} className="an-click" onClick={() => navigate(`/post/${r.id}`)}>
                    <td>{short(r.content)}</td><td>{r.like_count}</td><td>{r.retweet_count}</td><td>{r.reply_count}</td>
                    <td>#{r.like_rank}</td><td>#{r.engagement_rank}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
      </Section>

      <Section title="Follower leaderboard" hint="RANK() OVER (ORDER BY followers_count DESC)" error={errors.leaderboard}>
        {data.leaderboard && (
          <table className="an-table">
            <thead><tr><th>#</th><th>User</th><th>Followers</th><th>Posts</th></tr></thead>
            <tbody>
              {data.leaderboard.map((u) => (
                <tr key={u.id} className="an-click" onClick={() => navigate(`/profile/${encodeURIComponent(u.username)}`)}>
                  <td>{u.follower_rank}</td><td>{u.display_name} <span className="text-tertiary">@{u.username}</span></td>
                  <td>{u.followers_count}</td><td>{u.posts_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section
        title="Top posts this week"
        hint="Read from the top_tweets_week MATERIALIZED VIEW (precomputed). It is refreshed by a scheduled job — or press the button."
        error={errors.top}
      >
        <div className="an-row">
          <button className="btn btn-secondary btn-sm" onClick={refreshView} disabled={refreshing}>
            {refreshing ? 'Refreshing…' : 'Refresh materialized view'}
          </button>
        </div>
        {data.top && (data.top.length === 0
          ? <p className="text-sm text-tertiary">Nothing yet this week, or the view has not been refreshed.</p>
          : (
            <table className="an-table">
              <thead><tr><th>Post</th><th>Author</th><th>Score</th><th>When</th></tr></thead>
              <tbody>
                {data.top.map((t) => (
                  <tr key={t.id} className="an-click" onClick={() => navigate(`/post/${t.id}`)}>
                    <td>{short(t.content)}</td><td>@{t.username}</td><td>{Number(t.engagement_score).toFixed(1)}</td>
                    <td className="text-xs text-tertiary">{formatDistanceToNow(new Date(t.created_at), { addSuffix: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
      </Section>
    </div>
  );
}
