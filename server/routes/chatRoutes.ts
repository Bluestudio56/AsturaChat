import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { db } from '../db.ts';
import { requireAdmin, requireAuth, type AuthedRequest } from '../auth.ts';
import { generateAgoraToken, isAgoraConfigured } from '../agora.ts';
import {
  broadcastToConversation,
  clearCallTimeout,
  isUserOnline,
  scheduleCallTimeout,
  sendToUser,
  sendToUsers,
} from '../ws.ts';

import { isGmailSmtpConfigured, sendVerificationEmail } from '../email.ts';

export const chatRouter = express.Router();

const uploadsDir = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-m4v': '.m4v',
  'video/3gpp': '.3gp',
  'video/ogg': '.ogv',
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
};

const EXT_FALLBACK_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.3gp': 'video/3gpp',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

function isBlockedBetween(userA: string, userB: string): boolean {
  const row = db.prepare(`
    SELECT 1 FROM blocked_users
    WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)
    LIMIT 1
  `).get(userA, userB, userB, userA);
  return Boolean(row);
}

function createNotification(userId: string, type: string, title: string, body: string, refId = ''): void {
  const id = `notif_${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO notifications (id, user_id, type, title, body, ref_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, userId, type, title, body, refId, createdAt);
  sendToUser(userId, {
    type: 'notification:new',
    payload: { id, type, title, body, ref_id: refId, read_at: null, created_at: createdAt },
  });
}

function sanitizePeerProfile(targetUserId: string, viewerUserId: string) {
  const row = db.prepare(`
    SELECT u.id, u.username, u.invite_code, u.created_at,
           p.full_name, p.bio, p.avatar_url, p.online, p.last_seen, p.public_key_jwk,
           s.last_seen_privacy, s.profile_photo_privacy, s.online_visibility
    FROM users u
    JOIN profiles p ON p.user_id = u.id
    LEFT JOIN user_settings s ON s.user_id = u.id
    WHERE u.id = ? AND u.status = 'active'
  `).get(targetUserId) as {
    id: string;
    username: string;
    invite_code: string;
    created_at: string;
    full_name: string;
    bio: string;
    avatar_url: string;
    online: number;
    last_seen: string;
    public_key_jwk: string;
    last_seen_privacy: string | null;
    profile_photo_privacy: string | null;
    online_visibility: number | null;
  } | undefined;

  if (!row) return null;
  const isContact = Boolean(
    db.prepare('SELECT 1 FROM contacts WHERE owner_id = ? AND contact_user_id = ?').get(targetUserId, viewerUserId)
  );

  const canSeePhoto =
    row.id === viewerUserId ||
    row.profile_photo_privacy === 'everyone' ||
    (row.profile_photo_privacy === 'contacts' && isContact);

  const canSeeLastSeen =
    row.id === viewerUserId ||
    row.last_seen_privacy === 'everyone' ||
    (row.last_seen_privacy === 'contacts' && isContact);

  const canSeeOnline = row.id === viewerUserId || row.online_visibility !== 0;

  return {
    id: row.id,
    username: row.username,
    full_name: row.full_name,
    bio: row.bio,
    avatar_url: canSeePhoto ? row.avatar_url : '',
    online: canSeeOnline ? (isUserOnline(row.id) || row.online === 1) : false,
    last_seen: canSeeLastSeen ? row.last_seen : null,
    public_key_jwk: row.public_key_jwk,
    invite_code: row.invite_code,
    created_at: row.created_at,
  };
}

// =============================================================================
// MEDIA UPLOADS & SERVING
// =============================================================================

chatRouter.post('/media/upload', requireAuth, (req: AuthedRequest, res) => {
  try {
    const rawMime = String(req.body?.mimeType || '').split(';')[0].trim().toLowerCase();
    const originalName = String(req.body?.filename || 'file').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80);
    const dataBase64 = String(req.body?.dataBase64 || '');

    const origExt = path.extname(originalName).toLowerCase();
    const resolvedMime = MIME_EXTENSIONS[rawMime] ? rawMime : (EXT_FALLBACK_MIME[origExt] || '');
    const ext = MIME_EXTENSIONS[resolvedMime] || (EXT_FALLBACK_MIME[origExt] ? origExt : '');
    if (!ext || !resolvedMime) {
      res.status(400).json({ error: 'Unsupported file format. Please choose a JPG, PNG, WebP, GIF, MP4, MOV, WebM, audio, or document file.' });
      return;
    }

    const base64Clean = dataBase64.includes(',') ? dataBase64.split(',')[1] : dataBase64;
    const buffer = Buffer.from(base64Clean, 'base64');
    if (buffer.length === 0 || buffer.length > 35 * 1024 * 1024) {
      res.status(400).json({ error: 'File must be between 1 byte and 35 MB.' });
      return;
    }

    const savedName = `${crypto.randomUUID()}${ext}`;
    const fullPath = path.resolve(uploadsDir, savedName);
    if (!fullPath.startsWith(uploadsDir + path.sep)) {
      res.status(400).json({ error: 'Invalid upload path.' });
      return;
    }

    fs.writeFileSync(fullPath, buffer);
    res.status(201).json({
      url: `/api/media/${savedName}`,
      filename: originalName,
      size: buffer.length,
      mimeType: resolvedMime,
    });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({ error: 'Media upload failed.' });
  }
});

chatRouter.get('/media/:filename', (req, res) => {
  const safeName = path.basename(String(req.params.filename || ''));
  if (!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(safeName)) {
    res.status(400).json({ error: 'Invalid media filename.' });
    return;
  }
  const fullPath = path.resolve(uploadsDir, safeName);
  if (!fullPath.startsWith(uploadsDir + path.sep) || !fs.existsSync(fullPath)) {
    res.status(404).json({ error: 'Media not found.' });
    return;
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(fullPath);
});

// =============================================================================
// USERS, CONTACTS, BLOCKING, INVITE LINKS
// =============================================================================

chatRouter.get('/users/search', requireAuth, (req: AuthedRequest, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const userId = req.authUser!.id;
  const rows = db.prepare(`
    SELECT u.id
    FROM users u
    JOIN profiles p ON p.user_id = u.id
    WHERE u.id != ? AND u.status = 'active' AND u.email_verified = 1
      AND (? = '' OR lower(u.username) LIKE ? OR lower(u.email) LIKE ? OR lower(p.full_name) LIKE ?)
    LIMIT 30
  `).all(userId, q, `%${q}%`, `%${q}%`, `%${q}%`) as { id: string }[];

  const users = rows
    .filter((r) => !isBlockedBetween(userId, r.id))
    .map((r) => sanitizePeerProfile(r.id, userId))
    .filter(Boolean);

  res.json({ users });
});

chatRouter.get('/contacts', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const contactRows = db.prepare(`
    SELECT contact_user_id, nickname, created_at FROM contacts WHERE owner_id = ? ORDER BY created_at DESC
  `).all(userId) as { contact_user_id: string; nickname: string; created_at: string }[];

  const contacts = contactRows
    .map((c) => {
      const profile = sanitizePeerProfile(c.contact_user_id, userId);
      if (!profile) return null;
      return { ...profile, nickname: c.nickname, added_at: c.created_at };
    })
    .filter(Boolean);

  const requests = db.prepare(`
    SELECT cr.id, cr.from_user_id, cr.status, cr.created_at
    FROM contact_requests cr
    WHERE cr.to_user_id = ? AND cr.status = 'pending'
    ORDER BY cr.created_at DESC
  `).all(userId) as { id: string; from_user_id: string; status: string; created_at: string }[];

  const incomingRequests = requests.map((r) => ({
    ...r,
    from: sanitizePeerProfile(r.from_user_id, userId),
  }));

  const blockedRows = db.prepare(`
    SELECT b.blocked_id, b.created_at, u.username, p.full_name
    FROM blocked_users b
    JOIN users u ON u.id = b.blocked_id
    JOIN profiles p ON p.user_id = u.id
    WHERE b.blocker_id = ?
  `).all(userId);

  res.json({ contacts, incomingRequests, blockedUsers: blockedRows });
});

chatRouter.post('/contacts/add', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const targetUserId = String(req.body?.userId || '').trim();
  const nickname = String(req.body?.nickname || '').trim().slice(0, 60);

  if (!targetUserId || targetUserId === userId) {
    res.status(400).json({ error: 'Invalid contact user.' });
    return;
  }
  const target = db.prepare(`SELECT id FROM users WHERE id = ? AND status = 'active'`).get(targetUserId);
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (isBlockedBetween(userId, targetUserId)) {
    res.status(403).json({ error: 'Cannot add blocked user.' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(`
    INSERT OR IGNORE INTO contacts (owner_id, contact_user_id, nickname, created_at)
    VALUES (?, ?, ?, ?)
  `).run(userId, targetUserId, nickname, now);

  res.status(201).json({ contact: sanitizePeerProfile(targetUserId, userId) });
});

chatRouter.delete('/contacts/:contactUserId', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM contacts WHERE owner_id = ? AND contact_user_id = ?').run(req.authUser!.id, req.params.contactUserId);
  res.json({ ok: true });
});

chatRouter.post('/users/:userId/block', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const targetId = req.params.userId;
  if (targetId === userId) {
    res.status(400).json({ error: 'Cannot block yourself.' });
    return;
  }
  db.prepare('INSERT OR IGNORE INTO blocked_users (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)').run(
    userId,
    targetId,
    new Date().toISOString()
  );
  res.json({ blocked: true });
});

chatRouter.delete('/users/:userId/block', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?').run(req.authUser!.id, req.params.userId);
  res.json({ blocked: false });
});

chatRouter.post('/users/:userId/report', requireAuth, (req: AuthedRequest, res) => {
  const reason = String(req.body?.reason || '').trim().slice(0, 120);
  const details = String(req.body?.details || '').trim().slice(0, 1000);
  if (!reason) {
    res.status(400).json({ error: 'Please select a reason for this report.' });
    return;
  }
  const now = new Date().toISOString();
  const id = `rep_${crypto.randomUUID()}`;
  db.prepare(`
    INSERT INTO reports (id, reporter_id, target_user_id, reason, details, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'open', ?, ?)
  `).run(id, req.authUser!.id, req.params.userId, reason, details, now, now);
  res.status(201).json({ id, status: 'open' });
});

chatRouter.get('/invites/:code', requireAuth, (req: AuthedRequest, res) => {
  const code = String(req.params.code || '').trim().toUpperCase();
  const userMatch = db.prepare(`
    SELECT u.id, u.username, p.full_name, p.bio, p.avatar_url
    FROM users u JOIN profiles p ON p.user_id = u.id
    WHERE upper(u.invite_code) = ? AND u.status = 'active'
  `).get(code) as Record<string, unknown> | undefined;
  if (userMatch) {
    res.json({ kind: 'user', target: userMatch });
    return;
  }

  const groupMatch = db.prepare(`
    SELECT g.id, g.conversation_id, g.name, g.description, g.avatar_url,
           (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS member_count
    FROM groups g WHERE upper(g.invite_code) = ?
  `).get(code) as Record<string, unknown> | undefined;
  if (groupMatch) {
    res.json({ kind: 'group', target: groupMatch });
    return;
  }

  const commMatch = db.prepare(`
    SELECT c.id, c.name, c.description, c.banner_url, c.avatar_url,
           (SELECT COUNT(*) FROM community_members cm WHERE cm.community_id = c.id) AS member_count
    FROM communities c WHERE upper(c.invite_code) = ?
  `).get(code) as Record<string, unknown> | undefined;
  if (commMatch) {
    res.json({ kind: 'community', target: commMatch });
    return;
  }

  res.status(404).json({ error: 'Invite link not found or expired.' });
});

chatRouter.post('/invites/:code/accept', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const code = String(req.params.code || '').trim().toUpperCase();
  const now = new Date().toISOString();

  const userMatch = db.prepare(`SELECT id FROM users WHERE upper(invite_code) = ? AND status = 'active'`).get(code) as { id: string } | undefined;
  if (userMatch) {
    if (userMatch.id === userId) {
      res.status(400).json({ error: 'That is your own invite code.' });
      return;
    }
    db.prepare('INSERT OR IGNORE INTO contacts (owner_id, contact_user_id, nickname, created_at) VALUES (?, ?, \'\', ?)').run(userId, userMatch.id, now);
    db.prepare('INSERT OR IGNORE INTO contacts (owner_id, contact_user_id, nickname, created_at) VALUES (?, ?, \'\', ?)').run(userMatch.id, userId, now);
    const convId = findOrCreateDirectConversation(userId, userMatch.id);
    createNotification(userMatch.id, 'invite_accepted', 'New Connection', `@${req.authUser!.username} accepted your invite link.`, convId);
    res.json({ kind: 'user', conversationId: convId });
    return;
  }

  const groupMatch = db.prepare(`SELECT id, conversation_id, name FROM groups WHERE upper(invite_code) = ?`).get(code) as {
    id: string;
    conversation_id: string;
    name: string;
  } | undefined;
  if (groupMatch) {
    db.prepare(`INSERT OR IGNORE INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`).run(groupMatch.id, userId, now);
    db.prepare(`INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`).run(groupMatch.conversation_id, userId, now);
    res.json({ kind: 'group', conversationId: groupMatch.conversation_id });
    return;
  }

  const commMatch = db.prepare(`SELECT id, name FROM communities WHERE upper(invite_code) = ?`).get(code) as { id: string; name: string } | undefined;
  if (commMatch) {
    db.prepare(`INSERT OR IGNORE INTO community_members (community_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`).run(commMatch.id, userId, now);
    const channels = db.prepare('SELECT id FROM conversations WHERE community_id = ?').all(commMatch.id) as { id: string }[];
    for (const ch of channels) {
      db.prepare(`INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`).run(ch.id, userId, now);
    }
    res.json({ kind: 'community', communityId: commMatch.id });
    return;
  }

  res.status(404).json({ error: 'Invite link not found.' });
});

// =============================================================================
// CONVERSATIONS, GROUPS, AND MESSAGING
// =============================================================================

function findOrCreateDirectConversation(userA: string, userB: string): string {
  const existing = db.prepare(`
    SELECT c.id FROM conversations c
    JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = ?
    JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = ?
    WHERE c.type = 'direct'
    LIMIT 1
  `).get(userA, userB) as { id: string } | undefined;

  if (existing) return existing.id;

  const convId = `conv_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO conversations (id, type, created_by, created_at, updated_at)
    VALUES (?, 'direct', ?, ?, ?)
  `).run(convId, userA, now, now);
  db.prepare(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`).run(convId, userA, now);
  db.prepare(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`).run(convId, userB, now);
  return convId;
}

chatRouter.get('/conversations', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const rows = db.prepare(`
    SELECT c.*, cm.role AS my_role, cm.muted, cm.archived, cm.pinned, cm.unread_count
    FROM conversations c
    JOIN conversation_members cm ON cm.conversation_id = c.id
    WHERE cm.user_id = ?
    ORDER BY cm.pinned DESC, c.updated_at DESC
  `).all(userId) as Array<{
    id: string;
    type: string;
    title: string;
    description: string;
    avatar_url: string;
    community_id: string | null;
    invite_code: string | null;
    disappearing_seconds: number;
    is_announcement: number;
    created_by: string;
    created_at: string;
    updated_at: string;
    my_role: string;
    muted: number;
    archived: number;
    pinned: number;
    unread_count: number;
  }>;

  const enriched = rows.map((conv) => {
    const membersRaw = db.prepare(`
      SELECT user_id, role FROM conversation_members WHERE conversation_id = ?
    `).all(conv.id) as { user_id: string; role: string }[];

    const members = membersRaw
      .map((m) => {
        const profile = sanitizePeerProfile(m.user_id, userId);
        return profile ? { ...profile, role: m.role } : null;
      })
      .filter(Boolean);

    const peer = conv.type === 'direct'
      ? members.find((m) => m && m.id !== userId) || null
      : null;

    const lastMessage = db.prepare(`
      SELECT m.id, m.sender_id, m.message_type, m.body, m.deleted_for_everyone, m.created_at, p.full_name AS sender_name
      FROM messages m
      JOIN profiles p ON p.user_id = m.sender_id
      LEFT JOIN message_deletions md ON md.message_id = m.id AND md.user_id = ?
      WHERE m.conversation_id = ? AND md.message_id IS NULL
      ORDER BY m.created_at DESC LIMIT 1
    `).get(userId, conv.id);

    return {
      ...conv,
      peer,
      members,
      lastMessage: lastMessage || null,
    };
  });

  res.json({ conversations: enriched });
});

chatRouter.post('/conversations/direct', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const peerUserId = String(req.body?.peerUserId || '').trim();
  if (!peerUserId || peerUserId === userId) {
    res.status(400).json({ error: 'Select another AsturaChat user.' });
    return;
  }
  if (isBlockedBetween(userId, peerUserId)) {
    res.status(403).json({ error: 'Messaging is unavailable with a blocked user.' });
    return;
  }
  const peer = db.prepare(`SELECT id FROM users WHERE id = ? AND status = 'active'`).get(peerUserId);
  if (!peer) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const conversationId = findOrCreateDirectConversation(userId, peerUserId);
  res.json({ conversationId });
});

chatRouter.post('/conversations/group', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const name = String(req.body?.name || '').trim().slice(0, 100);
  const description = String(req.body?.description || '').trim().slice(0, 400);
  const avatarUrl = String(req.body?.avatarUrl || '').trim().slice(0, 500);
  const memberIds = Array.isArray(req.body?.memberIds) ? (req.body.memberIds as string[]) : [];

  if (name.length < 2) {
    res.status(400).json({ error: 'Group name must be at least 2 characters.' });
    return;
  }

  const now = new Date().toISOString();
  const convId = `conv_${crypto.randomUUID()}`;
  const groupId = `grp_${crypto.randomUUID()}`;
  const inviteCode = `GRP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  db.prepare(`
    INSERT INTO conversations (id, type, title, description, avatar_url, invite_code, created_by, created_at, updated_at)
    VALUES (?, 'group', ?, ?, ?, ?, ?, ?, ?)
  `).run(convId, name, description, avatarUrl, inviteCode, userId, now, now);

  db.prepare(`
    INSERT INTO groups (id, conversation_id, name, description, avatar_url, invite_code, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(groupId, convId, name, description, avatarUrl, inviteCode, userId, now);

  db.prepare(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`).run(convId, userId, now);
  db.prepare(`INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`).run(groupId, userId, now);

  const uniqueMembers = Array.from(new Set(memberIds)).filter((id) => id && id !== userId);
  for (const mId of uniqueMembers) {
    const exists = db.prepare(`SELECT 1 FROM users WHERE id = ? AND status = 'active'`).get(mId);
    if (!exists || isBlockedBetween(userId, mId)) continue;
    db.prepare(`INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`).run(convId, mId, now);
    db.prepare(`INSERT OR IGNORE INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`).run(groupId, mId, now);
    createNotification(mId, 'group_invite', 'Added to Group', `You were added to ${name}`, convId);
  }

  res.status(201).json({ conversationId: convId, groupId, inviteCode });
});

chatRouter.patch('/conversations/:id', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const convId = req.params.id;
  const member = db.prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, userId) as { role: string } | undefined;
  if (!member) {
    res.status(403).json({ error: 'Not a member of this conversation.' });
    return;
  }

  if (typeof req.body?.muted === 'boolean') {
    db.prepare('UPDATE conversation_members SET muted = ? WHERE conversation_id = ? AND user_id = ?').run(req.body.muted ? 1 : 0, convId, userId);
  }
  if (typeof req.body?.archived === 'boolean') {
    db.prepare('UPDATE conversation_members SET archived = ? WHERE conversation_id = ? AND user_id = ?').run(req.body.archived ? 1 : 0, convId, userId);
  }
  if (typeof req.body?.pinned === 'boolean') {
    db.prepare('UPDATE conversation_members SET pinned = ? WHERE conversation_id = ? AND user_id = ?').run(req.body.pinned ? 1 : 0, convId, userId);
  }
  if (req.body?.markUnread === true) {
    db.prepare('UPDATE conversation_members SET unread_count = CASE WHEN unread_count = 0 THEN 1 ELSE unread_count END WHERE conversation_id = ? AND user_id = ?').run(convId, userId);
  } else if (req.body?.markUnread === false) {
    db.prepare('UPDATE conversation_members SET unread_count = 0, last_read_at = ? WHERE conversation_id = ? AND user_id = ?').run(new Date().toISOString(), convId, userId);
  }
  if (typeof req.body?.disappearingSeconds === 'number' && (member.role === 'owner' || member.role === 'admin' || req.body.disappearingSeconds >= 0)) {
    db.prepare('UPDATE conversations SET disappearing_seconds = ? WHERE id = ?').run(Math.max(0, Math.floor(req.body.disappearingSeconds)), convId);
  }
  if (typeof req.body?.title === 'string' && (member.role === 'owner' || member.role === 'admin')) {
    const cleanTitle = req.body.title.trim().slice(0, 100);
    if (cleanTitle) {
      db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(cleanTitle, convId);
      db.prepare('UPDATE groups SET name = ? WHERE conversation_id = ?').run(cleanTitle, convId);
    }
  }
  if (req.body?.clearChat === true) {
    const now = new Date().toISOString();
    const msgs = db.prepare('SELECT id FROM messages WHERE conversation_id = ?').all(convId) as { id: string }[];
    const stmt = db.prepare('INSERT OR IGNORE INTO message_deletions (message_id, user_id, deleted_at) VALUES (?, ?, ?)');
    for (const m of msgs) stmt.run(m.id, userId, now);
  }

  res.json({ ok: true });
});

