// Language analysis used by routes/tweets.js, routes/feed.js, utils/tweetShape.js and utils/createTweet.js.
// v2: the heavy lifting moved to utils/sentiment.js (negation, intensity, contrast, emoji, Hinglish, explanations).
// The three original fields (sentiment, opinionStrength, neutralityScore) keep their names and ranges, so all
// existing code and database columns work unchanged; the new fields are extra.
// This is a wording estimate, NOT a fact-checker or truth detector.
import { analyzeSentiment } from './sentiment.js';

export function analyzeLanguage(text = '') {
  return analyzeSentiment(text);
}

export const INTENTS = ['inform', 'opinion', 'question', 'discussion', 'experience', 'humor'];
export const normalizeIntent = (value) => (INTENTS.includes(value) ? value : 'discussion');
