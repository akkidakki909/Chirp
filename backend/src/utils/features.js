// Tells the app which optional tables exist, so code written for a newer migration never breaks an older database.
import { query } from '../db/pool.js';

const cache = new Map(); // table -> { ok, at }

export async function hasTable(name) {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < 60_000) return hit.ok;
  let ok = false;
  try {
    const { rows } = await query('SELECT to_regclass($1) IS NOT NULL AS ok', [`public.${name}`]);
    ok = rows[0].ok;
  } catch { /* treat as missing */ }
  cache.set(name, { ok, at: Date.now() });
  return ok;
}