chatRouter.post('/conversations/:id/members', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const convId = req.params.id;
  const targetUserId = String(req.body?.userId || '');
  const member = db.prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, userId) as { role: string } | undefined;
  if (!member || (member.role !== 'owner' && member.role !== 'admin')) {
    res.status(403).json({ error: 'Group administrator privileges required.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare(`INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`).run(convId, targetUserId, now);
  const group = db.prepare('SELECT id, name FROM groups WHERE conversation_id = ?').get(convId) as { id: string; name: string } | undefined;
  if (group) {
    db.prepare(`INSERT OR IGNORE INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`).run(group.id, targetUserId, now);
    createNotification(targetUserId, 'group_invite', 'Group Invitation', `You were added to ${group.name}`, convId);
  }
  res.json({ ok: true });
});

chatRouter.patch('/conversations/:id/members/:targetUserId', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const convId = req.params.id;
  const targetUserId = req.params.targetUserId;
  const role = req.body?.role === 'admin' ? 'admin' : 'member';
  const myMembership = db.prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, userId) as { role: string } | undefined;
  if (!myMembership || (myMembership.role !== 'owner' && myMembership.role !== 'admin')) {
    res.status(403).json({ error: 'Admin permission required.' });
    return;
  }
  db.prepare('UPDATE conversation_members SET role = ? WHERE conversation_id = ? AND user_id = ?').run(role, convId, targetUserId);
  res.json({ ok: true });
});

