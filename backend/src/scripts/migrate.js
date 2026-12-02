// Applies one SQL migration file using the SAME connection settings as the app (db/pool.js,
// i.e. backend/.env). Works on Windows without needing `psql` in PATH.
//   npm run migrate:sync                         -> 007 to 011 (both idempotent, safe to repeat)
//   npm run migrate:sync -- 004_media_bookmarks.sql   -> any other file in src/migrations
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from '../db/pool.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const files = process.argv[2]
  ? [process.argv[2]]
  : ['007_schema_sync_and_integrity.sql', '008_scheduled_posts.sql', '009_sentiment_v2.sql', '010_guest_reactions_coauthors.sql', '011_bot_detection.sql'];
for (const f of files) {
  if (!fs.existsSync(path.join(dir, path.basename(f)))) {
    console.error(`Migration not found: ${path.join(dir, path.basename(f))}`);
    process.exit(1);
  }
}

const client = await pool.connect();
client.on('notice', (n) => console.log(`  notice: ${n.message}`));
try {
  for (const f of files) {
    console.log(`Applying ${path.basename(f)} ...`);
    await client.query(fs.readFileSync(path.join(dir, path.basename(f)), 'utf8'));
  }
  console.log('Done.');
} catch (error) {
  console.error('Migration failed (the BEGIN/COMMIT block was rolled back):', error.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
