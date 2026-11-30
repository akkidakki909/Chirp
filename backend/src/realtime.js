// Tiny holder for the socket.io instance so route files can push live events
// without importing server.js (which would create a circular import).
let io = null;

export function setIO(instance) {
  io = instance;
}

export function emitToUser(userId, event, payload) {
  try {
    io?.to(`user:${userId}`).emit(event, payload);
  } catch (error) {
    console.warn('Realtime emit skipped:', error.message);
  }
}
