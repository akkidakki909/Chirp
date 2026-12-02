// npm run test:sentiment  -> accuracy per group on the hand-labelled cases; exits 1 below 85% or if a group drops under 70%.
import { analyzeLanguage } from '../utils/language.js';
import { CASES as TUNING } from './sentimentCases.js';
import { HELD_OUT, BLIND } from './sentimentHeldOut.js';

const CASES = [...TUNING, ...HELD_OUT.map(([g, t, l]) => [`h-${g}`, t, l]), ...BLIND.map(([t, l]) => ['blind', t, l])];

const verbose = process.argv.includes('--verbose');
const groups = {};
let ok = 0;
for (const [group, text, expected] of CASES) {
  const r = analyzeLanguage(text);
  groups[group] ??= { ok: 0, n: 0 };
  groups[group].n += 1;
  if (r.sentiment === expected) { groups[group].ok += 1; ok += 1; }
  else console.log(`  miss [${group}] "${text}" -> ${r.sentiment} (${r.sentimentScore}), wanted ${expected}  cues=${JSON.stringify(r.cues.map((c) => `${c.term}:${c.effect}`))}`);
  if (verbose && r.sentiment === expected) console.log(`  ok   [${group}] "${text}" -> ${r.sentiment}`);
}
console.log('\nPer group:');
for (const [g, v] of Object.entries(groups)) console.log(`  ${g.padEnd(10)} ${v.ok}/${v.n}`);
const pct = Math.round((ok / CASES.length) * 100);
console.log(`\nOverall: ${ok}/${CASES.length} (${pct}%)`);
const weakGroup = Object.values(groups).some((v) => v.ok / v.n < 0.7);
process.exit(pct >= 85 && !weakGroup ? 0 : 1);