chatRouter.delete('/conversations/:id/members/:targetUserId', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const convId = req.params.id;
  const targetUserId = req.params.targetUserId;
  const myMembership = db.prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, userId) as { role: string } | undefined;
  if (!myMembership) {
    res.status(403).json({ error: 'Not a member.' });
    return;
  }
  if (targetUserId !== userId && myMembership.role !== 'owner' && myMembership.role !== 'admin') {
    res.status(403).json({ error: 'Admin permission required to remove other members.' });
    return;
  }
  db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(convId, targetUserId);
  const group = db.prepare('SELECT id FROM groups WHERE conversation_id = ?').get(convId) as { id: string } | undefined;
  if (group) {
    db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(group.id, targetUserId);
  }
  res.json({ ok: true });
});

function formatMessageRow(row: Record<string, unknown>, currentUserId: string) {
  const reactions = db.prepare(`
    SELECT emoji, user_id FROM message_reactions WHERE message_id = ?
  `).all(row.id) as { emoji: string; user_id: string }[];

  const receipts = db.prepare(`
    SELECT user_id, status FROM message_receipts WHERE message_id = ? AND user_id != ?
  `).all(row.id, row.sender_id) as { user_id: string; status: string }[];

  const starred = Boolean(db.prepare('SELECT 1 FROM message_stars WHERE message_id = ? AND user_id = ?').get(row.id, currentUserId));

  let replyTo = null;
  if (row.reply_to_id) {
    replyTo = db.prepare(`
      SELECT m.id, m.body, m.message_type, p.full_name AS sender_name
      FROM messages m JOIN profiles p ON p.user_id = m.sender_id
      WHERE m.id = ?
    `).get(row.reply_to_id) || null;
  }

  let deliveryStatus = 'sent';
  if (receipts.some((r) => r.status === 'read')) deliveryStatus = 'read';
  else if (receipts.some((r) => r.status === 'delivered')) deliveryStatus = 'delivered';

  return {
    ...row,
    reactions,
    starred,
    replyTo,
    deliveryStatus,
  };
}

