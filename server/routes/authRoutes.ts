import express from 'express';
import crypto from 'crypto';
import { db } from '../db.ts';
import {
  adminAuth,
  createSessionToken,
  ensureBootstrapAdmin,
  ensureDefaultUserSettings,
  getUserFromBearerToken,
  hashCode,
  hashPassword,
  requireAuth,
  verifyPassword,
  type AuthedRequest,
} from '../auth.ts';
import { sendVerificationEmail } from '../email.ts';

export const authRouter = express.Router();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_REGEX = /^[a-zA-Z0-9_.]{2,32}$/;
const RESEND_COOLDOWN_MS = 30 * 1000;

function setSessionCookie(res: express.Response, token: string): void {
  res.cookie('astura_sid', token, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    maxAge: 365 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

function clearSessionCookie(res: express.Response): void {
  res.clearCookie('astura_sid', {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
  });
}

function getFullUserPayload(userId: string) {
  const row = db.prepare(`
    SELECT u.id, u.email, u.username, u.email_verified, u.status, u.two_factor_enabled, u.invite_code, u.created_at,
           p.full_name, p.bio, p.avatar_url, p.online, p.last_seen, p.public_key_jwk,
           a.role AS admin_role
    FROM users u
    JOIN profiles p ON p.user_id = u.id
    LEFT JOIN admin_roles a ON a.user_id = u.id
    WHERE u.id = ?
  `).get(userId) as Record<string, unknown> | undefined;

  if (!row) return null;
  const settings = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId);
  return { ...row, settings };
}

function generateSixDigitCode(): string {
  return String(crypto.randomInt(100000, 1000000));
}

function generateInviteCode(): string {
  return `AST-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

authRouter.post('/register', async (req, res) => {
  try {
    const fullName = String(req.body?.fullName || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const requestedUsername = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const avatarUrl = String(req.body?.avatarUrl || '').trim().slice(0, 500);

    if (fullName.length < 2 || fullName.length > 80) {
      res.status(400).json({ error: 'Full name must be between 2 and 80 characters.' });
      return;
    }
    if (!EMAIL_REGEX.test(email) || email.length > 254) {
      res.status(400).json({ error: 'Please enter a valid Gmail or email address.' });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }

    const existingEmail = db.prepare('SELECT id, username, email_verified, status FROM users WHERE email = ?').get(email) as {
      id: string;
      username: string;
      email_verified: number;
      status: string;
    } | undefined;

    if (existingEmail && existingEmail.email_verified === 1) {
      res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
      return;
    }

    let username = requestedUsername;
    if (username) {
      if (!USERNAME_REGEX.test(username)) {
        res.status(400).json({ error: 'Username must be 2–32 characters (letters, numbers, underscore, or dot).' });
        return;
      }
      const existingUsername = db.prepare('SELECT id FROM users WHERE username = ? AND email != ?').get(username, email);
      if (existingUsername) {
        res.status(409).json({ error: 'That username is already taken.' });
        return;
      }
    } else if (existingEmail) {
      username = existingEmail.username;
    } else {
      const base = (email.split('@')[0] || fullName)
        .toLowerCase()
        .replace(/[^a-z0-9_.]/g, '')
        .slice(0, 20) || 'asturauser';
      username = base;
      while (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
        username = `${base}_${crypto.randomInt(100, 9999)}`;
      }
    }

    const now = new Date().toISOString();
    const passwordHash = hashPassword(password);
    let userId: string;

    if (existingEmail) {
      userId = existingEmail.id;
      db.prepare(`
        UPDATE users SET username = ?, password_hash = ?, updated_at = ? WHERE id = ?
      `).run(username, passwordHash, now, userId);
      db.prepare(`
        UPDATE profiles SET full_name = ?, avatar_url = ?, updated_at = ? WHERE user_id = ?
      `).run(fullName, avatarUrl, now, userId);
    } else {
      userId = `usr_${crypto.randomUUID()}`;
      const inviteCode = generateInviteCode();
      db.prepare(`
        INSERT INTO users (id, email, username, password_hash, email_verified, status, invite_code, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, 'pending', ?, ?, ?)
      `).run(userId, email, username, passwordHash, inviteCode, now, now);
      db.prepare(`
        INSERT INTO profiles (user_id, full_name, bio, avatar_url, online, last_seen, updated_at)
        VALUES (?, ?, 'Available on AsturaChat', ?, 0, ?, ?)
      `).run(userId, fullName, avatarUrl, now, now);
      ensureDefaultUserSettings(userId);
    }

    const code = generateSixDigitCode();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const verificationId = `ver_${crypto.randomUUID()}`;

    db.prepare(`
      UPDATE email_verifications SET used_at = ? WHERE user_id = ? AND purpose = 'register' AND used_at IS NULL
    `).run(now, userId);

    db.prepare(`
      INSERT INTO email_verifications (id, user_id, email, purpose, code_hash, expires_at, created_at)
      VALUES (?, ?, ?, 'register', ?, ?, ?)
    `).run(verificationId, userId, email, hashCode(code), expiresAt, now);

    const emailResult = await sendVerificationEmail({
      to: email,
      fullName,
      code,
      purpose: 'register',
    });

    if (!emailResult.sent) {
      res.status(emailResult.sandboxRestricted ? 403 : emailResult.configured ? 502 : 503).json({
        error: emailResult.error || 'Email delivery failed.',
        emailDeliveryConfigured: emailResult.configured,
        sandboxRestricted: Boolean(emailResult.sandboxRestricted),
        pendingEmail: email,
      });
      return;
    }

    res.status(201).json({
      message: 'Verification code sent to your email.',
      email,
      expiresAt,
      cooldownSeconds: 30,
    });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Registration failed. Please try again.' });
  }
});

authRouter.post('/resend-code', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const purposeRaw = String(req.body?.purpose || 'register');
    const purpose = purposeRaw === 'reset_password' ? 'reset_password' : 'register';

    const user = db.prepare(`
      SELECT u.id, u.email, u.email_verified, p.full_name
      FROM users u JOIN profiles p ON p.user_id = u.id
      WHERE u.email = ?
    `).get(email) as { id: string; email: string; email_verified: number; full_name: string } | undefined;

    if (!user) {
      res.status(404).json({ error: 'No account found for that email address.' });
      return;
    }

    if (purpose === 'register' && user.email_verified === 1) {
      res.status(400).json({ error: 'This account is already verified. Please sign in.' });
      return;
    }

    const latest = db.prepare(`
      SELECT created_at FROM email_verifications
      WHERE user_id = ? AND purpose = ?
      ORDER BY created_at DESC LIMIT 1
    `).get(user.id, purpose) as { created_at: string } | undefined;

    if (latest) {
      const elapsed = Date.now() - new Date(latest.created_at).getTime();
      if (elapsed < RESEND_COOLDOWN_MS) {
        const waitSec = Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000);
        res.status(429).json({ error: `Please wait ${waitSec}s before requesting a new code.`, retryAfter: waitSec });
        return;
      }
    }

    const now = new Date().toISOString();
    const code = generateSixDigitCode();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    db.prepare(`
      UPDATE email_verifications SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL
    `).run(now, user.id, purpose);

    db.prepare(`
      INSERT INTO email_verifications (id, user_id, email, purpose, code_hash, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(`ver_${crypto.randomUUID()}`, user.id, user.email, purpose, hashCode(code), expiresAt, now);

    const emailResult = await sendVerificationEmail({
      to: user.email,
      fullName: user.full_name,
      code,
      purpose,
    });

    if (!emailResult.sent) {
      res.status(emailResult.sandboxRestricted ? 403 : emailResult.configured ? 502 : 503).json({
        error: emailResult.error || 'Email delivery failed.',
        emailDeliveryConfigured: emailResult.configured,
        sandboxRestricted: Boolean(emailResult.sandboxRestricted),
      });
      return;
    }

    res.json({ message: 'A new 6-digit verification code has been sent.', expiresAt, cooldownSeconds: 30 });
  } catch (error) {
    console.error('Resend code error:', error);
    res.status(500).json({ error: 'Unable to resend verification code.' });
  }
});

