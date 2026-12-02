import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';
import { createServer } from 'http';
import { Server } from 'socket.io';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from './db/pool.js';
import { redis } from './db/redis.js';
import { setIO } from './realtime.js';
import adminRoutes from './routes/admin.js';
import authRoutes from './routes/auth.js';
import tweetRoutes from './routes/tweets.js';
import feedRoutes from './routes/feed.js';
import followRoutes from './routes/follows.js';
import engagementRoutes from './routes/engagement.js';
import searchRoutes from './routes/search.js';
import analyticsRoutes from './routes/analytics.js';
import bookmarkRoutes from './routes/bookmarks.js';
import messageRoutes from './routes/messages.js';
import notificationRoutes from './routes/notifications.js';
import profileRoutes from './routes/profiles.js';
import trendingRoutes from './routes/trending.js';
import reportRoutes from './routes/reports.js';
import pollRoutes from './routes/polls.js';
import scheduledRoutes from './routes/scheduled.js';
import languageRoutes from './routes/language.js';
import reactionRoutes from './routes/reactions.js';
import coauthorRoutes from './routes/coauthors.js';
import { startScheduler } from './utils/scheduler.js';

dotenv.config();

const app = express();
// CORS and body parsing must run before every API router so browser
// preflight requests are answered before authentication middleware.
app.use(cors({ origin: process.env.CLIENT_ORIGIN || '*' }));
app.use(express.json());
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use('/uploads', express.static(path.resolve(__dirname, '../uploads')));

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

// GET /api/health  ->  tells you at a glance whether Postgres and Redis are reachable.
app.get('/api/health', async (_req, res) => {
  const status = { ok: true, db: 'up', redis: 'up' };
  try { await withTimeout(pool.query('SELECT 1'), 2000); } catch { status.db = 'down'; status.ok = false; }
  try { await withTimeout(redis.ping(), 1500); } catch { status.redis = 'down'; } // Redis is optional: ok stays true
  res.status(status.db === 'up' ? 200 : 503).json(status);
});

app.use('/api/reports', reportRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/tweets', tweetRoutes);
app.use('/api/feed', feedRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/follows', followRoutes);
app.use('/api', engagementRoutes);       // /api/likes/:id, /api/retweets/:id
app.use('/api/search', searchRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/bookmarks', bookmarkRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/profiles', profileRoutes);
app.use('/api/trending', trendingRoutes);
app.use('/api/polls', pollRoutes);
app.use('/api/scheduled', scheduledRoutes);
app.use('/api/analyze', languageRoutes);
app.use('/api/reactions', reactionRoutes);
app.use('/api/coauthors', coauthorRoutes);

app.use((err, _req, res, _next) => {
  console.error(err);
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 400 : 500);
  res.status(status).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Each image must be 5 MB or smaller.' : (err.message || 'Internal server error') });
});

const httpServer = createServer(app);
export const io = new Server(httpServer, { cors: { origin: process.env.CLIENT_ORIGIN || '*' } });
setIO(io);

// Sockets must present the same JWT as the REST API. The server (not the client) decides which
// private room a socket joins, so nobody can listen to another user's notifications.
io.use((socket, next) => {
  try {
    const payload = jwt.verify(socket.handshake.auth?.token || '', process.env.JWT_SECRET);
    socket.userId = payload.sub;
    next();
  } catch {
    next(new Error('unauthorized'));
  }
});

io.on('connection', (socket) => {
  socket.join(`user:${socket.userId}`);
});

// Redis is optional (cache / trending / rate limits). Log its trouble instead of crashing,
// and throttle the message because ioredis retries every second or so.
let lastRedisLog = 0;
redis.on('error', (error) => {
  if (Date.now() - lastRedisLog > 30000) {
    lastRedisLog = Date.now();
    console.warn(`Redis unavailable (${error.message}). The app keeps working without cache/trending/rate-limits.`);
  }
});

process.on('unhandledRejection', (reason) => console.error('Unhandled promise rejection:', reason));

// Create upcoming monthly partitions of `tweets` (function comes from migration 007).
async function ensurePartitions() {
  try {
    const { rows } = await pool.query('SELECT ensure_tweets_partitions(12) AS created');
    if (rows[0].created > 0) console.log(`Created ${rows[0].created} new monthly tweet partition(s).`);
  } catch (error) {
    console.warn('Partition check skipped (run `npm run migrate:sync` once):', error.message);
  }
}
ensurePartitions();
setInterval(ensurePartitions, 12 * 60 * 60 * 1000).unref();
startScheduler(); // publishes scheduled posts when they are due (migration 008)

const PORT = process.env.PORT || 5000;
httpServer.listen(PORT, () => console.log(`Chirp API listening on :${PORT}`));