chatRouter.get('/conversations/:id/messages', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const convId = req.params.id;
  const isMember = db.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, userId);
  if (!isMember) {
    res.status(403).json({ error: 'Not a member of this conversation.' });
    return;
  }

  const now = new Date().toISOString();
  const limit = Math.min(100, Math.max(10, Number(req.query.limit || 60)));
  const rows = db.prepare(`
    SELECT m.*, p.full_name AS sender_name, p.avatar_url AS sender_avatar, u.username AS sender_username
    FROM messages m
    JOIN profiles p ON p.user_id = m.sender_id
    JOIN users u ON u.id = m.sender_id
    LEFT JOIN message_deletions md ON md.message_id = m.id AND md.user_id = ?
    WHERE m.conversation_id = ?
      AND md.message_id IS NULL
      AND (m.expires_at IS NULL OR m.expires_at > ?)
    ORDER BY m.created_at ASC
    LIMIT ?
  `).all(userId, convId, now, limit) as Array<Record<string, unknown>>;

  const messages = rows.map((r) => formatMessageRow(r, userId));
  res.json({ messages });
});

chatRouter.post('/conversations/:id/messages', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const convId = req.params.id;
  const membership = db.prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, userId) as { role: string } | undefined;
  if (!membership) {
    res.status(403).json({ error: 'Not a member of this conversation.' });
    return;
  }

  const conv = db.prepare('SELECT id, type, title, is_announcement, disappearing_seconds FROM conversations WHERE id = ?').get(convId) as {
    id: string;
    type: string;
    title: string;
    is_announcement: number;
    disappearing_seconds: number;
  };

  if (conv.is_announcement === 1 && membership.role === 'member') {
    res.status(403).json({ error: 'Only community administrators can post in Announcements.' });
    return;
  }

  if (conv.type === 'direct') {
    const other = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?').get(convId, userId) as { user_id: string } | undefined;
    if (other && isBlockedBetween(userId, other.user_id)) {
      res.status(403).json({ error: 'Cannot message a blocked user.' });
      return;
    }
  }

  const messageType = String(req.body?.messageType || 'text');
  const body = String(req.body?.body || '').slice(0, 10000);
  const mediaUrl = String(req.body?.mediaUrl || '').slice(0, 500);
  const mediaName = String(req.body?.mediaName || '').slice(0, 200);
  const mediaSize = Number(req.body?.mediaSize || 0);
  const mediaMime = String(req.body?.mediaMime || '').slice(0, 120);
  const encryptedPayload = String(req.body?.encryptedPayload || '').slice(0, 12000);
  const replyToId = req.body?.replyToId ? String(req.body.replyToId) : null;
  const forwardedFromId = req.body?.forwardedFromId ? String(req.body.forwardedFromId) : null;

  if (!body.trim() && !mediaUrl && !encryptedPayload) {
    res.status(400).json({ error: 'Message cannot be empty.' });
    return;
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = conv.disappearing_seconds > 0
    ? new Date(now.getTime() + conv.disappearing_seconds * 1000).toISOString()
    : null;
  const msgId = `msg_${crypto.randomUUID()}`;

  db.prepare(`
    INSERT INTO messages (id, conversation_id, sender_id, message_type, body, media_url, media_name, media_size, media_mime, encrypted_payload, reply_to_id, forwarded_from_id, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(msgId, convId, userId, messageType, body, mediaUrl, mediaName, mediaSize, mediaMime, encryptedPayload, replyToId, forwardedFromId, expiresAt, nowIso);

  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(nowIso, convId);
  db.prepare('UPDATE conversation_members SET unread_count = unread_count + 1 WHERE conversation_id = ? AND user_id != ?').run(convId, userId);

  const members = db.prepare('SELECT user_id, muted FROM conversation_members WHERE conversation_id = ? AND user_id != ?').all(convId, userId) as {
    user_id: string;
    muted: number;
  }[];

  for (const m of members) {
    const status = isUserOnline(m.user_id) ? 'delivered' : 'sent';
    db.prepare('INSERT OR REPLACE INTO message_receipts (message_id, user_id, status, updated_at) VALUES (?, ?, ?, ?)').run(msgId, m.user_id, status, nowIso);
    if (m.muted === 0) {
      createNotification(
        m.user_id,
        conv.type === 'direct' ? 'new_message' : 'group_message',
        conv.title || req.authUser!.username,
        messageType === 'text' ? body.slice(0, 100) : `Sent a ${messageType}`,
        convId
      );
    }
  }

  const row = db.prepare(`
    SELECT m.*, p.full_name AS sender_name, p.avatar_url AS sender_avatar, u.username AS sender_username
    FROM messages m
    JOIN profiles p ON p.user_id = m.sender_id
    JOIN users u ON u.id = m.sender_id
    WHERE m.id = ?
  `).get(msgId) as Record<string, unknown>;

  const formatted = formatMessageRow(row, userId);
  broadcastToConversation(convId, { type: 'message:new', payload: formatted });

  res.status(201).json({ message: formatted });
});

chatRouter.patch('/messages/:id', requireAuth, (req: AuthedRequest, res) => {
  const msg = db.prepare('SELECT id, conversation_id, sender_id, deleted_for_everyone FROM messages WHERE id = ?').get(req.params.id) as {
    id: string;
    conversation_id: string;
    sender_id: string;
    deleted_for_everyone: number;
  } | undefined;
  if (!msg || msg.sender_id !== req.authUser!.id || msg.deleted_for_everyone === 1) {
    res.status(403).json({ error: 'Cannot edit this message.' });
    return;
  }
  const body = String(req.body?.body || '').trim().slice(0, 10000);
  if (!body) {
    res.status(400).json({ error: 'Message text cannot be empty.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE messages SET body = ?, edited_at = ? WHERE id = ?').run(body, now, msg.id);
  broadcastToConversation(msg.conversation_id, { type: 'message:updated', payload: { id: msg.id, conversation_id: msg.conversation_id, body, edited_at: now } });
  res.json({ ok: true, edited_at: now });
});

chatRouter.delete('/messages/:id', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const scope = req.query.scope === 'everyone' ? 'everyone' : 'me';
  const msg = db.prepare('SELECT id, conversation_id, sender_id FROM messages WHERE id = ?').get(req.params.id) as {
    id: string;
    conversation_id: string;
    sender_id: string;
  } | undefined;

  if (!msg) {
    res.status(404).json({ error: 'Message not found.' });
    return;
  }

  if (scope === 'everyone') {
    if (msg.sender_id !== userId) {
      res.status(403).json({ error: 'Only the sender can delete for everyone.' });
      return;
    }
    db.prepare(`UPDATE messages SET deleted_for_everyone = 1, body = 'This message was deleted', media_url = '' WHERE id = ?`).run(msg.id);
    broadcastToConversation(msg.conversation_id, {
      type: 'message:deleted',
      payload: { id: msg.id, conversation_id: msg.conversation_id, scope: 'everyone' },
    });
  } else {
    db.prepare('INSERT OR IGNORE INTO message_deletions (message_id, user_id, deleted_at) VALUES (?, ?, ?)').run(msg.id, userId, new Date().toISOString());
  }
  res.json({ ok: true });
});

chatRouter.post('/messages/:id/react', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const emoji = String(req.body?.emoji || '').trim().slice(0, 16);
  const msg = db.prepare('SELECT id, conversation_id FROM messages WHERE id = ?').get(req.params.id) as { id: string; conversation_id: string } | undefined;
  if (!msg || !emoji) {
    res.status(400).json({ error: 'Invalid reaction.' });
    return;
  }
  const existing = db.prepare('SELECT 1 FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').get(msg.id, userId, emoji);
  if (existing) {
    db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').run(msg.id, userId, emoji);
  } else {
    db.prepare('INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').run(msg.id, userId, emoji, new Date().toISOString());
  }
  const reactions = db.prepare('SELECT emoji, user_id FROM message_reactions WHERE message_id = ?').all(msg.id);
  broadcastToConversation(msg.conversation_id, {
    type: 'message:reaction',
    payload: { id: msg.id, conversation_id: msg.conversation_id, reactions },
  });
  res.json({ reactions });
});

chatRouter.post('/messages/:id/pin', requireAuth, (req: AuthedRequest, res) => {
  const msg = db.prepare('SELECT id, conversation_id, pinned FROM messages WHERE id = ?').get(req.params.id) as { id: string; conversation_id: string; pinned: number } | undefined;
  if (!msg) {
    res.status(404).json({ error: 'Message not found.' });
    return;
  }
  const nextPinned = msg.pinned === 1 ? 0 : 1;
  db.prepare('UPDATE messages SET pinned = ? WHERE id = ?').run(nextPinned, msg.id);
  broadcastToConversation(msg.conversation_id, { type: 'message:pinned', payload: { id: msg.id, conversation_id: msg.conversation_id, pinned: nextPinned } });
  res.json({ pinned: nextPinned });
});

chatRouter.post('/messages/:id/star', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const exists = db.prepare('SELECT 1 FROM message_stars WHERE message_id = ? AND user_id = ?').get(req.params.id, userId);
  if (exists) {
    db.prepare('DELETE FROM message_stars WHERE message_id = ? AND user_id = ?').run(req.params.id, userId);
    res.json({ starred: false });
  } else {
    db.prepare('INSERT INTO message_stars (message_id, user_id, created_at) VALUES (?, ?, ?)').run(req.params.id, userId, new Date().toISOString());
    res.json({ starred: true });
  }
});

chatRouter.post('/conversations/:id/read', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const convId = req.params.id;
  const now = new Date().toISOString();
  db.prepare('UPDATE conversation_members SET unread_count = 0, last_read_at = ? WHERE conversation_id = ? AND user_id = ?').run(now, convId, userId);

  const settings = db.prepare('SELECT read_receipts FROM user_settings WHERE user_id = ?').get(userId) as { read_receipts: number } | undefined;
  if (!settings || settings.read_receipts === 1) {
    db.prepare(`
      UPDATE message_receipts SET status = 'read', updated_at = ?
      WHERE user_id = ? AND message_id IN (SELECT id FROM messages WHERE conversation_id = ? AND sender_id != ?)
    `).run(now, userId, convId, userId);
    broadcastToConversation(convId, { type: 'message:receipt', payload: { conversationId: convId, userId, status: 'read' } }, userId);
  }
  res.json({ ok: true });
});

// =============================================================================
// STATUSES / UPDATES (24-HOUR EXPIRATION)
// =============================================================================

chatRouter.get('/statuses', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const now = new Date().toISOString();
  const rows = db.prepare(`
    SELECT s.*, p.full_name, p.avatar_url, u.username
    FROM status_updates s
    JOIN profiles p ON p.user_id = s.user_id
    JOIN users u ON u.id = s.user_id
    WHERE s.expires_at > ?
    ORDER BY s.created_at DESC
  `).all(now) as Array<Record<string, unknown>>;

  const visible = rows
    .filter((s) => !isBlockedBetween(userId, String(s.user_id)))
    .map((s) => {
      const viewers = db.prepare(`
        SELECT sv.viewer_id, sv.reaction, sv.viewed_at, p.full_name, p.avatar_url
        FROM status_views sv JOIN profiles p ON p.user_id = sv.viewer_id
        WHERE sv.status_id = ?
        ORDER BY sv.viewed_at DESC
      `).all(s.id);
      const likesRow = db.prepare('SELECT COUNT(*) AS cnt FROM status_likes WHERE status_id = ?').get(s.id) as { cnt: number };
      const likedByMe = Boolean(db.prepare('SELECT 1 FROM status_likes WHERE status_id = ? AND user_id = ?').get(s.id, userId));
      return { ...s, viewers, likes_count: likesRow.cnt, liked_by_me: likedByMe };
    });

  res.json({ statuses: visible });
});

chatRouter.post('/statuses', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const kind = ['text', 'photo', 'video', 'voice'].includes(String(req.body?.kind)) ? String(req.body.kind) : 'text';
  const content = String(req.body?.content || '').slice(0, 1000);
  const mediaUrl = String(req.body?.mediaUrl || '').slice(0, 500);
  const caption = String(req.body?.caption || '').slice(0, 500);
  const backgroundColor = String(req.body?.backgroundColor || '#15120B').slice(0, 32);
  const privacy = String(req.body?.privacy || 'contacts').slice(0, 24);

  if (!content && !mediaUrl) {
    res.status(400).json({ error: 'Status requires text or media.' });
    return;
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const id = `stat_${crypto.randomUUID()}`;
  db.prepare(`
    INSERT INTO status_updates (id, user_id, kind, content, media_url, caption, background_color, privacy, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, userId, kind, content, mediaUrl, caption, backgroundColor, privacy, expiresAt, now.toISOString());

  const created = db.prepare(`
    SELECT s.*, p.full_name, p.avatar_url, u.username
    FROM status_updates s JOIN profiles p ON p.user_id = s.user_id JOIN users u ON u.id = s.user_id
    WHERE s.id = ?
  `).get(id);

  res.status(201).json({ status: { ...(created as Record<string, unknown>), viewers: [], likes_count: 0, liked_by_me: false } });
});

