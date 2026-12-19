import type { Server as HttpServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { db } from './db.ts';
import { getUserFromBearerToken } from './auth.ts';

interface AuthedSocket extends WebSocket {
  userId?: string;
  isAlive?: boolean;
}

const userSockets = new Map<string, Set<AuthedSocket>>();
const callTimers = new Map<string, NodeJS.Timeout>();

export function setupWebSocket(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws: AuthedSocket, req) => {
    ws.isAlive = true;

    const url = new URL(req.url || '/ws', 'http://localhost');
    const tokenFromQuery = url.searchParams.get('token');
    const cookieHeader = req.headers.cookie || '';
    const tokenFromCookie = cookieHeader
      .split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith('astura_sid='))
      ?.slice('astura_sid='.length) || '';
    const authToken = tokenFromQuery || (tokenFromCookie ? decodeURIComponent(tokenFromCookie) : '');
    if (authToken) {
      authenticateSocket(ws, authToken);
    }

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type: string; payload?: Record<string, unknown>; token?: string };
        if (msg.type === 'auth' && typeof msg.token === 'string') {
          authenticateSocket(ws, msg.token);
          return;
        }
        if (!ws.userId) {
          ws.send(JSON.stringify({ type: 'error', error: 'Not authenticated' }));
          return;
        }
        handleClientWsEvent(ws.userId, msg.type, msg.payload || {});
      } catch {
        // Ignore malformed frames
      }
    });

    ws.on('close', () => {
      if (ws.userId) {
        const set = userSockets.get(ws.userId);
        if (set) {
          set.delete(ws);
          if (set.size === 0) {
            userSockets.delete(ws.userId);
            const now = new Date().toISOString();
            db.prepare('UPDATE profiles SET online = 0, last_seen = ?, updated_at = ? WHERE user_id = ?').run(now, now, ws.userId);
            broadcastPresence(ws.userId, false, now);
          }
        }
      }
    });
  });

  const interval = setInterval(() => {
    for (const client of wss.clients) {
      const sock = client as AuthedSocket;
      if (sock.isAlive === false) {
        sock.terminate();
        continue;
      }
      sock.isAlive = false;
      sock.ping();
    }
  }, 30000);

  wss.on('close', () => clearInterval(interval));
  return wss;
}

function authenticateSocket(ws: AuthedSocket, token: string): void {
  const authUser = getUserFromBearerToken(token);
  if (!authUser) {
    ws.send(JSON.stringify({ type: 'auth:error', error: 'Invalid session' }));
    return;
  }
  ws.userId = authUser.id;
  let set = userSockets.get(authUser.id);
  if (!set) {
    set = new Set();
    userSockets.set(authUser.id, set);
  }
  set.add(ws);

  const now = new Date().toISOString();
  db.prepare('UPDATE profiles SET online = 1, last_seen = ?, updated_at = ? WHERE user_id = ?').run(now, now, authUser.id);
  ws.send(JSON.stringify({ type: 'auth:ok', userId: authUser.id }));
  broadcastPresence(authUser.id, true, now);
}

function handleClientWsEvent(userId: string, type: string, payload: Record<string, unknown>): void {
  if (type === 'typing:start' || type === 'typing:stop') {
    const conversationId = String(payload.conversationId || '');
    if (!conversationId) return;
    const isMember = db.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(conversationId, userId);
    if (!isMember) return;
    broadcastToConversation(conversationId, {
      type,
      payload: { conversationId, userId },
    }, userId);
    return;
  }

  if (
    type === 'webrtc:ready' ||
    type === 'webrtc:offer' ||
    type === 'webrtc:answer' ||
    type === 'webrtc:ice'
  ) {
    const targetUserId = String(payload.targetUserId || '');
    const callId = String(payload.callId || '');
    if (!targetUserId || !callId) return;
    const participant = db.prepare('SELECT 1 FROM call_participants WHERE call_id = ? AND user_id = ?').get(callId, userId);
    const targetParticipant = db.prepare('SELECT 1 FROM call_participants WHERE call_id = ? AND user_id = ?').get(callId, targetUserId);
    if (!participant || !targetParticipant) return;
    sendToUser(targetUserId, {
      type,
      payload: { ...payload, fromUserId: userId },
    });
  }
}

