import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { API_ORIGIN } from '../api/client';
import { useAuth } from './AuthContext';

const SocketContext = createContext(null);

// One authenticated socket.io connection per logged-in user. The server reads the JWT from the
// handshake and puts the socket into that user's private room (no client-supplied user id).
export function SocketProvider({ children }) {
  const { isAuthenticated, user } = useAuth();
  const [socket, setSocket] = useState(null);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!isAuthenticated || !token) return undefined;

    const connection = io(API_ORIGIN, { auth: { token }, reconnectionDelayMax: 10000 });
    setSocket(connection);

    return () => {
      connection.close();
      setSocket(null);
    };
  }, [isAuthenticated, user?.id]);

  return <SocketContext.Provider value={socket}>{children}</SocketContext.Provider>;
}

// useSocketEvent('notification', (payload) => ...) — subscribes while the component is mounted.
export function useSocketEvent(event, handler) {
  const socket = useContext(SocketContext);
  const latest = useRef(handler);

  useEffect(() => {
    latest.current = handler;
  });

  useEffect(() => {
    if (!socket) return undefined;
    const listener = (...args) => latest.current(...args);
    socket.on(event, listener);
    return () => socket.off(event, listener);
  }, [socket, event]);
}