chatRouter.post('/statuses/:id/view', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const reaction = String(req.body?.reaction || '').slice(0, 16);
  const now = new Date().toISOString();
  const existing = db.prepare('SELECT reaction FROM status_views WHERE status_id = ? AND viewer_id = ?').get(req.params.id, userId) as { reaction: string } | undefined;
  if (existing) {
    if (reaction) {
      db.prepare('UPDATE status_views SET reaction = ?, viewed_at = ? WHERE status_id = ? AND viewer_id = ?').run(reaction, now, req.params.id, userId);
    }
  } else {
    db.prepare('INSERT INTO status_views (status_id, viewer_id, reaction, viewed_at) VALUES (?, ?, ?, ?)').run(req.params.id, userId, reaction, now);
  }
  res.json({ ok: true });
});

chatRouter.post('/statuses/:id/like', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const statusId = req.params.id;
  const status = db.prepare('SELECT id, user_id FROM status_updates WHERE id = ?').get(statusId) as { id: string; user_id: string } | undefined;
  if (!status) {
    res.status(404).json({ error: 'Status update not found.' });
    return;
  }
  const existing = db.prepare('SELECT 1 FROM status_likes WHERE status_id = ? AND user_id = ?').get(statusId, userId);
  let liked = false;
  if (existing) {
    db.prepare('DELETE FROM status_likes WHERE status_id = ? AND user_id = ?').run(statusId, userId);
    liked = false;
  } else {
    db.prepare('INSERT INTO status_likes (status_id, user_id, created_at) VALUES (?, ?, ?)').run(statusId, userId, new Date().toISOString());
    liked = true;
    if (status.user_id !== userId) {
      createNotification(status.user_id, 'status_like', 'Status Liked', `@${req.authUser!.username} liked your status update.`, statusId);
    }
  }
  const likesRow = db.prepare('SELECT COUNT(*) AS cnt FROM status_likes WHERE status_id = ?').get(statusId) as { cnt: number };
  res.json({ liked, likes_count: likesRow.cnt });
});