authRouter.post('/verify-code', (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    const deviceLabel = String(req.headers['user-agent'] || 'Web Browser').slice(0, 100);

    if (!/^\d{6}$/.test(code)) {
      res.status(400).json({ error: 'Please enter the 6-digit verification code.' });
      return;
    }

    const user = db.prepare('SELECT id, email, status FROM users WHERE email = ?').get(email) as {
      id: string;
      email: string;
      status: string;
    } | undefined;

    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const verification = db.prepare(`
      SELECT * FROM email_verifications
      WHERE user_id = ? AND purpose = 'register' AND used_at IS NULL
      ORDER BY created_at DESC LIMIT 1
    `).get(user.id) as {
      id: string;
      code_hash: string;
      attempts: number;
      max_attempts: number;
      expires_at: string;
    } | undefined;

    if (!verification) {
      res.status(400).json({ error: 'No active verification code found. Please request a new code.' });
      return;
    }

    if (new Date(verification.expires_at).getTime() < Date.now()) {
      res.status(400).json({ error: 'This verification code has expired. Please request a new one.' });
      return;
    }

    if (verification.attempts >= verification.max_attempts) {
      res.status(429).json({ error: 'Too many invalid attempts. Please request a new verification code.' });
      return;
    }

    const providedHash = hashCode(code);
    const valid = crypto.timingSafeEqual(Buffer.from(providedHash, 'hex'), Buffer.from(verification.code_hash, 'hex'));

    if (!valid) {
      const nextAttempts = verification.attempts + 1;
      db.prepare('UPDATE email_verifications SET attempts = ? WHERE id = ?').run(nextAttempts, verification.id);
      const remaining = verification.max_attempts - nextAttempts;
      res.status(400).json({
        error: remaining > 0
          ? `Incorrect verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
          : 'Maximum attempts reached. Please request a new verification code.',
      });
      return;
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE email_verifications SET used_at = ? WHERE id = ?').run(now, verification.id);
    db.prepare(`UPDATE users SET email_verified = 1, status = 'active', updated_at = ? WHERE id = ?`).run(now, user.id);
    ensureBootstrapAdmin(user.id, user.email);
    ensureDefaultUserSettings(user.id);

    const { token } = createSessionToken(user.id, deviceLabel, req.ip || 'unknown');
    setSessionCookie(res, token);

    res.json({
      verified: true,
      token,
      user: getFullUserPayload(user.id),
    });
  } catch (error) {
    console.error('Verify code error:', error);
    res.status(500).json({ error: 'Verification failed.' });
  }
});

authRouter.post('/login', (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const deviceLabel = String(req.headers['user-agent'] || 'Web Browser').slice(0, 100);

    const user = db.prepare('SELECT id, email, password_hash, email_verified, status FROM users WHERE email = ?').get(email) as {
      id: string;
      email: string;
      password_hash: string | null;
      email_verified: number;
      status: string;
    } | undefined;

    if (!user || !user.password_hash || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: 'Invalid email address or password.' });
      return;
    }

    if (user.email_verified !== 1) {
      res.status(403).json({
        error: 'Please verify your email address with the 6-digit code before signing in.',
        requiresVerification: true,
        email: user.email,
      });
      return;
    }

    if (user.status === 'suspended') {
      res.status(403).json({ error: 'Your account has been suspended by an administrator.' });
      return;
    }

    ensureBootstrapAdmin(user.id, user.email);
    const { token } = createSessionToken(user.id, deviceLabel, req.ip || 'unknown');
    setSessionCookie(res, token);

    const now = new Date().toISOString();
    db.prepare('UPDATE profiles SET online = 1, last_seen = ?, updated_at = ? WHERE user_id = ?').run(now, now, user.id);

    res.json({ token, user: getFullUserPayload(user.id) });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Sign-in failed. Please try again.' });
  }
});

authRouter.post('/google', async (req, res) => {
  try {
    const idToken = String(req.body?.idToken || '').trim();
    if (!idToken) {
      res.status(400).json({ error: 'Missing Google sign-in credential.' });
      return;
    }

    const decoded = await adminAuth.verifyIdToken(idToken);
    const email = (decoded.email || '').toLowerCase();
    if (!email || !decoded.email_verified) {
      res.status(403).json({ error: 'A verified Google email is required.' });
      return;
    }

    const fullName = decoded.name || email.split('@')[0];
    const avatarUrl = decoded.picture || '';
    const googleUid = decoded.uid;
    const now = new Date().toISOString();
    const deviceLabel = String(req.headers['user-agent'] || 'Web Browser').slice(0, 100);

    let existing = db.prepare('SELECT id, status FROM users WHERE google_uid = ? OR email = ?').get(googleUid, email) as {
      id: string;
      status: string;
    } | undefined;

    if (existing && existing.status === 'suspended') {
      res.status(403).json({ error: 'Your account has been suspended by an administrator.' });
      return;
    }

    let userId: string;
    if (existing) {
      userId = existing.id;
      db.prepare(`
        UPDATE users SET google_uid = ?, email_verified = 1, status = 'active', updated_at = ? WHERE id = ?
      `).run(googleUid, now, userId);
      db.prepare(`
        UPDATE profiles SET avatar_url = CASE WHEN avatar_url = '' THEN ? ELSE avatar_url END, online = 1, last_seen = ?, updated_at = ? WHERE user_id = ?
      `).run(avatarUrl, now, now, userId);
    } else {
      userId = `usr_${crypto.randomUUID()}`;
      const baseUsername = email.split('@')[0].replace(/[^a-zA-Z0-9_.]/g, '').slice(0, 20) || 'asturauser';
      let candidateUsername = baseUsername;
      if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(candidateUsername)) {
        candidateUsername = `${baseUsername}_${crypto.randomInt(100, 9999)}`;
      }
      db.prepare(`
        INSERT INTO users (id, email, username, email_verified, google_uid, status, invite_code, created_at, updated_at)
        VALUES (?, ?, ?, 1, ?, 'active', ?, ?, ?)
      `).run(userId, email, candidateUsername.toLowerCase(), googleUid, generateInviteCode(), now, now);
      db.prepare(`
        INSERT INTO profiles (user_id, full_name, bio, avatar_url, online, last_seen, updated_at)
        VALUES (?, ?, 'Available on AsturaChat', ?, 1, ?, ?)
      `).run(userId, fullName, avatarUrl, now, now);
      ensureDefaultUserSettings(userId);
    }

    ensureBootstrapAdmin(userId, email);
    const { token } = createSessionToken(userId, deviceLabel, req.ip || 'unknown');
    setSessionCookie(res, token);

    res.json({ token, user: getFullUserPayload(userId) });
  } catch (error) {
    console.error('Google auth error:', error);
    res.status(401).json({ error: 'Unable to verify Google Sign-In.' });
  }
});

authRouter.post('/forgot-password', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const user = db.prepare(`
      SELECT u.id, u.email, p.full_name FROM users u JOIN profiles p ON p.user_id = u.id WHERE u.email = ?
    `).get(email) as { id: string; email: string; full_name: string } | undefined;

    if (!user) {
      res.status(404).json({ error: 'No account found with that email address.' });
      return;
    }

    const now = new Date().toISOString();
    const code = generateSixDigitCode();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    db.prepare(`
      UPDATE email_verifications SET used_at = ? WHERE user_id = ? AND purpose = 'reset_password' AND used_at IS NULL
    `).run(now, user.id);

    db.prepare(`
      INSERT INTO email_verifications (id, user_id, email, purpose, code_hash, expires_at, created_at)
      VALUES (?, ?, ?, 'reset_password', ?, ?, ?)
    `).run(`ver_${crypto.randomUUID()}`, user.id, user.email, hashCode(code), expiresAt, now);

    const emailResult = await sendVerificationEmail({
      to: user.email,
      fullName: user.full_name,
      code,
      purpose: 'reset_password',
    });

    if (!emailResult.sent) {
      res.status(emailResult.sandboxRestricted ? 403 : emailResult.configured ? 502 : 503).json({
        error: emailResult.error || 'Email delivery failed.',
        emailDeliveryConfigured: emailResult.configured,
        sandboxRestricted: Boolean(emailResult.sandboxRestricted),
      });
      return;
    }

    res.json({ message: 'Password reset code sent to your email.', expiresAt });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ error: 'Failed to send reset code.' });
  }
});

authRouter.post('/reset-password', (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    const newPassword = String(req.body?.newPassword || '');

    if (!/^\d{6}$/.test(code)) {
      res.status(400).json({ error: 'Enter the 6-digit reset code.' });
      return;
    }
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'New password must be at least 8 characters.' });
      return;
    }

    const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string } | undefined;
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const verification = db.prepare(`
      SELECT * FROM email_verifications
      WHERE user_id = ? AND purpose = 'reset_password' AND used_at IS NULL
      ORDER BY created_at DESC LIMIT 1
    `).get(user.id) as { id: string; code_hash: string; attempts: number; max_attempts: number; expires_at: string } | undefined;

    if (!verification || new Date(verification.expires_at).getTime() < Date.now() || verification.attempts >= verification.max_attempts) {
      res.status(400).json({ error: 'Reset code is invalid or expired. Please request a new one.' });
      return;
    }

    const valid = crypto.timingSafeEqual(Buffer.from(hashCode(code), 'hex'), Buffer.from(verification.code_hash, 'hex'));
    if (!valid) {
      db.prepare('UPDATE email_verifications SET attempts = attempts + 1 WHERE id = ?').run(verification.id);
      res.status(400).json({ error: 'Incorrect reset code.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE email_verifications SET used_at = ? WHERE id = ?').run(now, verification.id);
    db.prepare('UPDATE users SET password_hash = ?, email_verified = 1, status = \'active\', updated_at = ? WHERE id = ?').run(
      hashPassword(newPassword),
      now,
      user.id
    );

    res.json({ message: 'Password has been reset. You can now sign in.' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ error: 'Unable to reset password.' });
  }
});

authRouter.get('/me', (req, res) => {
  const bearer = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice('Bearer '.length).trim()
    : '';
  const cookieToken = typeof req.headers.cookie === 'string'
    ? req.headers.cookie.split(';').map((s) => s.trim()).find((s) => s.startsWith('astura_sid='))?.slice('astura_sid='.length) || ''
    : '';
  const token = bearer || decodeURIComponent(cookieToken);

  if (!token) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  const user = getUserFromBearerToken(token);
  if (!user) {
    clearSessionCookie(res);
    res.status(401).json({ error: 'Session expired' });
    return;
  }

  // Slide cookie expiration on active check so users stay signed in until explicit Sign Out
  setSessionCookie(res, token);
  res.json({ token, user: getFullUserPayload(user.id) });
});

authRouter.post('/logout', requireAuth, (req: AuthedRequest, res) => {
  if (req.authUser) {
    db.prepare('DELETE FROM active_sessions WHERE id = ?').run(req.authUser.sessionId);
    const now = new Date().toISOString();
    db.prepare('UPDATE profiles SET online = 0, last_seen = ? WHERE user_id = ?').run(now, req.authUser.id);
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

authRouter.patch('/profile', requireAuth, (req: AuthedRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : undefined;
    const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : undefined;
    const bio = typeof req.body?.bio === 'string' ? req.body.bio.trim().slice(0, 300) : undefined;
    const avatarUrl = typeof req.body?.avatarUrl === 'string' ? req.body.avatarUrl.trim().slice(0, 500) : undefined;
    const publicKeyJwk = typeof req.body?.publicKeyJwk === 'string' ? req.body.publicKeyJwk : undefined;
    const now = new Date().toISOString();

    if (username !== undefined) {
      if (!USERNAME_REGEX.test(username)) {
        res.status(400).json({ error: 'Username must be 2–32 characters (letters, numbers, underscore, dot).' });
        return;
      }
      const conflict = db.prepare('SELECT 1 FROM users WHERE username = ? AND id != ?').get(username, userId);
      if (conflict) {
        res.status(409).json({ error: 'Username is already taken.' });
        return;
      }
      db.prepare('UPDATE users SET username = ?, updated_at = ? WHERE id = ?').run(username, now, userId);
    }

    if (fullName !== undefined && fullName.length >= 2 && fullName.length <= 80) {
      db.prepare('UPDATE profiles SET full_name = ?, updated_at = ? WHERE user_id = ?').run(fullName, now, userId);
    }
    if (bio !== undefined) {
      db.prepare('UPDATE profiles SET bio = ?, updated_at = ? WHERE user_id = ?').run(bio, now, userId);
    }
    if (avatarUrl !== undefined) {
      db.prepare('UPDATE profiles SET avatar_url = ?, updated_at = ? WHERE user_id = ?').run(avatarUrl, now, userId);
    }
    if (publicKeyJwk !== undefined) {
      db.prepare('UPDATE profiles SET public_key_jwk = ?, updated_at = ? WHERE user_id = ?').run(publicKeyJwk, now, userId);
    }

    res.json({ user: getFullUserPayload(userId) });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ error: 'Unable to update profile.' });
  }
});

authRouter.patch('/settings', requireAuth, (req: AuthedRequest, res) => {
  try {
    const userId = req.authUser!.id;
    ensureDefaultUserSettings(userId);
    const allowedFields: Record<string, string> = {
      last_seen_privacy: 'last_seen_privacy',
      profile_photo_privacy: 'profile_photo_privacy',
      status_privacy: 'status_privacy',
      group_invite_privacy: 'group_invite_privacy',
      read_receipts: 'read_receipts',
      online_visibility: 'online_visibility',
      notify_messages: 'notify_messages',
      notify_groups: 'notify_groups',
      notify_calls: 'notify_calls',
      custom_sound: 'custom_sound',
      theme: 'theme',
      chat_wallpaper: 'chat_wallpaper',
      auto_download_media: 'auto_download_media',
      language: 'language',
    };

    const updates: string[] = [];
    const values: unknown[] = [];

    for (const [key, col] of Object.entries(allowedFields)) {
      if (key in (req.body || {})) {
        const rawVal = req.body[key];
        if (key === 'chat_wallpaper') {
          const wp = String(rawVal || '').trim().slice(0, 300);
          const allowedPresets = ['constellation', 'obsidian', 'gold-mist', 'royal-silk'];
          const isSafeMediaPath = /^\/api\/media\/[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|gif|avif|heic|heif)$/i.test(wp);
          if (!allowedPresets.includes(wp) && !isSafeMediaPath) {
            res.status(400).json({ error: 'Invalid chat wallpaper selection.' });
            return;
          }
          updates.push(`${col} = ?`);
          values.push(wp);
          continue;
        }
        updates.push(`${col} = ?`);
        values.push(typeof rawVal === 'boolean' ? (rawVal ? 1 : 0) : rawVal);
      }
    }

    if (updates.length > 0) {
      updates.push('updated_at = ?');
      values.push(new Date().toISOString(), userId);
      db.prepare(`UPDATE user_settings SET ${updates.join(', ')} WHERE user_id = ?`).run(...values);
    }

    res.json({ user: getFullUserPayload(userId) });
  } catch (error) {
    console.error('Update settings error:', error);
    res.status(500).json({ error: 'Unable to save settings.' });
  }
});

authRouter.post('/change-password', requireAuth, (req: AuthedRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'New password must be at least 8 characters.' });
      return;
    }

    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string | null } | undefined;
    if (row?.password_hash && !verifyPassword(currentPassword, row.password_hash)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }

    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      hashPassword(newPassword),
      new Date().toISOString(),
      userId
    );
    res.json({ message: 'Password updated successfully.' });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({ error: 'Unable to update password.' });
  }
});

authRouter.post('/two-factor', requireAuth, (req: AuthedRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const enabled = Boolean(req.body?.enabled);
    const pin = String(req.body?.pin || '').trim();
    if (enabled && !/^\d{6}$/.test(pin)) {
      res.status(400).json({ error: 'Two-step verification requires a 6-digit PIN.' });
      return;
    }
    db.prepare('UPDATE users SET two_factor_enabled = ?, two_factor_pin_hash = ?, updated_at = ? WHERE id = ?').run(
      enabled ? 1 : 0,
      enabled ? hashPassword(pin) : null,
      new Date().toISOString(),
      userId
    );
    res.json({ user: getFullUserPayload(userId) });
  } catch (error) {
    console.error('2FA error:', error);
    res.status(500).json({ error: 'Unable to update two-step verification.' });
  }
});

authRouter.get('/sessions', requireAuth, (req: AuthedRequest, res) => {
  const rows = db.prepare(`
    SELECT id, device_label, ip_address, last_active_at, created_at,
           CASE WHEN id = ? THEN 1 ELSE 0 END AS is_current
    FROM active_sessions
    WHERE user_id = ?
    ORDER BY last_active_at DESC
  `).all(req.authUser!.sessionId, req.authUser!.id);
  res.json({ sessions: rows });
});

authRouter.delete('/sessions/:id', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM active_sessions WHERE id = ? AND user_id = ?').run(req.params.id, req.authUser!.id);
  res.json({ ok: true });
});

authRouter.get('/export', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const user = getFullUserPayload(userId);
  const contacts = db.prepare('SELECT * FROM contacts WHERE owner_id = ?').all(userId);
  const messages = db.prepare('SELECT id, conversation_id, message_type, body, created_at FROM messages WHERE sender_id = ?').all(userId);
  const calls = db.prepare(`
    SELECT c.* FROM calls c
    JOIN call_participants cp ON cp.call_id = c.id
    WHERE cp.user_id = ?
  `).all(userId);
  res.json({ exportedAt: new Date().toISOString(), user, contacts, messages, calls });
});

authRouter.post('/invite-code/regenerate', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.authUser!.id;
  const newCode = generateInviteCode();
  db.prepare('UPDATE users SET invite_code = ?, updated_at = ? WHERE id = ?').run(newCode, new Date().toISOString(), userId);
  res.json({ user: getFullUserPayload(userId) });
});

authRouter.delete('/account', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM users WHERE id = ?').run(req.authUser!.id);
  clearSessionCookie(res);
  res.json({ deleted: true });
});
