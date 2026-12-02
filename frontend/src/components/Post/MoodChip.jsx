import { useState } from 'react';

const LOOK = {
  Positive: { icon: '😊', cls: 'mood-pos' },
  Negative: { icon: '😟', cls: 'mood-neg' },
  Mixed: { icon: '🤔', cls: 'mood-mixed' },
  Neutral: { icon: '😐', cls: 'mood-neutral' },
};
const EMOTION = { joy: 'joy', love: 'love', anger: 'anger', sadness: 'sadness', fear: 'fear' };
const LANG = { en: 'English', hinglish: 'Hinglish', mixed: 'English + Hinglish' };
const signed = (n) => (n > 0 ? `+${n}` : String(n));

// Shows the mood of a post and, on click, WHY (the words that produced it).
// `analysis` is the object the API returns (sentiment, sentimentScore, emotion, cues, ...).
export default function MoodChip({ analysis, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  if (!analysis || !analysis.sentiment) return null;
  const look = LOOK[analysis.sentiment] || LOOK.Neutral;
  const score = analysis.sentimentScore;
  const cues = analysis.cues || [];
  const hasDetails = cues.length > 0 || analysis.neutralityScore != null;

  return (
    <div className="mood-wrap">
      <button
        type="button"
        className={`mood-chip ${look.cls}`}
        onClick={() => hasDetails && setOpen((v) => !v)}
        aria-expanded={open}
        title="Estimated from the wording of the post. Click to see why."
      >
        <span aria-hidden="true">{look.icon}</span>
        <span className="mood-label">{analysis.sentiment}</span>
        {typeof score === 'number' && <span className="mood-score">{signed(score)}</span>}
        {analysis.emotion && <span className="mood-emotion">· {EMOTION[analysis.emotion] || analysis.emotion}</span>}
        {analysis.sarcasmLikely && <span className="mood-emotion">· maybe sarcastic</span>}
      </button>

      {open && (
        <div className="mood-details" role="region" aria-label="Why this mood">
          {cues.length > 0 ? (
            <ul className="mood-cues">
              {cues.map((c, i) => (
                <li key={`${c.term}-${i}`} className={c.effect >= 0 ? 'mood-cue-pos' : 'mood-cue-neg'}>
                  <strong>{c.term}</strong> {signed(c.effect)}{c.negated ? ' (flipped by negation)' : ''}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mood-none">No emotional words found, so this reads as neutral.</p>
          )}
          <p className="mood-meta">
            {analysis.confidence != null && <>Confidence {analysis.confidence}/100 · </>}
            {analysis.neutralityScore != null && <>{analysis.neutralityScore}/100 neutral · </>}
            {analysis.opinionStrength != null && <>{analysis.opinionStrength}/100 opinion strength</>}
            {analysis.language && <> · {LANG[analysis.language] || analysis.language}</>}
          </p>
          <p className="mood-note">A wording estimate, not a fact-check. Sarcasm and slang can fool it.</p>
        </div>
      )}
    </div>
  );
}