chatRouter.delete('/statuses/:id', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM status_updates WHERE id = ? AND user_id = ?').run(req.params.id, req.authUser!.id);
  res.json({ ok: true });
});

// =============================================================================
// COMMUNITIES
// =============================================================================

chatRouter.get('/communities', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const rows = db.prepare(`
    SELECT c.*,
           (SELECT COUNT(*) FROM community_members cm WHERE cm.community_id = c.id) AS member_count,
           (SELECT role FROM community_members cm WHERE cm.community_id = c.id AND cm.user_id = ?) AS my_role
    FROM communities c
    WHERE c.visibility = 'public' OR EXISTS (
      SELECT 1 FROM community_members cm WHERE cm.community_id = c.id AND cm.user_id = ?
    )
    ORDER BY c.created_at DESC
  `).all(userId, userId) as Array<Record<string, unknown>>;

  const communities = rows.map((comm) => {
    const channels = db.prepare(`
      SELECT id, title, description, is_announcement, updated_at
      FROM conversations WHERE community_id = ?
      ORDER BY is_announcement DESC, created_at ASC
    `).all(comm.id);
    const members = db.prepare(`
      SELECT cm.user_id, cm.role, p.full_name, p.avatar_url, u.username
      FROM community_members cm
      JOIN profiles p ON p.user_id = cm.user_id
      JOIN users u ON u.id = cm.user_id
      WHERE cm.community_id = ?
      LIMIT 50
    `).all(comm.id);
    return { ...comm, channels, members };
  });

  res.json({ communities });
});

chatRouter.post('/communities', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const name = String(req.body?.name || '').trim().slice(0, 100);
  const description = String(req.body?.description || '').trim().slice(0, 500);
  const visibility = req.body?.visibility === 'private' ? 'private' : 'public';

  if (name.length < 2) {
    res.status(400).json({ error: 'Community name must be at least 2 characters.' });
    return;
  }

  const now = new Date().toISOString();
  const commId = `comm_${crypto.randomUUID()}`;
  const inviteCode = `COM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  db.prepare(`
    INSERT INTO communities (id, name, description, invite_code, visibility, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(commId, name, description, inviteCode, visibility, userId, now);

  db.prepare(`
    INSERT INTO community_members (community_id, user_id, role, joined_at)
    VALUES (?, ?, 'owner', ?)
  `).run(commId, userId, now);

  const announceId = `conv_${crypto.randomUUID()}`;
  const generalId = `conv_${crypto.randomUUID()}`;

  db.prepare(`
    INSERT INTO conversations (id, type, title, description, community_id, is_announcement, created_by, created_at, updated_at)
    VALUES (?, 'community_channel', ?, 'Official community announcements', ?, 1, ?, ?, ?)
  `).run(announceId, `${name} · Announcements`, commId, userId, now, now);

  db.prepare(`
    INSERT INTO conversations (id, type, title, description, community_id, is_announcement, created_by, created_at, updated_at)
    VALUES (?, 'community_channel', ?, 'Open community discussion', ?, 0, ?, ?, ?)
  `).run(generalId, `${name} · General`, commId, userId, now, now);

  db.prepare(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`).run(announceId, userId, now);
  db.prepare(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`).run(generalId, userId, now);

  res.status(201).json({ communityId: commId, inviteCode });
});

chatRouter.post('/communities/:id/channels', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const commId = req.params.id;
  const member = db.prepare('SELECT role FROM community_members WHERE community_id = ? AND user_id = ?').get(commId, userId) as { role: string } | undefined;
  if (!member || (member.role !== 'owner' && member.role !== 'admin')) {
    res.status(403).json({ error: 'Community administrator permission required.' });
    return;
  }

  const title = String(req.body?.title || '').trim().slice(0, 100);
  const description = String(req.body?.description || '').trim().slice(0, 300);
  if (title.length < 2) {
    res.status(400).json({ error: 'Channel name must be at least 2 characters.' });
    return;
  }

  const now = new Date().toISOString();
  const convId = `conv_${crypto.randomUUID()}`;
  db.prepare(`
    INSERT INTO conversations (id, type, title, description, community_id, is_announcement, created_by, created_at, updated_at)
    VALUES (?, 'community_channel', ?, ?, ?, 0, ?, ?, ?)
  `).run(convId, title, description, commId, userId, now, now);

  const commMembers = db.prepare('SELECT user_id, role FROM community_members WHERE community_id = ?').all(commId) as { user_id: string; role: string }[];
  const insertMember = db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)');
  for (const m of commMembers) {
    insertMember.run(convId, m.user_id, m.role, now);
  }

  res.status(201).json({ channelId: convId });
});

chatRouter.post('/communities/:id/join', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const commId = req.params.id;
  const comm = db.prepare('SELECT id, visibility FROM communities WHERE id = ?').get(commId) as { id: string; visibility: string } | undefined;
  if (!comm) {
    res.status(404).json({ error: 'Community not found.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare(`INSERT OR IGNORE INTO community_members (community_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`).run(commId, userId, now);
  const channels = db.prepare('SELECT id FROM conversations WHERE community_id = ?').all(commId) as { id: string }[];
  for (const ch of channels) {
    db.prepare(`INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`).run(ch.id, userId, now);
  }
  res.json({ joined: true });
});

chatRouter.post('/communities/:id/leave', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const commId = req.params.id;
  db.prepare('DELETE FROM community_members WHERE community_id = ? AND user_id = ?').run(commId, userId);
  db.prepare(`
    DELETE FROM conversation_members WHERE user_id = ? AND conversation_id IN (SELECT id FROM conversations WHERE community_id = ?)
  `).run(userId, commId);
  res.json({ left: true });
});

// =============================================================================
// REAL-TIME VOICE & VIDEO CALLS (AGORA + WEBRTC SIGNALING)
// =============================================================================

chatRouter.get('/calls', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const rows = db.prepare(`
    SELECT c.*
    FROM calls c
    JOIN call_participants cp ON cp.call_id = c.id
    WHERE cp.user_id = ?
    ORDER BY c.created_at DESC
    LIMIT 60
  `).all(userId) as Array<Record<string, unknown>>;

  const calls = rows.map((call) => {
    const participants = db.prepare(`
      SELECT cp.user_id, cp.role, cp.state, p.full_name, p.avatar_url, u.username
      FROM call_participants cp
      JOIN profiles p ON p.user_id = cp.user_id
      JOIN users u ON u.id = cp.user_id
      WHERE cp.call_id = ?
    `).all(call.id);
    return { ...call, participants };
  });

  res.json({ calls, agoraConfigured: isAgoraConfigured() });
});

