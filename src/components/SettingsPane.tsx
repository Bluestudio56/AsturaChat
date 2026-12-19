import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Camera,
  Check,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  Globe,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  MailCheck,
  MessageSquare,
  Palette,
  RefreshCw,
  Shield,
  ShieldAlert,
  Trash2,
  Upload,
  User as UserIcon,
} from 'lucide-react';
import { apiFetch, uploadMediaFile } from '../lib/api.ts';
import { t } from '../lib/i18n.ts';
import { WALLPAPER_PRESETS, isCustomWallpaper, resolveWallpaperStyle } from '../lib/wallpapers.ts';
import { Avatar } from './AsturaLogo.tsx';
import type { LanguageCode, ThemeMode, UserProfile, UserSettings } from '../types.ts';

interface SettingsPaneProps {
  currentUser: UserProfile;
  onUserUpdated: (user: UserProfile) => void;
  onLogout: () => void;
}

type Section = 'hub' | 'account' | 'privacy' | 'security' | 'chats' | 'notifications' | 'appearance' | 'language' | 'admin';

export function SettingsPane({ currentUser, onUserUpdated, onLogout }: SettingsPaneProps) {
  const [section, setSection] = useState<Section>('hub');
  const [fullName, setFullName] = useState(currentUser.full_name);
  const [username, setUsername] = useState(currentUser.username);
  const [bio, setBio] = useState(currentUser.bio);
  const [statusMsg, setStatusMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [showInviteCode, setShowInviteCode] = useState(false);
  const [regeneratingInvite, setRegeneratingInvite] = useState(false);
  const [uploadingWallpaper, setUploadingWallpaper] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);

  // Security / Sessions
  const [sessions, setSessions] = useState<Array<{ id: string; device_label: string; ip_address: string; last_active_at: string; is_current: number }>>([]);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [twoFactorPin, setTwoFactorPin] = useState('');

  // Blocked users
  const [blockedUsers, setBlockedUsers] = useState<Array<{ blocked_id: string; username: string; full_name: string }>>([]);

  // Admin state
  const [adminOverview, setAdminOverview] = useState<{
    metrics: Record<string, number | boolean>;
    auditLogs: Array<{ id: string; action: string; target_id: string; details: string; created_at: string }>;
  } | null>(null);
  const [adminUsers, setAdminUsers] = useState<Array<{ id: string; email: string; username: string; full_name: string; status: string; admin_role: string | null }>>([]);
  const [adminReports, setAdminReports] = useState<Array<{ id: string; reporter_username: string; target_username: string; reason: string; status: string; created_at: string }>>([]);

  const settings = currentUser.settings!;
  const lang = settings?.language || 'en';

  const openSection = (next: Section) => {
    setStatusMsg('');
    setErrMsg('');
    setSection(next);
  };

  const saveSettingsPatch = async (patch: Partial<UserSettings>) => {
    setStatusMsg('');
    setErrMsg('');
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/settings', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      onUserUpdated(res.user);
      setStatusMsg('Settings saved.');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to save settings.');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg('');
    setStatusMsg('');
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ fullName, username, bio }),
      });
      onUserUpdated(res.user);
      setStatusMsg('Profile updated.');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to save profile.');
    }
  };

  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const uploaded = await uploadMediaFile(file);
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ avatarUrl: uploaded.url }),
      });
      onUserUpdated(res.user);
      setStatusMsg('Profile picture updated.');
    } catch {
      setErrMsg('Unable to update profile picture.');
    }
  };

  const handleWallpaperUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setErrMsg('Please select an image file (JPG, PNG, WebP, or GIF) for your chat wallpaper.');
      return;
    }
    setUploadingWallpaper(true);
    setErrMsg('');
    setStatusMsg('');
    try {
      const uploaded = await uploadMediaFile(file);
      await saveSettingsPatch({ chat_wallpaper: uploaded.url });
      setStatusMsg('Custom chat wallpaper applied.');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to upload wallpaper image.');
    } finally {
      setUploadingWallpaper(false);
    }
  };

  const handleSendAdminTestEmail = async () => {
    setTestingEmail(true);
    setErrMsg('');
    setStatusMsg('');
    try {
      const res = await apiFetch<{ sent: boolean; message?: string; error?: string }>('/api/admin/email/test', {
        method: 'POST',
      });
      setStatusMsg(res.message || 'Test verification email sent!');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Test verification email failed.');
    } finally {
      setTestingEmail(false);
    }
  };

  const handleCopyInvite = async () => {
    const link = `${window.location.origin}/?invite=${currentUser.invite_code}`;
    await navigator.clipboard.writeText(link).catch(() => {});
    setCopiedInvite(true);
    setStatusMsg('Private invite link copied.');
    setTimeout(() => setCopiedInvite(false), 1800);
  };

  const handleRegenerateInvite = async () => {
    setRegeneratingInvite(true);
    setErrMsg('');
    setStatusMsg('');
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/invite-code/regenerate', {
        method: 'POST',
      });
      onUserUpdated(res.user);
      setShowInviteCode(true);
      setStatusMsg('Private invite link regenerated. Previous links are now disabled.');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to regenerate invite link.');
    } finally {
      setRegeneratingInvite(false);
    }
  };

  const maskedInvite = showInviteCode ? currentUser.invite_code : 'AST-••••••';

  useEffect(() => {
    if (section === 'security') {
      void apiFetch<{ sessions: typeof sessions }>('/api/auth/sessions').then((r) => setSessions(r.sessions));
    } else if (section === 'privacy') {
      void apiFetch<{ blockedUsers: typeof blockedUsers }>('/api/contacts').then((r) => setBlockedUsers(r.blockedUsers));
    } else if (section === 'admin' && currentUser.admin_role) {
      void Promise.all([
        apiFetch<typeof adminOverview>('/api/admin/overview'),
        apiFetch<{ users: typeof adminUsers }>('/api/admin/users'),
        apiFetch<{ reports: typeof adminReports }>('/api/admin/reports'),
      ]).then(([ov, us, rep]) => {
        setAdminOverview(ov);
        setAdminUsers(us.users);
        setAdminReports(rep.reports);
      });
    }
  }, [section, currentUser.admin_role]);

  const handleExportData = async () => {
    const data = await apiFetch<Record<string, unknown>>('/api/auth/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `asturachat-export-${currentUser.username}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const menuGroups: Array<{
    title: string;
    items: Array<{ id: Exclude<Section, 'hub'>; label: string; subtitle: string; icon: React.ReactNode }>;
  }> = [
    {
      title: 'Profile & Protection',
      items: [
        { id: 'account', label: 'Account & Profile', subtitle: 'Name, username, bio, photo, and data export', icon: <UserIcon className="w-5 h-5" /> },
        { id: 'privacy', label: 'Privacy Controls', subtitle: 'Last seen, photo, status visibility, and blocked users', icon: <Lock className="w-5 h-5" /> },
        { id: 'security', label: 'Security & Devices', subtitle: 'Two-step verification, password, and active sessions', icon: <KeyRound className="w-5 h-5" /> },
      ],
    },
    {
      title: 'Experience',
      items: [
        { id: 'chats', label: 'Chats & Storage', subtitle: 'Wallpaper and automatic media downloads', icon: <MessageSquare className="w-5 h-5" /> },
        { id: 'notifications', label: 'Notifications', subtitle: 'Messages, groups, and incoming call alerts', icon: <Bell className="w-5 h-5" /> },
        { id: 'appearance', label: 'Appearance', subtitle: 'Obsidian Dark, Royal Gold, or Alabaster Light', icon: <Palette className="w-5 h-5" /> },
        { id: 'language', label: 'Language', subtitle: 'English, Somali, Arabic, Spanish, or French', icon: <Globe className="w-5 h-5" /> },
      ],
    },
  ];

  if (currentUser.admin_role) {
    menuGroups.push({
      title: 'Administration',
      items: [
        { id: 'admin', label: t(lang, 'adminDashboard'), subtitle: 'Metrics, user moderation, and reports', icon: <ShieldAlert className="w-5 h-5" /> },
      ],
    });
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-10 py-6 sm:py-8">
      <div className="w-full max-w-3xl mx-auto space-y-6 pb-8">
        {/* Own-Page Back Header for sub-pages */}
        {section !== 'hub' && (
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => openSection('hub')}
              className="liquid-btn-glass h-10 px-4 rounded-xl text-xs font-semibold text-[var(--gold-champagne)] inline-flex items-center gap-2 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Settings</span>
            </button>
          </div>
        )}

        {statusMsg && (
          <div role="status" className="p-3.5 rounded-2xl alert-success text-xs font-medium">
            {statusMsg}
          </div>
        )}
        {errMsg && (
          <div role="alert" className="p-3.5 rounded-2xl alert-error text-xs font-medium">
            {errMsg}
          </div>
        )}

        {/* MAIN SETTINGS HUB — Own dedicated page */}
        {section === 'hub' && (
          <div className="space-y-7">
            <div className="flex items-end justify-between gap-4">
              <div>
                <h1 className="font-display text-3xl sm:text-4xl font-bold gold-text-gradient">{t(lang, 'settings')}</h1>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
                  Manage your profile, privacy, security, and AsturaChat preferences.
                </p>
              </div>
            </div>

            {/* Hero Profile Card */}
            <div className="glass-surface rounded-3xl p-5 sm:p-6 border border-[var(--gold-primary)]/28 gold-border-glow flex flex-col sm:flex-row sm:items-center justify-between gap-5">
              <div className="flex items-center gap-4 min-w-0">
                <label className="relative cursor-pointer shrink-0 group">
                  <div className="p-0.5 rounded-full bg-gradient-to-br from-[#FFE388] via-[#D6AF45] to-[#8C6610] gold-glow-subtle">
                    <Avatar src={currentUser.avatar_url} name={currentUser.full_name} size={72} online />
                  </div>
                  <span className="absolute bottom-0 right-0 w-7 h-7 rounded-full liquid-btn-gold flex items-center justify-center">
                    <Camera className="w-3.5 h-3.5" />
                  </span>
                  <input type="file" accept="image/*" onChange={handleAvatarChange} className="hidden" />
                </label>
                <div className="min-w-0 space-y-0.5">
                  <h2 className="font-display text-2xl font-bold text-[var(--text-primary)] truncate">{currentUser.full_name}</h2>
                  <p className="text-xs text-[var(--gold-champagne)] truncate">@{currentUser.username}</p>
                  <p className="text-xs text-[var(--text-secondary)] truncate">{currentUser.email}</p>
                  <p className="text-xs text-[var(--text-secondary)] truncate pt-0.5">{currentUser.bio || 'Available on AsturaChat'}</p>
                </div>
              </div>

              <div className="flex flex-wrap sm:flex-col items-center sm:items-end gap-2 shrink-0">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowInviteCode((v) => !v)}
                    className="liquid-btn-glass h-10 w-10 rounded-xl flex items-center justify-center cursor-pointer"
                    title={showInviteCode ? 'Hide invite code' : 'Reveal invite code'}
                    aria-label={showInviteCode ? 'Hide invite code' : 'Reveal invite code'}
                  >
                    {showInviteCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyInvite}
                    className="liquid-btn-glass h-10 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                  >
                    {copiedInvite ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    <span className="font-mono-tabular">{copiedInvite ? 'Link Copied' : maskedInvite}</span>
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => openSection('account')}
                  className="liquid-btn-gold h-10 px-5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer"
                >
                  Edit Profile
                </button>
              </div>
            </div>

            {/* Grouped Settings Cards */}
            {menuGroups.map((group) => (
              <div key={group.title} className="space-y-2.5">
                <p className="text-[11px] font-semibold tracking-[0.14em] uppercase text-[var(--text-secondary)] px-1">
                  {group.title}
                </p>
                <div className="glass-surface rounded-2xl border border-[var(--gold-primary)]/20 divide-y divide-[var(--border-hairline)] overflow-hidden">
                  {group.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => openSection(item.id)}
                      className="w-full px-4 sm:px-5 py-4 flex items-center justify-between gap-4 text-left hover:bg-[var(--gold-primary)]/8 transition-colors cursor-pointer group"
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-[var(--gold-primary)]/12 border border-[var(--gold-primary)]/28 text-[var(--gold-champagne)] flex items-center justify-center shrink-0 group-hover:border-[var(--gold-champagne)]/60 transition-colors">
                          {item.icon}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-[var(--text-primary)] truncate">{item.label}</p>
                          <p className="text-xs text-[var(--text-secondary)] truncate">{item.subtitle}</p>
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[var(--text-secondary)] group-hover:text-[var(--gold-champagne)] shrink-0 transition-transform group-hover:translate-x-0.5" />
                    </button>
                  ))}
                </div>
              </div>
            ))}

            {/* Sign Out Button */}
            <div className="pt-2">
              <button
                type="button"
                onClick={onLogout}
                className="w-full h-12 rounded-2xl btn-danger-soft text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>{t(lang, 'logout')}</span>
              </button>
            </div>
          </div>
        )}

        {/* ACCOUNT SUB-PAGE */}
        {section === 'account' && (
          <div className="space-y-6 glass-surface rounded-3xl p-6 sm:p-8 border border-[var(--gold-primary)]/24">
            <div>
              <h2 className="font-display text-3xl font-bold gold-text-gradient">Account & Profile</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-1">Update how others discover and recognize you on AsturaChat.</p>
            </div>

            <div className="flex items-center gap-4">
              <label className="relative cursor-pointer">
                <Avatar src={currentUser.avatar_url} name={currentUser.full_name} size={76} />
                <span className="absolute bottom-0 right-0 w-7 h-7 rounded-full liquid-btn-gold flex items-center justify-center">
                  <Camera className="w-3.5 h-3.5" />
                </span>
                <input type="file" accept="image/*" onChange={handleAvatarChange} className="hidden" />
              </label>
              <div className="min-w-0">
                <p className="font-semibold">{currentUser.full_name}</p>
                <p className="text-xs text-[var(--text-secondary)]">@{currentUser.username} · {currentUser.email}</p>
              </div>
            </div>

            {/* Private Invite Link Controls */}
            <div className="p-4 rounded-2xl glass-card space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-[var(--text-primary)]">Private Invite Link</p>
                  <p className="text-xs text-[var(--text-secondary)]">Hidden from public chats. Share only with people you trust.</p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowInviteCode((v) => !v)}
                  className="liquid-btn-glass h-9 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  {showInviteCode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  <span>{showInviteCode ? 'Hide' : 'Show'}</span>
                </button>
              </div>
              <div className="px-3.5 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono-tabular text-xs text-[var(--gold-champagne)] break-all">
                {showInviteCode
                  ? `${window.location.origin}/?invite=${currentUser.invite_code}`
                  : `${window.location.origin}/?invite=AST-••••••`}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleCopyInvite}
                  className="liquid-btn-gold h-9 px-4 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedInvite ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedInvite ? 'Copied!' : 'Copy Invite Link'}</span>
                </button>
                <button
                  type="button"
                  disabled={regeneratingInvite}
                  onClick={handleRegenerateInvite}
                  className="liquid-btn-glass h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${regeneratingInvite ? 'animate-spin' : ''}`} />
                  <span>{regeneratingInvite ? 'Regenerating...' : 'Regenerate'}</span>
                </button>
              </div>
            </div>

            <div className="gold-hairline" />

            <form onSubmit={handleSaveProfile} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1.5">Full Name</label>
                  <input
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg-canvas)]/70 border border-[var(--border-hairline)] focus:border-[var(--gold-primary)] text-sm outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1.5">Username</label>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg-canvas)]/70 border border-[var(--border-hairline)] focus:border-[var(--gold-primary)] text-sm outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs text-[var(--text-secondary)] mb-1.5">About / Bio</label>
                <textarea
                  rows={3}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  className="w-full p-3.5 rounded-xl bg-[var(--bg-canvas)]/70 border border-[var(--border-hairline)] focus:border-[var(--gold-primary)] text-sm outline-none"
                />
              </div>
              <button type="submit" className="liquid-btn-gold px-7 h-11 rounded-xl font-bold text-sm cursor-pointer">
                Save Profile
              </button>
            </form>

            <div className="pt-5 border-t border-[var(--border-hairline)] flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleExportData}
                className="liquid-btn-glass px-4 h-10 rounded-xl text-xs font-semibold text-[var(--gold-champagne)] inline-flex items-center gap-2 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Export My Data (JSON)</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await apiFetch('/api/auth/account', { method: 'DELETE' });
                  onLogout();
                }}
                className="px-4 h-10 rounded-xl btn-danger-soft text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                <span>Delete Account Permanently</span>
              </button>
            </div>
          </div>
        )}

        {/* PRIVACY SUB-PAGE */}
        {section === 'privacy' && (
          <div className="space-y-6 glass-surface rounded-3xl p-6 sm:p-8 border border-[var(--gold-primary)]/24">
            <h2 className="font-display text-3xl font-bold gold-text-gradient">Privacy Controls</h2>
            <div className="divide-y divide-[var(--border-hairline)]">
              {(
                [
                  ['last_seen_privacy', 'Last Seen', ['everyone', 'contacts', 'except', 'nobody']],
                  ['profile_photo_privacy', 'Profile Photo', ['everyone', 'contacts', 'except', 'nobody']],
                  ['status_privacy', 'Status Updates', ['contacts', 'except', 'only']],
                  ['group_invite_privacy', 'Group Invitations', ['everyone', 'contacts', 'except']],
                ] as const
              ).map(([key, label, options]) => (
                <div key={key} className="flex items-center justify-between gap-4 py-3.5">
                  <span className="text-sm font-medium">{label}</span>
                  <select
                    value={settings[key]}
                    onChange={(e) => saveSettingsPatch({ [key]: e.target.value })}
                    className="h-10 px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs capitalize outline-none"
                  >
                    {options.map((opt) => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </select>
                </div>
              ))}

              <label className="flex items-center justify-between py-3.5 cursor-pointer">
                <span className="text-sm font-medium">Read Receipts</span>
                <input
                  type="checkbox"
                  checked={settings.read_receipts === 1}
                  onChange={(e) => saveSettingsPatch({ read_receipts: e.target.checked ? 1 : 0 })}
                  className="accent-[#F5CF65] w-4 h-4"
                />
              </label>

              <label className="flex items-center justify-between py-3.5 cursor-pointer">
                <span className="text-sm font-medium">Online Visibility</span>
                <input
                  type="checkbox"
                  checked={settings.online_visibility === 1}
                  onChange={(e) => saveSettingsPatch({ online_visibility: e.target.checked ? 1 : 0 })}
                  className="accent-[#F5CF65] w-4 h-4"
                />
              </label>
            </div>

            <div className="pt-2 space-y-2.5">
              <h3 className="text-sm font-semibold text-[var(--gold-champagne)]">Blocked Users ({blockedUsers.length})</h3>
              {blockedUsers.length === 0 ? (
                <p className="text-xs text-[var(--text-secondary)]">No blocked users.</p>
              ) : (
                blockedUsers.map((b) => (
                  <div key={b.blocked_id} className="p-3.5 rounded-xl glass-card flex items-center justify-between text-xs">
                    <span>{b.full_name} (@{b.username})</span>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/users/${b.blocked_id}/block`, { method: 'DELETE' });
                        setBlockedUsers((prev) => prev.filter((x) => x.blocked_id !== b.blocked_id));
                      }}
                      className="text-[var(--gold-champagne)] hover:underline cursor-pointer"
                    >
                      Unblock
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* SECURITY SUB-PAGE */}
        {section === 'security' && (
          <div className="space-y-6 glass-surface rounded-3xl p-6 sm:p-8 border border-[var(--gold-primary)]/24">
            <h2 className="font-display text-3xl font-bold gold-text-gradient">Security & Devices</h2>

            <div className="p-4 sm:p-5 rounded-2xl glass-card space-y-3">
              <div className="flex items-center gap-2.5">
                <Shield className="w-4 h-4 text-[var(--gold-champagne)]" />
                <p className="text-sm font-semibold">Two-Step Verification ({currentUser.two_factor_enabled ? 'Enabled' : 'Off'})</p>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  maxLength={6}
                  value={twoFactorPin}
                  onChange={(e) => setTwoFactorPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="6-digit PIN"
                  className="flex-1 h-10 px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm font-mono-tabular outline-none"
                />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await apiFetch<{ user: UserProfile }>('/api/auth/two-factor', {
                        method: 'POST',
                        body: JSON.stringify({ enabled: !currentUser.two_factor_enabled, pin: twoFactorPin }),
                      });
                      onUserUpdated(res.user);
                      setTwoFactorPin('');
                      setStatusMsg(currentUser.two_factor_enabled ? 'Two-step verification disabled.' : 'Two-step verification enabled.');
                    } catch (err) {
                      setErrMsg(err instanceof Error ? err.message : 'Unable to update two-step verification.');
                    }
                  }}
                  className="liquid-btn-gold px-5 h-10 rounded-xl text-xs font-bold cursor-pointer"
                >
                  {currentUser.two_factor_enabled ? 'Disable' : 'Enable'}
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-5 rounded-2xl glass-card space-y-3">
              <p className="text-sm font-semibold">Change Password</p>
              <input
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Current password"
                className="w-full h-10 px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm outline-none"
              />
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password (min 8 chars)"
                className="w-full h-10 px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm outline-none"
              />
              <button
                type="button"
                onClick={async () => {
                  try {
                    await apiFetch('/api/auth/change-password', {
                      method: 'POST',
                      body: JSON.stringify({ currentPassword, newPassword }),
                    });
                    setCurrentPassword('');
                    setNewPassword('');
                    setStatusMsg('Password updated.');
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : 'Unable to update password.');
                  }
                }}
                className="liquid-btn-glass px-5 h-10 rounded-xl text-[var(--gold-champagne)] text-xs font-semibold cursor-pointer"
              >
                Update Password
              </button>
            </div>

            <div className="space-y-2.5">
              <p className="text-sm font-semibold">Active Devices ({sessions.length})</p>
              {sessions.map((s) => (
                <div key={s.id} className="p-3.5 rounded-xl glass-card flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <p className="font-medium truncate">{s.device_label}</p>
                    <p className="text-[var(--text-secondary)] font-mono-tabular">
                      {s.is_current ? 'Current device' : new Date(s.last_active_at).toLocaleString()}
                    </p>
                  </div>
                  {!s.is_current && (
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/auth/sessions/${s.id}`, { method: 'DELETE' });
                        setSessions((prev) => prev.filter((x) => x.id !== s.id));
                      }}
                      className="text-red-400 hover:underline shrink-0 cursor-pointer"
                    >
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* CHATS & STORAGE SUB-PAGE */}
        {section === 'chats' && (
          <div className="space-y-6 glass-surface rounded-3xl p-6 sm:p-8 border border-[var(--gold-primary)]/24">
            <div>
              <h2 className="font-display text-3xl font-bold gold-text-gradient">Chats & Storage</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-1">
                Personalize your chat background wallpaper and automatic gallery saving.
              </p>
            </div>

            {/* Live Wallpaper Preview */}
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold flex items-center gap-2">
                  <ImageIcon className="w-4 h-4 text-[var(--gold-champagne)]" />
                  <span>Chat Wallpaper</span>
                </p>
                <label className="liquid-btn-gold h-9 px-4 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                  {uploadingWallpaper ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                  <span>{uploadingWallpaper ? 'Uploading...' : 'Upload Image'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    disabled={uploadingWallpaper}
                    onChange={handleWallpaperUpload}
                    className="hidden"
                  />
                </label>
              </div>

              <div
                className="h-36 rounded-2xl border border-[var(--gold-primary)]/35 p-4 flex flex-col justify-between overflow-hidden"
                style={resolveWallpaperStyle(settings.chat_wallpaper)}
              >
                <div className="self-start max-w-[75%] px-3 py-1.5 rounded-xl bg-[var(--bg-surface)]/90 border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] backdrop-blur-sm">
                  Hey! Love the new wallpaper.
                </div>
                <div className="self-end max-w-[75%] px-3 py-1.5 rounded-xl bg-gradient-to-br from-[#F5CF65] to-[#D6AF45] text-[#140f03] text-xs font-medium">
                  Thanks — custom image works everywhere!
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {WALLPAPER_PRESETS.map((preset) => {
                  const selected = settings.chat_wallpaper === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => void saveSettingsPatch({ chat_wallpaper: preset.id })}
                      className={`rounded-xl overflow-hidden border text-left cursor-pointer transition-all ${
                        selected
                          ? 'border-[var(--gold-neon)] ring-2 ring-[var(--gold-primary)]/40'
                          : 'border-[var(--border-hairline)] hover:border-[var(--gold-primary)]'
                      }`}
                    >
                      <div className="h-14 w-full" style={preset.style} />
                      <div className="p-2 bg-[var(--bg-surface)]">
                        <p className="text-[11px] font-semibold truncate">{preset.label}</p>
                      </div>
                    </button>
                  );
                })}
              </div>

              {isCustomWallpaper(settings.chat_wallpaper) && (
                <div className="flex items-center justify-between text-xs p-3 rounded-xl glass-card">
                  <span className="text-[var(--gold-champagne)] font-semibold">Custom uploaded wallpaper active</span>
                  <button
                    type="button"
                    onClick={() => void saveSettingsPatch({ chat_wallpaper: 'constellation' })}
                    className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline cursor-pointer"
                  >
                    Reset to default
                  </button>
                </div>
              )}
            </div>

            <div className="gold-hairline" />

            <label className="flex items-start justify-between gap-4 py-1 cursor-pointer">
              <div>
                <p className="text-sm font-medium">Auto-save Shared Photos &amp; Videos</p>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Automatically downloads and caches incoming media sent by others. You can also tap Save on any photo or video to add it to your phone gallery.
                </p>
              </div>
              <input
                type="checkbox"
                checked={settings.auto_download_media === 1}
                onChange={(e) => saveSettingsPatch({ auto_download_media: e.target.checked ? 1 : 0 })}
                className="accent-[#F5CF65] w-4 h-4 mt-1 shrink-0"
              />
            </label>
          </div>
        )}

        {/* NOTIFICATIONS SUB-PAGE */}
        {section === 'notifications' && (
          <div className="space-y-5 glass-surface rounded-3xl p-6 sm:p-8 border border-[var(--gold-primary)]/24">
            <h2 className="font-display text-3xl font-bold gold-text-gradient">Notifications</h2>
            <div className="divide-y divide-[var(--border-hairline)]">
              {(
                [
                  ['notify_messages', 'Message Notifications'],
                  ['notify_groups', 'Group Notifications'],
                  ['notify_calls', 'Incoming Call Notifications'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex items-center justify-between py-3.5 cursor-pointer">
                  <span className="text-sm font-medium">{label}</span>
                  <input
                    type="checkbox"
                    checked={settings[key] === 1}
                    onChange={(e) => saveSettingsPatch({ [key]: e.target.checked ? 1 : 0 })}
                    className="accent-[#F5CF65] w-4 h-4"
                  />
                </label>
              ))}
            </div>
          </div>
        )}

        {/* APPEARANCE SUB-PAGE */}
        {section === 'appearance' && (
          <div className="space-y-5 glass-surface rounded-3xl p-6 sm:p-8 border border-[var(--gold-primary)]/24">
            <h2 className="font-display text-3xl font-bold gold-text-gradient">Appearance</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {(
                [
                  ['dark', 'Obsidian Dark', 'Deep matte black with neon gold'],
                  ['gold', 'Royal Gold', 'Warm bronze-gold luxury glass'],
                  ['light', 'Alabaster Light', 'Bright ivory with burnished gold'],
                ] as Array<[ThemeMode, string, string]>
              ).map(([mode, label, desc]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => saveSettingsPatch({ theme: mode })}
                  className={`p-5 rounded-2xl text-left cursor-pointer transition-all ${
                    settings.theme === mode ? 'liquid-btn-gold' : 'liquid-btn-glass text-[var(--text-primary)]'
                  }`}
                >
                  <p className="text-sm font-bold">{label}</p>
                  <p className={`text-xs mt-1 ${settings.theme === mode ? 'text-[#231904]' : 'text-[var(--text-secondary)]'}`}>{desc}</p>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* LANGUAGE SUB-PAGE */}
        {section === 'language' && (
          <div className="space-y-5 glass-surface rounded-3xl p-6 sm:p-8 border border-[var(--gold-primary)]/24">
            <h2 className="font-display text-3xl font-bold gold-text-gradient">Language</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(
                [
                  ['en', 'English'],
                  ['so', 'Soomaali (Somali)'],
                  ['ar', 'العربية (Arabic)'],
                  ['es', 'Español (Spanish)'],
                  ['fr', 'Français (French)'],
                ] as Array<[LanguageCode, string]>
              ).map(([code, label]) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => saveSettingsPatch({ language: code })}
                  className={`p-4 rounded-2xl text-left text-sm font-semibold cursor-pointer transition-all ${
                    settings.language === code ? 'liquid-btn-gold' : 'liquid-btn-glass text-[var(--text-primary)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ADMIN CONSOLE SUB-PAGE */}
        {section === 'admin' && currentUser.admin_role && (
          <div className="space-y-6 glass-surface rounded-3xl p-6 sm:p-8 border border-[var(--gold-primary)]/28">
            <div>
              <h2 className="font-display text-3xl font-bold gold-text-gradient">Admin Console</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-1">Role: {currentUser.admin_role.toUpperCase()} · {currentUser.email}</p>
            </div>

            {adminOverview && (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    ['Total Users', adminOverview.metrics.totalUsers],
                    ['Online Now', adminOverview.metrics.activeUsers],
                    ['24h Signups', adminOverview.metrics.newRegistrations],
                    ['Conversations', adminOverview.metrics.totalConversations],
                    ['Messages', adminOverview.metrics.totalMessages],
                    ['Calls', adminOverview.metrics.totalCalls],
                    ['Open Reports', adminOverview.metrics.openReports],
                    ['Media Storage', `${Math.round(Number(adminOverview.metrics.storageBytes || 0) / 1024)} KB`],
                  ].map(([k, v]) => (
                    <div key={String(k)} className="p-4 rounded-2xl glass-card">
                      <p className="text-xs text-[var(--text-secondary)]">{k}</p>
                      <p className="text-xl font-bold font-mono-tabular mt-1 text-[var(--gold-champagne)]">{String(v)}</p>
                    </div>
                  ))}
                </div>

                <div className="p-4 sm:p-5 rounded-2xl glass-card text-xs space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-[var(--gold-champagne)] flex items-center gap-1.5 text-sm">
                      <MailCheck className="w-4 h-4" />
                      <span>Email Verification Service (Resend &amp; Gmail SMTP)</span>
                    </p>
                    <button
                      type="button"
                      disabled={testingEmail}
                      onClick={() => void handleSendAdminTestEmail()}
                      className="liquid-btn-gold h-9 px-4 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      {testingEmail && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{testingEmail ? 'Sending Test...' : 'Send Test Verification Email'}</span>
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div className="p-3 rounded-xl bg-[var(--bg-canvas)]/70 border border-[var(--border-hairline)]">
                      <p className="text-[11px] text-[var(--text-secondary)]">RESEND_API_KEY</p>
                      <p className={`text-xs font-semibold mt-0.5 ${adminOverview.metrics.resendConfigured ? 'text-emerald-500' : 'text-red-500'}`}>
                        {adminOverview.metrics.resendConfigured ? 'Connected in Secrets' : 'Not set — add in Secrets panel'}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[var(--bg-canvas)]/70 border border-[var(--border-hairline)]">
                      <p className="text-[11px] text-[var(--text-secondary)]">RESEND_FROM_EMAIL (Verified Domain)</p>
                      <p className={`text-xs font-semibold mt-0.5 ${adminOverview.metrics.resendFromConfigured ? 'text-emerald-500' : 'text-amber-500'}`}>
                        {adminOverview.metrics.resendFromConfigured ? 'Custom sender configured' : 'Using default sandbox sender'}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[var(--bg-canvas)]/70 border border-[var(--border-hairline)]">
                      <p className="text-[11px] text-[var(--text-secondary)]">Gmail SMTP (All Recipients)</p>
                      <p className={`text-xs font-semibold mt-0.5 ${adminOverview.metrics.gmailSmtpConfigured ? 'text-emerald-500' : 'text-amber-500'}`}>
                        {adminOverview.metrics.gmailSmtpConfigured ? 'Connected in Secrets' : 'Optional — add GMAIL_USER & GMAIL_APP_PASSWORD'}
                      </p>
                    </div>
                  </div>
                  <p className="text-[var(--text-secondary)] leading-relaxed">
                    Manage credentials strictly in AI Studio <strong>Secrets</strong>: either a verified domain with <code>RESEND_FROM_EMAIL</code>, or a real Gmail address with a 16-character Google App Password (<code>GMAIL_USER</code> &amp; <code>GMAIL_APP_PASSWORD</code>).
                    Agora RTC Token Server: {adminOverview.metrics.agoraConfigured ? 'Configured' : 'WebRTC peer-to-peer active (add AGORA_APP_ID & AGORA_APP_CERTIFICATE in Secrets for relay)'}.
                  </p>
                </div>
              </>
            )}

            <div className="space-y-2.5">
              <h3 className="text-sm font-semibold">User Management</h3>
              <div className="rounded-2xl glass-card divide-y divide-[var(--border-hairline)] overflow-hidden">
                {adminUsers.map((u) => (
                  <div key={u.id} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-semibold truncate">{u.full_name} (@{u.username})</p>
                      <p className="text-[var(--text-secondary)] truncate">{u.email} · {u.status} · {u.admin_role || 'user'}</p>
                    </div>
                    {u.id !== currentUser.id && (
                      <button
                        type="button"
                        onClick={async () => {
                          const next = u.status === 'suspended' ? 'active' : 'suspended';
                          await apiFetch(`/api/admin/users/${u.id}/status`, {
                            method: 'PATCH',
                            body: JSON.stringify({ status: next }),
                          });
                          setAdminUsers((prev) => prev.map((x) => (x.id === u.id ? { ...x, status: next } : x)));
                        }}
                        className="liquid-btn-glass px-3.5 h-8 rounded-lg text-[var(--gold-champagne)] font-semibold shrink-0 cursor-pointer"
                      >
                        {u.status === 'suspended' ? 'Restore' : 'Suspend'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              <h3 className="text-sm font-semibold">Moderation Reports ({adminReports.length})</h3>
              <div className="rounded-2xl glass-card divide-y divide-[var(--border-hairline)] overflow-hidden">
                {adminReports.length === 0 ? (
                  <p className="p-4 text-xs text-[var(--text-secondary)]">No open moderation reports.</p>
                ) : (
                  adminReports.map((r) => (
                    <div key={r.id} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                      <div>
                        <p className="font-semibold">@{r.target_username} reported by @{r.reporter_username}</p>
                        <p className="text-[var(--text-secondary)]">{r.reason} · Status: {r.status}</p>
                      </div>
                      {r.status === 'open' && (
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/admin/reports/${r.id}`, {
                              method: 'PATCH',
                              body: JSON.stringify({ status: 'resolved', resolution_notes: 'Reviewed by admin' }),
                            });
                            setAdminReports((prev) => prev.map((x) => (x.id === r.id ? { ...x, status: 'resolved' } : x)));
                          }}
                          className="liquid-btn-gold px-3.5 h-8 rounded-lg font-bold cursor-pointer"
                        >
                          Resolve
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
