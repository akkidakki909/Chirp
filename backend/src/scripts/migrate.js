// Applies one SQL migration file using the SAME connection settings as the app (db/pool.js,
// i.e. backend/.env). Works on Windows without needing `psql` in PATH.
//   npm run migrate:sync                         -> 007_schema_sync_and_integrity.sql
//   npm run migrate:sync -- 004_media_bookmarks.sql   -> any other file in src/migrations
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from '../db/pool.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const file = process.argv[2] || '007_schema_sync_and_integrity.sql';
const full = path.join(dir, path.basename(file));

if (!fs.existsSync(full)) {
  console.error(`Migration not found: ${full}`);
  process.exit(1);
}

const client = await pool.connect();
client.on('notice', (n) => console.log(`  notice: ${n.message}`));
try {
  console.log(`Applying ${path.basename(full)} ...`);
  await client.query(fs.readFileSync(full, 'utf8'));
  console.log('Done.');
} catch (error) {
  console.error('Migration failed (the BEGIN/COMMIT block was rolled back):', error.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