chatRouter.post('/calls/initiate', requireAuth, (req: AuthedRequest, res) => {
  const callerId = req.authUser!.id;
  const callType = req.body?.callType === 'video' ? 'video' : 'voice';
  const conversationId = req.body?.conversationId ? String(req.body.conversationId) : null;
  const targetUserIds = Array.isArray(req.body?.targetUserIds) ? (req.body.targetUserIds as string[]) : [];

  const uniqueTargets = Array.from(new Set(targetUserIds)).filter((id) => id && id !== callerId && !isBlockedBetween(callerId, id));
  if (uniqueTargets.length === 0) {
    res.status(400).json({ error: 'Select at least one recipient to call.' });
    return;
  }

  const callId = `call_${crypto.randomUUID()}`;
  const channelName = `astura_${crypto.randomBytes(6).toString('hex')}`;
  const isGroup = uniqueTargets.length > 1 ? 1 : 0;
  const provider = isAgoraConfigured() ? 'agora' : 'webrtc';
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO calls (id, channel_name, call_type, is_group, conversation_id, caller_id, status, provider, started_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'ringing', ?, ?, ?)
  `).run(callId, channelName, callType, isGroup, conversationId, callerId, provider, now, now);

  db.prepare(`
    INSERT INTO call_participants (call_id, user_id, role, state, joined_at)
    VALUES (?, ?, 'host', 'joined', ?)
  `).run(callId, callerId, now);

  for (const tid of uniqueTargets) {
    db.prepare(`
      INSERT INTO call_participants (call_id, user_id, role, state)
      VALUES (?, ?, 'participant', 'ringing')
    `).run(callId, tid);
  }

  const callerProfile = sanitizePeerProfile(callerId, callerId);
  const participants = db.prepare(`
    SELECT cp.user_id, cp.role, cp.state, p.full_name, p.avatar_url, u.username
    FROM call_participants cp
    JOIN profiles p ON p.user_id = cp.user_id
    JOIN users u ON u.id = cp.user_id
    WHERE cp.call_id = ?
  `).all(callId);

  const callPayload = {
    id: callId,
    channel_name: channelName,
    call_type: callType,
    is_group: isGroup,
    conversation_id: conversationId,
    caller_id: callerId,
    caller: callerProfile,
    status: 'ringing',
    provider,
    started_at: now,
    participants,
  };

  sendToUsers(uniqueTargets, { type: 'call:incoming', payload: callPayload });
  for (const tid of uniqueTargets) {
    createNotification(tid, 'incoming_call', `Incoming ${callType} call`, `${callerProfile?.full_name || 'Someone'} is calling you`, callId);
  }
  scheduleCallTimeout(callId);

  const agoraToken = provider === 'agora' ? generateAgoraToken(channelName, callerId) : null;
  res.status(201).json({ call: callPayload, agora: agoraToken });
});

chatRouter.post('/calls/:id/token', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const callId = req.params.id;
  const participant = db.prepare('SELECT 1 FROM call_participants WHERE call_id = ? AND user_id = ?').get(callId, userId);
  if (!participant) {
    res.status(403).json({ error: 'Not authorized for this call session.' });
    return;
  }
  const call = db.prepare('SELECT channel_name, status FROM calls WHERE id = ?').get(callId) as { channel_name: string; status: string } | undefined;
  if (!call || call.status === 'ended' || call.status === 'declined' || call.status === 'missed') {
    res.status(410).json({ error: 'Call session is no longer active.' });
    return;
  }
  res.json(generateAgoraToken(call.channel_name, userId));
});

chatRouter.post('/calls/:id/accept', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const callId = req.params.id;
  const participant = db.prepare('SELECT 1 FROM call_participants WHERE call_id = ? AND user_id = ?').get(callId, userId);
  if (!participant) {
    res.status(403).json({ error: 'Not authorized for this call.' });
    return;
  }
  const call = db.prepare('SELECT * FROM calls WHERE id = ?').get(callId) as { id: string; channel_name: string; status: string; provider: string } | undefined;
  if (!call || call.status === 'ended' || call.status === 'declined' || call.status === 'missed') {
    res.status(410).json({ error: 'Call has already ended.' });
    return;
  }

  clearCallTimeout(callId);
  const now = new Date().toISOString();
  if (call.status === 'ringing') {
    db.prepare(`UPDATE calls SET status = 'accepted', answered_at = ? WHERE id = ?`).run(now, callId);
  }
  db.prepare(`UPDATE call_participants SET state = 'joined', joined_at = ? WHERE call_id = ? AND user_id = ?`).run(now, callId, userId);

  const allMembers = db.prepare('SELECT user_id FROM call_participants WHERE call_id = ?').all(callId) as { user_id: string }[];
  sendToUsers(allMembers.map((m) => m.user_id), {
    type: 'call:accepted',
    payload: { callId, acceptedBy: userId, answeredAt: now },
  });

  const agoraToken = call.provider === 'agora' ? generateAgoraToken(call.channel_name, userId) : null;
  res.json({ ok: true, agora: agoraToken });
});

chatRouter.post('/calls/:id/decline', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const callId = req.params.id;
  const call = db.prepare('SELECT id, is_group, caller_id, status FROM calls WHERE id = ?').get(callId) as {
    id: string;
    is_group: number;
    caller_id: string;
    status: string;
  } | undefined;
  if (!call) {
    res.status(404).json({ error: 'Call not found.' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(`UPDATE call_participants SET state = 'declined', left_at = ? WHERE call_id = ? AND user_id = ?`).run(now, callId, userId);

  const allMembers = db.prepare('SELECT user_id FROM call_participants WHERE call_id = ?').all(callId) as { user_id: string }[];
  if (call.is_group === 0) {
    clearCallTimeout(callId);
    db.prepare(`UPDATE calls SET status = 'declined', ended_at = ? WHERE id = ?`).run(now, callId);
    sendToUsers(allMembers.map((m) => m.user_id), { type: 'call:declined', payload: { callId, declinedBy: userId } });
  } else {
    sendToUsers(allMembers.map((m) => m.user_id), { type: 'call:participant-left', payload: { callId, userId } });
  }

  res.json({ ok: true });
});

chatRouter.post('/calls/:id/end', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const callId = req.params.id;
  const call = db.prepare('SELECT id, caller_id, is_group, status, answered_at FROM calls WHERE id = ?').get(callId) as {
    id: string;
    caller_id: string;
    is_group: number;
    status: string;
    answered_at: string | null;
  } | undefined;
  if (!call) {
    res.status(404).json({ error: 'Call not found.' });
    return;
  }

  const now = new Date();
  const nowIso = now.toISOString();
  db.prepare(`UPDATE call_participants SET state = 'left', left_at = ? WHERE call_id = ? AND user_id = ?`).run(nowIso, callId, userId);

  const remainingActive = db.prepare(`SELECT COUNT(*) AS cnt FROM call_participants WHERE call_id = ? AND state = 'joined'`).get(callId) as { cnt: number };
  const allMembers = db.prepare('SELECT user_id FROM call_participants WHERE call_id = ?').all(callId) as { user_id: string }[];

  if (call.is_group === 0 || call.caller_id === userId || remainingActive.cnt === 0) {
    clearCallTimeout(callId);
    const duration = call.answered_at
      ? Math.max(1, Math.round((now.getTime() - new Date(call.answered_at).getTime()) / 1000))
      : 0;
    const finalStatus = call.status === 'ringing' && !call.answered_at ? 'missed' : 'ended';
    db.prepare('UPDATE calls SET status = ?, ended_at = ?, duration_seconds = ? WHERE id = ?').run(finalStatus, nowIso, duration, callId);
    sendToUsers(allMembers.map((m) => m.user_id), {
      type: 'call:ended',
      payload: { callId, endedBy: userId, durationSeconds: duration, status: finalStatus },
    });
  } else {
    sendToUsers(allMembers.map((m) => m.user_id), {
      type: 'call:participant-left',
      payload: { callId, userId },
    });
  }

  res.json({ ok: true });
});

// =============================================================================
// NOTIFICATIONS
// =============================================================================

chatRouter.get('/notifications', requireAuth, (req: AuthedRequest, res) => {
  const rows = db.prepare(`
    SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 40
  `).all(req.authUser!.id);
  res.json({ notifications: rows });
});

chatRouter.post('/notifications/read-all', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(new Date().toISOString(), req.authUser!.id);
  res.json({ ok: true });
});

// =============================================================================
// PROTECTED ADMIN DASHBOARD
// =============================================================================

chatRouter.get('/admin/overview', requireAdmin, (_req: AuthedRequest, res) => {
  const totalUsers = (db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;
  const activeUsers = (db.prepare(`SELECT COUNT(*) AS cnt FROM profiles WHERE online = 1`).get() as { cnt: number }).cnt;
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const newRegistrations = (db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE created_at >= ?').get(since24h) as { cnt: number }).cnt;
  const totalConversations = (db.prepare('SELECT COUNT(*) AS cnt FROM conversations').get() as { cnt: number }).cnt;
  const totalMessages = (db.prepare('SELECT COUNT(*) AS cnt FROM messages').get() as { cnt: number }).cnt;
  const totalCalls = (db.prepare('SELECT COUNT(*) AS cnt FROM calls').get() as { cnt: number }).cnt;
  const openReports = (db.prepare(`SELECT COUNT(*) AS cnt FROM reports WHERE status = 'open'`).get() as { cnt: number }).cnt;

  let storageBytes = 0;
  if (fs.existsSync(uploadsDir)) {
    for (const file of fs.readdirSync(uploadsDir)) {
      const stat = fs.statSync(path.join(uploadsDir, file));
      storageBytes += stat.size;
    }
  }

  const auditLogs = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 40').all();

  res.json({
    metrics: {
      totalUsers,
      activeUsers,
      newRegistrations,
      totalConversations,
      totalMessages,
      totalCalls,
      openReports,
      storageBytes,
      resendConfigured: Boolean(process.env.RESEND_API_KEY?.trim()),
      resendFromConfigured: Boolean(process.env.RESEND_FROM_EMAIL?.trim()),
      gmailSmtpConfigured: isGmailSmtpConfigured(),
      agoraConfigured: isAgoraConfigured(),
    },
    auditLogs,
  });
});

chatRouter.post('/admin/email/test', requireAdmin, async (req: AuthedRequest, res) => {
  try {
    const profile = db.prepare('SELECT full_name FROM profiles WHERE user_id = ?').get(req.authUser!.id) as { full_name: string } | undefined;
    const testCode = String(crypto.randomInt(100000, 1000000));
    const result = await sendVerificationEmail({
      to: req.authUser!.email,
      fullName: profile?.full_name || req.authUser!.username,
      code: testCode,
      purpose: 'register',
    });
    if (!result.sent) {
      res.status(result.sandboxRestricted ? 403 : result.configured ? 502 : 503).json({
        sent: false,
        configured: result.configured,
        error: result.error || 'Unable to send test email.',
      });
      return;
    }
    res.json({
      sent: true,
      configured: true,
      provider: result.provider,
      message: `Test verification email sent to ${req.authUser!.email} via ${result.provider === 'gmail' ? 'Gmail SMTP' : 'Resend'}.`,
    });
  } catch (error) {
    console.error('Admin email test error:', error);
    res.status(500).json({ sent: false, error: 'Failed to send test verification email.' });
  }
});

chatRouter.get('/admin/users', requireAdmin, (req: AuthedRequest, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const rows = db.prepare(`
    SELECT u.id, u.email, u.username, u.email_verified, u.status, u.created_at,
           p.full_name, p.online, p.last_seen, a.role AS admin_role
    FROM users u
    JOIN profiles p ON p.user_id = u.id
    LEFT JOIN admin_roles a ON a.user_id = u.id
    WHERE ? = '' OR lower(u.username) LIKE ? OR lower(u.email) LIKE ? OR lower(p.full_name) LIKE ?
    ORDER BY u.created_at DESC
    LIMIT 100
  `).all(q, `%${q}%`, `%${q}%`, `%${q}%`);
  res.json({ users: rows });
});

chatRouter.patch('/admin/users/:id/status', requireAdmin, (req: AuthedRequest, res) => {
  const targetId = req.params.id;
  const nextStatus = req.body?.status === 'suspended' ? 'suspended' : 'active';
  if (targetId === req.authUser!.id && nextStatus === 'suspended') {
    res.status(400).json({ error: 'You cannot suspend your own account.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?').run(nextStatus, now, targetId);
  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, action, target_id, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(`aud_${crypto.randomUUID()}`, req.authUser!.id, `user:${nextStatus}`, targetId, `Status changed to ${nextStatus}`, now);
  res.json({ ok: true, status: nextStatus });
});

chatRouter.patch('/admin/users/:id/role', requireAdmin, (req: AuthedRequest, res) => {
  if (req.authUser!.adminRole !== 'owner' && req.authUser!.adminRole !== 'admin') {
    res.status(403).json({ error: 'Only Owners or Administrators can assign roles.' });
    return;
  }
  const targetId = req.params.id;
  const role = String(req.body?.role || 'user');
  const now = new Date().toISOString();
  if (role === 'user') {
    db.prepare('DELETE FROM admin_roles WHERE user_id = ?').run(targetId);
  } else if (['owner', 'admin', 'moderator'].includes(role)) {
    db.prepare(`
      INSERT INTO admin_roles (user_id, role, granted_by, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET role = excluded.role, granted_by = excluded.granted_by
    `).run(targetId, role, req.authUser!.id, now);
  }
  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, action, target_id, details, created_at)
    VALUES (?, ?, 'role:updated', ?, ?, ?)
  `).run(`aud_${crypto.randomUUID()}`, req.authUser!.id, targetId, `Role set to ${role}`, now);
  res.json({ ok: true });
});