export function sendToUser(userId: string, event: { type: string; payload: unknown }): void {
  const sockets = userSockets.get(userId);
  if (!sockets) return;
  const serialized = JSON.stringify(event);
  for (const sock of sockets) {
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(serialized);
    }
  }
}

export function sendToUsers(userIds: string[], event: { type: string; payload: unknown }, excludeUserId?: string): void {
  for (const uid of userIds) {
    if (excludeUserId && uid === excludeUserId) continue;
    sendToUser(uid, event);
  }
}

export function broadcastToConversation(conversationId: string, event: { type: string; payload: unknown }, excludeUserId?: string): void {
  const members = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?').all(conversationId) as { user_id: string }[];
  sendToUsers(members.map((m) => m.user_id), event, excludeUserId);
}

export function broadcastPresence(userId: string, online: boolean, lastSeen: string): void {
  const settings = db.prepare('SELECT online_visibility, last_seen_privacy FROM user_settings WHERE user_id = ?').get(userId) as { online_visibility: number; last_seen_privacy: string } | undefined;
  const visibleOnline = settings ? settings.online_visibility === 1 : true;
  const payload = {
    type: 'presence:update',
    payload: {
      userId,
      online: visibleOnline ? online : false,
      lastSeen: settings?.last_seen_privacy === 'nobody' ? null : lastSeen,
    },
  };
  const serialized = JSON.stringify(payload);
  for (const [otherUid, sockets] of userSockets.entries()) {
    if (otherUid === userId) continue;
    for (const sock of sockets) {
      if (sock.readyState === WebSocket.OPEN) {
        sock.send(serialized);
      }
    }
  }
}

export function scheduleCallTimeout(callId: string): void {
  clearCallTimeout(callId);
  const timer = setTimeout(() => {
    const call = db.prepare('SELECT id, caller_id, call_type, status FROM calls WHERE id = ?').get(callId) as {
      id: string;
      caller_id: string;
      call_type: string;
      status: string;
    } | undefined;
    if (!call || call.status !== 'ringing') return;

    const now = new Date().toISOString();
    db.prepare(`UPDATE calls SET status = 'missed', ended_at = ? WHERE id = ?`).run(now, callId);
    db.prepare(`UPDATE call_participants SET state = 'missed' WHERE call_id = ? AND state = 'ringing'`).run(callId);

    const participants = db.prepare('SELECT user_id FROM call_participants WHERE call_id = ?').all(callId) as { user_id: string }[];
    for (const p of participants) {
      if (p.user_id !== call.caller_id) {
        const notifId = `notif_${crypto.randomUUID()}`;
        db.prepare(`
          INSERT INTO notifications (id, user_id, type, title, body, ref_id, created_at)
          VALUES (?, ?, 'missed_call', 'Missed Call', ?, ?, ?)
        `).run(notifId, p.user_id, `Missed ${call.call_type} call`, callId, now);
        sendToUser(p.user_id, {
          type: 'notification:new',
          payload: { id: notifId, type: 'missed_call', title: 'Missed Call', body: `Missed ${call.call_type} call`, ref_id: callId, created_at: now },
        });
      }
      sendToUser(p.user_id, { type: 'call:missed', payload: { callId } });
    }
    callTimers.delete(callId);
  }, 45000);
  callTimers.set(callId, timer);
}

export function clearCallTimeout(callId: string): void {
  const existing = callTimers.get(callId);
  if (existing) {
    clearTimeout(existing);
    callTimers.delete(callId);
  }
}

export function isUserOnline(userId: string): boolean {
  return (userSockets.get(userId)?.size ?? 0) > 0;
}
