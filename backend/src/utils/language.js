// Rule-based language analysis (word lists). NOT a fact-checker or truth detector.
// Shared by routes/tweets.js and routes/feed.js (previously copy-pasted in both).

const POSITIVE = ['great', 'excellent', 'amazing', 'good', 'love', 'wonderful', 'fantastic', 'awesome', 'happy', 'best', 'brilliant', 'helpful', 'beautiful'];
const NEGATIVE = ['hate', 'terrible', 'awful', 'bad', 'worst', 'horrible', 'stupid', 'idiot', 'angry', 'disgusting', 'sad', 'useless', 'pathetic'];
const OPINION = ['i think', 'i feel', 'in my opinion', 'i believe', 'i hate', 'i love', 'should', 'must', 'clearly', 'obviously'];

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const countHits = (value, words) =>
  words.reduce((total, word) => total + (value.match(new RegExp(`\\b${escapeRegExp(word)}\\b`, 'g')) || []).length, 0);

export function analyzeLanguage(text = '') {
  const value = String(text).toLowerCase();
  const pos = countHits(value, POSITIVE);
  const neg = countHits(value, NEGATIVE);
  const opinionHits = countHits(value, OPINION);
  const punctuation = Math.min((value.match(/[!?]/g) || []).length, 4);
  const emotionalWords = pos + neg;

  let sentiment = 'Neutral';
  if (pos > neg) sentiment = 'Positive';
  else if (neg > pos) sentiment = 'Negative';
  else if (pos > 0) sentiment = 'Mixed'; // pos === neg > 0

  const clamp = (n) => Math.max(0, Math.min(100, n));
  return {
    neutralityScore: clamp(90 - emotionalWords * 22 - opinionHits * 12 - punctuation * 4),
    sentiment,
    opinionStrength: clamp(15 + opinionHits * 28 + emotionalWords * 18 + punctuation * 7),
  };
}

export const INTENTS = ['inform', 'opinion', 'question', 'discussion', 'experience', 'humor'];
export const normalizeIntent = (value) => (INTENTS.includes(value) ? value : 'discussion');