chatRouter.get('/admin/reports', requireAdmin, (_req: AuthedRequest, res) => {
  const reports = db.prepare(`
    SELECT r.*,
           p1.full_name AS reporter_name, u1.username AS reporter_username,
           p2.full_name AS target_name, u2.username AS target_username
    FROM reports r
    JOIN profiles p1 ON p1.user_id = r.reporter_id
    JOIN users u1 ON u1.id = r.reporter_id
    JOIN profiles p2 ON p2.user_id = r.target_user_id
    JOIN users u2 ON u2.id = r.target_user_id
    ORDER BY r.created_at DESC
    LIMIT 100
  `).all();
  res.json({ reports });
});

chatRouter.patch('/admin/reports/:id', requireAdmin, (req: AuthedRequest, res) => {
  const status = ['open', 'investigating', 'resolved', 'dismissed'].includes(String(req.body?.status))
    ? String(req.body.status)
    : 'resolved';
  const notes = String(req.body?.resolution_notes || '').slice(0, 500);
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE reports SET status = ?, resolution_notes = ?, reviewed_by = ?, updated_at = ? WHERE id = ?
  `).run(status, notes, req.authUser!.id, now, req.params.id);
  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, action, target_id, details, created_at)
    VALUES (?, ?, 'report:reviewed', ?, ?, ?)
  `).run(`aud_${crypto.randomUUID()}`, req.authUser!.id, req.params.id, `Marked ${status}`, now);
  res.json({ ok: true });
});
