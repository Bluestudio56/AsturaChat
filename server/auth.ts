import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };
import { db } from './db.ts';

const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
export const adminAuth = getAuth(adminApp);

function getOrCreatePersistentSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret) return envSecret;
  const existing = db.prepare(`SELECT value FROM app_meta WHERE key = 'session_secret'`).get() as { value: string } | undefined;
  if (existing?.value) return existing.value;
  const generated = crypto.randomBytes(32).toString('hex');
  db.prepare(`
    INSERT INTO app_meta (key, value, updated_at)
    VALUES ('session_secret', ?, ?)
    ON CONFLICT(key) DO NOTHING
  `).run(generated, new Date().toISOString());
  const stored = db.prepare(`SELECT value FROM app_meta WHERE key = 'session_secret'`).get() as { value: string } | undefined;
  return stored?.value || generated;
}

const SESSION_SECRET = getOrCreatePersistentSecret();
const SESSION_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashCode(code: string): string {
  return crypto.createHmac('sha256', SESSION_SECRET).update(code).digest('hex');
}

export function generateTokenHash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSessionToken(userId: string, deviceLabel = 'Web Browser', ipAddress = 'unknown'): { token: string; sessionId: string } {
  const sessionId = `sess_${crypto.randomUUID()}`;
  const rawSecret = crypto.randomBytes(32).toString('hex');
  const payload = `${sessionId}.${userId}.${rawSecret}`;
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  const token = `${payload}.${sig}`;
  const tokenHash = generateTokenHash(token);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_LIFETIME_MS);

  db.prepare(`
    INSERT INTO active_sessions (id, user_id, token_hash, device_label, ip_address, last_active_at, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(sessionId, userId, tokenHash, deviceLabel.slice(0, 120), ipAddress.slice(0, 64), now.toISOString(), expires.toISOString(), now.toISOString());

  return { token, sessionId };
}

export function verifySessionToken(token: string): { userId: string; sessionId: string } | null {
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [sessionId, userId, rawSecret, sig] = parts;
  const payload = `${sessionId}.${userId}.${rawSecret}`;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  const sigBuf = Buffer.from(sig, 'hex');
  const expectedBuf = Buffer.from(expectedSig, 'hex');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  const tokenHash = generateTokenHash(token);
  const row = db.prepare(`
    SELECT id, user_id, expires_at FROM active_sessions WHERE id = ? AND token_hash = ?
  `).get(sessionId, tokenHash) as { id: string; user_id: string; expires_at: string } | undefined;

  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM active_sessions WHERE id = ?').run(row.id);
    return null;
  }

  const now = new Date();
  const renewedExpires = new Date(now.getTime() + SESSION_LIFETIME_MS).toISOString();
  db.prepare('UPDATE active_sessions SET last_active_at = ?, expires_at = ? WHERE id = ?').run(now.toISOString(), renewedExpires, row.id);
  return { userId: row.user_id, sessionId: row.id };
}

export interface AuthUser {
  id: string;
  email: string;
  username: string;
  status: string;
  email_verified: number;
  sessionId: string;
  adminRole: string | null;
}

export interface AuthedRequest extends Request {
  authUser?: AuthUser;
}

export function getUserFromBearerToken(token: string): AuthUser | null {
  const verified = verifySessionToken(token);
  if (!verified) return null;

  const user = db.prepare(`
    SELECT u.id, u.email, u.username, u.status, u.email_verified, a.role AS admin_role
    FROM users u
    LEFT JOIN admin_roles a ON a.user_id = u.id
    WHERE u.id = ?
  `).get(verified.userId) as {
    id: string;
    email: string;
    username: string;
    status: string;
    email_verified: number;
    admin_role: string | null;
  } | undefined;

  if (!user || user.status === 'suspended' || user.email_verified !== 1) {
    return null;
  }

  return {
    id: user.id,
    email: user.email,
    username: user.username,
    status: user.status,
    email_verified: user.email_verified,
    sessionId: verified.sessionId,
    adminRole: user.admin_role,
  };
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const user = getUserFromBearerToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired session' });
    return;
  }
  req.authUser = user;
  next();
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (!req.authUser?.adminRole) {
      res.status(403).json({ error: 'Administrator access required' });
      return;
    }
    next();
  });
}

const SOLE_ADMIN_EMAIL = 'abdirahima273@gmail.com';

export function ensureBootstrapAdmin(userId: string, email: string): void {
  const normalized = email.toLowerCase().trim();
  if (normalized === SOLE_ADMIN_EMAIL) {
    db.prepare(`
      DELETE FROM admin_roles WHERE granted_by = 'system_bootstrap' AND user_id != ?
    `).run(userId);
    db.prepare(`
      INSERT OR IGNORE INTO admin_roles (user_id, role, granted_by, created_at)
      VALUES (?, 'owner', 'system_bootstrap', ?)
    `).run(userId, new Date().toISOString());
  } else {
    db.prepare(`
      DELETE FROM admin_roles WHERE granted_by = 'system_bootstrap' AND user_id = ?
    `).run(userId);
  }
}

export function ensureDefaultUserSettings(userId: string): void {
  db.prepare(`
    INSERT OR IGNORE INTO user_settings (user_id, updated_at)
    VALUES (?, ?)
  `).run(userId, new Date().toISOString());
}
