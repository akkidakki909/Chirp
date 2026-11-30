// Phase 11 — transaction isolation demo ("lost update" on a counter).
//   npm run iso-demo
// Opens TWO real database sessions (A and B) and interleaves them step by step, so you can
// screenshot the output for the report. It only touches its own scratch table `iso_demo_counter`,
// which is created and dropped by this script. Your Chirp data is never read or changed.
import 'dotenv/config';
import { pool } from '../db/pool.js';

const log = (who, text) => console.log(`${who ? `[${who}]` : '   '} ${text}`);
const title = (t) => console.log(`\n${'='.repeat(70)}\n${t}\n${'='.repeat(70)}`);
const value = async (c) => (await c.query('SELECT value FROM iso_demo_counter WHERE id = 1')).rows[0].value;
const reset = async (c) => c.query('UPDATE iso_demo_counter SET value = 10 WHERE id = 1');

const A = await pool.connect();
const B = await pool.connect();
const admin = await pool.connect();

try {
  await admin.query('DROP TABLE IF EXISTS iso_demo_counter');
  await admin.query('CREATE TABLE iso_demo_counter (id INT PRIMARY KEY, value INT NOT NULL)');
  await admin.query('INSERT INTO iso_demo_counter VALUES (1, 10)');
  console.log('Scratch table iso_demo_counter created. Two sessions A and B will each add +1 to value (10).');
  console.log('Correct final result: 12.');

  // ------------------------------------------------------------------ 1
  title('1) READ COMMITTED, read-modify-write in the application  ->  LOST UPDATE');
  await A.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  await B.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  const a1 = await value(A); log('A', `SELECT value        -> ${a1}`);
  const b1 = await value(B); log('B', `SELECT value        -> ${b1}   (A has not committed yet)`);
  await A.query('UPDATE iso_demo_counter SET value = $1 WHERE id = 1', [a1 + 1]); log('A', `UPDATE value = ${a1 + 1}`);
  await A.query('COMMIT'); log('A', 'COMMIT');
  await B.query('UPDATE iso_demo_counter SET value = $1 WHERE id = 1', [b1 + 1]); log('B', `UPDATE value = ${b1 + 1}   (computed from the stale read)`);
  await B.query('COMMIT'); log('B', 'COMMIT');
  log('', `FINAL value = ${await value(admin)}   <-- expected 12: one increment was LOST`);

  // ------------------------------------------------------------------ 2
  title('2) SERIALIZABLE, same steps  ->  database aborts one transaction, app retries');
  await reset(admin);
  await A.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  await B.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  const a2 = await value(A); log('A', `SELECT value        -> ${a2}`);
  const b2 = await value(B); log('B', `SELECT value        -> ${b2}`);
  await A.query('UPDATE iso_demo_counter SET value = $1 WHERE id = 1', [a2 + 1]); log('A', `UPDATE value = ${a2 + 1}`);
  await A.query('COMMIT'); log('A', 'COMMIT');
  try {
    await B.query('UPDATE iso_demo_counter SET value = $1 WHERE id = 1', [b2 + 1]);
    log('B', 'UPDATE succeeded (unexpected)');
    await B.query('COMMIT');
  } catch (error) {
    log('B', `UPDATE FAILED -> SQLSTATE ${error.code}: ${error.message}`);
    await B.query('ROLLBACK'); log('B', 'ROLLBACK, then the application RETRIES the whole transaction:');
    await B.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    const retry = await value(B); log('B', `SELECT value        -> ${retry}   (now sees A's commit)`);
    await B.query('UPDATE iso_demo_counter SET value = $1 WHERE id = 1', [retry + 1]); log('B', `UPDATE value = ${retry + 1}`);
    await B.query('COMMIT'); log('B', 'COMMIT');
  }
  log('', `FINAL value = ${await value(admin)}   <-- correct (12), at the price of one retry`);

  // ------------------------------------------------------------------ 3
  title('3) READ COMMITTED + SELECT ... FOR UPDATE  ->  row lock makes B wait');
  await reset(admin);
  await A.query('BEGIN');
  await B.query('BEGIN');
  const a3 = (await A.query('SELECT value FROM iso_demo_counter WHERE id = 1 FOR UPDATE')).rows[0].value;
  log('A', `SELECT ... FOR UPDATE -> ${a3}   (row is now locked)`);
  log('B', 'SELECT ... FOR UPDATE   (blocks: waiting for A)');
  const bPending = B.query('SELECT value FROM iso_demo_counter WHERE id = 1 FOR UPDATE');
  await new Promise((r) => setTimeout(r, 300));
  await A.query('UPDATE iso_demo_counter SET value = $1 WHERE id = 1', [a3 + 1]); log('A', `UPDATE value = ${a3 + 1}`);
  await A.query('COMMIT'); log('A', 'COMMIT (lock released)');
  const b3 = (await bPending).rows[0].value;
  log('B', `...unblocked, read -> ${b3}   (sees A's committed value)`);
  await B.query('UPDATE iso_demo_counter SET value = $1 WHERE id = 1', [b3 + 1]); log('B', `UPDATE value = ${b3 + 1}`);
  await B.query('COMMIT'); log('B', 'COMMIT');
  log('', `FINAL value = ${await value(admin)}   <-- correct (12), no retry needed`);

  // ------------------------------------------------------------------ 4
  title('4) READ COMMITTED + atomic UPDATE (what Chirp actually does via triggers)');
  await reset(admin);
  await A.query('BEGIN');
  await B.query('BEGIN');
  await A.query('UPDATE iso_demo_counter SET value = value + 1 WHERE id = 1'); log('A', 'UPDATE value = value + 1');
  const bUpdate = B.query('UPDATE iso_demo_counter SET value = value + 1 WHERE id = 1'); log('B', 'UPDATE value = value + 1   (waits for A\'s row lock)');
  await new Promise((r) => setTimeout(r, 300));
  await A.query('COMMIT'); log('A', 'COMMIT');
  await bUpdate;
  await B.query('COMMIT'); log('B', 'COMMIT');
  log('', `FINAL value = ${await value(admin)}   <-- correct (12). likes.like_count uses this pattern in trg_like_count().`);

  console.log('\nSummary: the anomaly comes from computing the new value in the app from a stale read.');
  console.log('Fixes: SERIALIZABLE (+retry), SELECT ... FOR UPDATE, or an atomic UPDATE ... SET x = x + 1.');
} catch (error) {
  console.error('Demo failed:', error.message);
  process.exitCode = 1;
} finally {
  for (const c of [A, B]) { try { await c.query('ROLLBACK'); } catch { /* ignore */ } c.release(); }
  try { await admin.query('DROP TABLE IF EXISTS iso_demo_counter'); } catch { /* ignore */ }
  admin.release();
  await pool.end();
  console.log('\nScratch table dropped.');
}
