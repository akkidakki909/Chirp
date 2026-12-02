// Sentiment engine v2: lexicon + grammar rules, no external service, no model file.
// Understands: negation ("not good", "don't hate it"), intensity (very / SOOO / CAPS / !!!), softeners (kind of),
// contrast ("great idea but awful execution" -> Mixed), emoji, sarcasm openers, and Roman-Hindi ("Hinglish").
// Every decision is explainable: the result lists the words (cues) that produced it.
import {
  EN, HI, NEGATORS_BEFORE, NEGATORS_AFTER, BOOSTERS, DAMPENERS, CONTRAST, EMOJI,
  SARCASM_PHRASES, SARCASM_EMOJI, OPINION_PHRASES,
} from './sentimentLexicon.js';

const NEGATION_FLIP = -0.74;
const BOOST = 1.3;
const DAMPEN = 0.7;
const CAPS_BOOST = 1.15;
const THRESHOLD = 0.2;        // |compound| needed to leave Neutral
const STRONG_CUE = 1.5;       // both sides need a cue this strong to call a post Mixed
const MIXED_RATIO = 0.6;
const clamp = (n, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));
const round1 = (n) => Math.round(n * 10) / 10;

// Fixed expressions rewritten before tokenising (so negation/intensity treat them as one idea).
const REWRITES = [
  [/\b(?:never been|never felt|couldn'?t be|could not be)\s+(?:happier|better|more)\b/g, ' extremely happy '],
  [/\bcan'?t stand\b/g, ' hate '],
  [/\bfed up\b/g, ' angry '],
  [/\bwaste of (?:time|money)\b/g, ' waste '],
  [/\b(?:don'?t|do not|never)\s+(?:waste|buy|trust|bother with)\b/g, ' worthless '],
  [/\b(?:kind|sort) of\b/g, ' slightly '],
  [/\ba (?:bit|little)\b/g, ' slightly '],
  [/\bkya baat hai\b/g, ' kamaal '],
  [/\bso much\b/g, ' very '],
  [/\bcan'?t complain\b/g, ' satisfied '],
  [/\b(?:killing|crushing|nailing|smashing) it\b/g, ' awesome '],
  [/\bnot gonna lie\b/g, ' '],
  [/\bcan(?:not|'?t) believe\b/g, ' wow '],
  [/\bat all\b/g, ' '],
];
const SARCASM_TOKEN = (phrase) => `__${phrase.replace(/ /g, '_')}__`;

const EMOJI_RE = /\p{Extended_Pictographic}/gu;
const lookup = (token) => {
  if (EN.has(token)) return { ...EN.get(token), lang: 'en' };
  if (HI.has(token)) return { ...HI.get(token), lang: 'hi' };
  // elongated spelling: soooo -> soo -> so, happyyy -> happyy -> happy
  const squashed = token.replace(/(.)\1{2,}/g, '$1$1');
  const single = token.replace(/(.)\1+/g, '$1');
  for (const candidate of [squashed, single]) {
    if (EN.has(candidate)) return { ...EN.get(candidate), lang: 'en', elongated: true };
    if (HI.has(candidate)) return { ...HI.get(candidate), lang: 'hi', elongated: true };
  }
  // simple suffix stripping so "lags", "ruined", "smoothly", "loving" reuse the base word
  const stems = [];
  if (token.endsWith('ly')) stems.push(token.slice(0, -2));
  if (token.endsWith('ied')) stems.push(`${token.slice(0, -3)}y`);
  if (token.endsWith('ed')) stems.push(token.slice(0, -2), token.slice(0, -1));
  if (token.endsWith('ing')) stems.push(token.slice(0, -3), `${token.slice(0, -3)}e`);
  if (token.endsWith('es')) stems.push(token.slice(0, -2));
  if (token.endsWith('s')) stems.push(token.slice(0, -1));
  for (const stem of stems) {
    if (stem.length < 3) continue;
    if (EN.has(stem)) return { ...EN.get(stem), lang: 'en' };
  }
  return null;
};
const normToken = (token) => {
  const squashed = token.replace(/(.)\1{2,}/g, '$1$1');
  if (BOOSTERS.has(squashed)) return squashed;
  const single = token.replace(/(.)\1+/g, '$1');
  return BOOSTERS.has(single) ? single : token;
};

export function analyzeSentiment(text = '') {
  const original = String(text).normalize('NFC').replace(/[’‘]/g, "'");
  const emojis = (original.match(EMOJI_RE) || []).slice(0, 12);
  let work = original.toLowerCase();

  // sarcasm openers become a single pseudo-word
  const sarcasmCues = [];
  for (const [phrase, value] of SARCASM_PHRASES) {
    if (work.includes(phrase)) {
      work = work.split(phrase).join(` ${SARCASM_TOKEN(phrase)} `);
      sarcasmCues.push({ token: SARCASM_TOKEN(phrase), term: phrase, value });
    }
  }
  for (const [re, to] of REWRITES) work = work.replace(re, to);

  // clauses: split on punctuation, and on contrast words (kept as markers)
  const hasHindi = (work.match(/[a-z']+/g) || []).some((t) => HI.has(t));
  const rawClauses = work.split(/[.,;:!?\n]+|\s[-–—]\s/).map((c) => c.trim()).filter(Boolean);
  const clauses = []; // { tokens: [..], contrastAfter: bool }
  let lastContrast = -1;
  for (const raw of rawClauses) {
    let current = [];
    for (const token of raw.match(/[a-z0-9_'-]+/g) || []) {
      if (CONTRAST.has(token) || (token === 'par' && hasHindi)) {
        if (current.length) clauses.push({ tokens: current });
        current = [];
        lastContrast = clauses.length; // clauses from this index on are "after the contrast"
        continue;
      }
      current.push(token);
    }
    if (current.length) clauses.push({ tokens: current });
  }

  // caps emphasis is read from the original text
  const capsWords = new Set(
    (original.match(/\b[A-Z]{3,}\b/g) || []).map((w) => w.toLowerCase())
  );
  const hasLowerCase = /[a-z]/.test(original);

  const cues = [];
  clauses.forEach((clause, clauseIndex) => {
    const weight = lastContrast >= 0 ? (clauseIndex >= lastContrast ? 1.5 : 0.5) : 1;
    const toks = clause.tokens.map(normToken);
    toks.forEach((token, i) => {
      const sarcasm = sarcasmCues.find((s) => s.token === token);
      let entry = sarcasm ? { v: sarcasm.value, e: 'anger', lang: 'en', sarcasm: true } : lookup(token);
      if (!entry || entry.v === 0) return;
      let value = entry.v;
      let negated = false;
      let boosted = false;
      if (!sarcasm) {
        for (let k = Math.max(0, i - 2); k < i; k += 1) {
          if (BOOSTERS.has(toks[k])) { value *= BOOST; boosted = true; }
          else if (DAMPENERS.has(toks[k])) { value *= DAMPEN; boosted = true; }
        }
        const before = toks.slice(Math.max(0, i - 3), i);
        const after = toks.slice(i + 1, i + 3);
        if (before.some((t) => NEGATORS_BEFORE.has(t)) || after.some((t) => NEGATORS_AFTER.has(t))) {
          value *= NEGATION_FLIP;
          negated = true;
        }
        if (capsWords.has(token) && hasLowerCase !== false) { value *= CAPS_BOOST; boosted = true; }
        if (entry.elongated) { value *= 1.1; boosted = true; }
      }
      cues.push({
        term: sarcasm ? sarcasm.term : token.replace(/_/g, ' '), value, weight, negated, boosted,
        emotion: negated ? null : entry.e, lang: entry.lang, kind: 'word', sarcasm: Boolean(sarcasm),
      });
    });
  });

  // emoji cues (at most 3 of each kind so a wall of 😂 cannot drown the words)
  const seen = {};
  for (const ch of emojis) {
    const key = ch.replace(/️/g, '');
    const hit = EMOJI.get(key);
    if (!hit || hit[0] === 0) continue;
    seen[key] = (seen[key] || 0) + 1;
    if (seen[key] > 3) continue;
    cues.push({ term: key, value: hit[0], weight: 1, negated: false, boosted: false, emotion: hit[1], lang: 'emoji', kind: 'emoji' });
  }

  // sarcasm by emoji: "great job 🙄"
  const sarcasmEmoji = emojis.some((e) => SARCASM_EMOJI.has(e.replace(/️/g, '')));
  let sarcasmLikely = sarcasmCues.length > 0;
  if (sarcasmEmoji && !sarcasmLikely) {
    const positiveWords = cues.filter((c) => c.kind === 'word' && c.value > 0);
    if (positiveWords.length) {
      positiveWords.forEach((c) => { c.value *= -0.8; c.emotion = 'anger'; c.negated = true; });
      sarcasmLikely = true;
    }
  }

  // ---- combine ----
  let sum = 0;
  let strongPos = 0; let strongNeg = 0;
  for (const c of cues) {
    sum += c.value * c.weight;
    if (c.value > 0) strongPos = Math.max(strongPos, c.value);
    else strongNeg = Math.max(strongNeg, -c.value);
  }
  const hedged = /\b(i guess|i suppose|kinda|maybe|perhaps)\b/.test(original.toLowerCase());
  if (hedged) sum *= 0.5;
  const exclaim = Math.min((original.match(/!/g) || []).length, 3);
  if (sum !== 0) sum += Math.sign(sum) * exclaim * 0.25;
  const compound = sum === 0 ? 0 : sum / Math.sqrt(sum * sum + 15); // -1..1, same squashing idea as VADER

  let sentiment = 'Neutral';
  if (cues.length) {
    // compare the STRONGEST cue on each side (a pile of weak negatives must not outvote one strong positive)
    const lo = Math.min(strongPos, strongNeg); const hi = Math.max(strongPos, strongNeg);
    const bothNegated = cues.filter((c) => Math.abs(c.value) === strongPos || Math.abs(c.value) === strongNeg).every((c) => c.negated);
    if (strongPos >= STRONG_CUE && strongNeg >= STRONG_CUE && lo / hi >= MIXED_RATIO) sentiment = bothNegated ? 'Neutral' : 'Mixed';
    else if (compound >= THRESHOLD) sentiment = 'Positive';
    else if (compound <= -THRESHOLD) sentiment = 'Negative';
  }

  // dominant emotion = emotion carrying the most weight among non-neutralised cues
  const emotionWeight = {};
  for (const c of cues) if (c.emotion) emotionWeight[c.emotion] = (emotionWeight[c.emotion] || 0) + Math.abs(c.value * c.weight);
  const emotion = sentiment === 'Neutral'
    ? null
    : Object.entries(emotionWeight).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

  // language the post leans on
  const hi = cues.filter((c) => c.lang === 'hi').length;
  const en = cues.filter((c) => c.lang === 'en').length;
  const language = hi && en ? 'mixed' : hi ? 'hinglish' : 'en';

  // opinion strength: how loudly the author pushes a view (independent of positive vs negative)
  const lower = original.toLowerCase();
  const opinionHits = OPINION_PHRASES.reduce((n, p) => n + (new RegExp(`\\b${p}\\b`).test(lower) ? 1 : 0), 0);
  const capsCount = Math.min(capsWords.size, 3);
  const boosts = Math.min(cues.filter((c) => c.boosted).length, 3);
  const opinionStrength = clamp(Math.round(
    12 + 40 * Math.abs(compound) + 12 * opinionHits + 6 * exclaim + 5 * capsCount + 4 * boosts + (sarcasmLikely ? 8 : 0)
  ));
  const neutralityScore = clamp(Math.round(100 - opinionStrength * 0.8 - (sentiment === 'Neutral' ? 0 : 6)));

  // confidence: more independent evidence and a clearer score = more confident
  const evidence = cues.length;
  const confidence = clamp(Math.round(
    evidence === 0 ? 40 : 30 + 14 * Math.min(evidence, 3) + 20 * Math.abs(compound) - (sentiment === 'Mixed' ? 12 : 0) - (sarcasmLikely ? 10 : 0)
  ), 0, 95);

  const topCues = [...cues]
    .sort((a, b) => Math.abs(b.value * b.weight) - Math.abs(a.value * a.weight))
    .slice(0, 6)
    .map((c) => ({ term: c.term, effect: round1(c.value * c.weight), negated: c.negated || undefined, kind: c.kind }));

  return {
    sentiment,
    sentimentScore: Math.round(compound * 100), // -100 .. +100
    confidence,
    emotion,
    language,
    sarcasmLikely,
    cues: topCues,
    opinionStrength,
    neutralityScore,
  };
}
