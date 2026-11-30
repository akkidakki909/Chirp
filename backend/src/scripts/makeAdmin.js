// Gives an existing account the admin (or moderator) role so /admin works.
//   npm run make-admin -- you@example.com
//   npm run make-admin -- you@example.com moderator
import 'dotenv/config';
import { pool } from '../db/pool.js';

const [, , email, role = 'admin'] = process.argv;
if (!email || !['admin', 'moderator', 'user'].includes(role)) {
  console.error('Usage: npm run make-admin -- <email> [admin|moderator|user]');
  process.exit(1);
}
const { rows } = await pool.query(
  'UPDATE users SET role = $1 WHERE lower(email) = lower($2) AND deleted_at IS NULL RETURNING username, email, role',
  [role, email]
);
console.log(rows.length ? `OK: ${rows[0].username} <${rows[0].email}> is now ${rows[0].role}` : `No active user with email ${email}`);
await pool.end();
