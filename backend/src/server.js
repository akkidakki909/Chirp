import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { createServer } from 'http';
import { Server } from 'socket.io';
import path from 'path';
import { fileURLToPath } from 'url';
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

dotenv.config();

const app = express();
// CORS and body parsing must run before every API router so browser
// preflight requests are answered before authentication middleware.
app.use(cors({ origin: process.env.CLIENT_ORIGIN || '*' }));
app.use(express.json());
app.use('/api/reports', reportRoutes);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use('/uploads', express.static(path.resolve(__dirname, '../uploads')));
app.get('/api/health', (_req, res) => res.json({ ok: true }));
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

app.use((err, _req, res, _next) => {
  console.error(err);
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 400 : 500);
  res.status(status).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Each image must be 5 MB or smaller.' : (err.message || 'Internal server error') });
});

const httpServer = createServer(app);
export const io = new Server(httpServer, { cors: { origin: process.env.CLIENT_ORIGIN || '*' } });

io.on('connection', (socket) => {
  // client should emit 'identify' with their userId right after connecting
  socket.on('identify', (userId) => socket.join(`user:${userId}`));
});

// Helper other route files can import to push a live event, e.g.:
//   import { io } from '../server.js'; io.to(`user:${recipientId}`).emit('notification', payload);

const PORT = process.env.PORT || 5000;
httpServer.listen(PORT, () => console.log(`Chirp API listening on :${PORT}`));
