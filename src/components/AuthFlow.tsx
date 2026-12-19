import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  User as UserIcon,
} from 'lucide-react';
import { AsturaLogo } from './AsturaLogo.tsx';
import { apiFetch, setAuthToken, uploadMediaFile } from '../lib/api.ts';
import { signInWithGooglePopup } from '../lib/firebase.ts';
import type { UserProfile } from '../types.ts';

type AuthView = 'welcome' | 'login' | 'register' | 'verify' | 'forgot' | 'reset';

interface AuthFlowProps {
  onAuthenticated: (token: string, user: UserProfile) => void;
  initialInviteCode?: string | null;
}

export function AuthFlow({ onAuthenticated, initialInviteCode }: AuthFlowProps) {
  const [view, setView] = useState<AuthView>('welcome');
  const [legalDoc, setLegalDoc] = useState<'terms' | 'privacy' | null>(null);

  // Form fields
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Verification / Reset
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [verifiedSuccess, setVerifiedSuccess] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sandboxRestricted, setSandboxRestricted] = useState(false);
  const [info, setInfo] = useState('');

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setLoading(true);
      const reader = new FileReader();
      reader.onload = () => {
        setAvatarUrl(String(reader.result || ''));
        setLoading(false);
      };
      reader.readAsDataURL(file);
    } catch {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError('');
    setSandboxRestricted(false);
    setInfo('');
    setLoading(true);
    try {
      const cred = await signInWithGooglePopup();
      const idToken = await cred.user.getIdToken();
      const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/google', {
        method: 'POST',
        body: JSON.stringify({ idToken }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Sign-In failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfo('');
    setLoading(true);
    try {
      const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.token, res.user);
    } catch (err) {
      const eObj = err as Error & { data?: { requiresVerification?: boolean; email?: string } };
      if (eObj.data?.requiresVerification) {
        setEmail(String(eObj.data.email || email));
        setView('verify');
        setInfo('Your account is pending verification. Enter your 6-digit code or resend a new one.');
      } else {
        setError(eObj.message);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSandboxRestricted(false);
    setInfo('');
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ message: string; email: string; cooldownSeconds: number }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ fullName, email, password, avatarUrl: avatarUrl.startsWith('data:') ? '' : avatarUrl }),
      });
      setCooldown(res.cooldownSeconds || 30);
      setInfo(res.message);
      setView('verify');
    } catch (err) {
      const eObj = err as Error & { data?: { emailDeliveryConfigured?: boolean; sandboxRestricted?: boolean; pendingEmail?: string } };
      if (eObj.data?.sandboxRestricted) {
        setSandboxRestricted(true);
      }
      setError(eObj.message);
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch<{ verified: boolean; token: string; user: UserProfile }>('/api/auth/verify-code', {
        method: 'POST',
        body: JSON.stringify({ email, code }),
      });
      setVerifiedSuccess(true);
      setAuthToken(res.token);
      if (avatarUrl.startsWith('data:')) {
        try {
          const blob = await fetch(avatarUrl).then((r) => r.blob());
          const file = new File([blob], 'avatar.png', { type: blob.type || 'image/png' });
          const uploaded = await uploadMediaFile(file);
          await apiFetch('/api/auth/profile', {
            method: 'PATCH',
            body: JSON.stringify({ avatarUrl: uploaded.url }),
          });
          res.user.avatar_url = uploaded.url;
        } catch {
          // Avatar upload optional
        }
      }
      setTimeout(() => {
        onAuthenticated(res.token, res.user);
      }, 900);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendCode = async () => {
    if (cooldown > 0) return;
    setError('');
    setSandboxRestricted(false);
    setInfo('');
    setLoading(true);
    try {
      const res = await apiFetch<{ message: string; cooldownSeconds: number }>('/api/auth/resend-code', {
        method: 'POST',
        body: JSON.stringify({ email, purpose: 'register' }),
      });
      setCooldown(res.cooldownSeconds || 30);
      setInfo(res.message);
    } catch (err) {
      const eObj = err as Error & { data?: { sandboxRestricted?: boolean } };
      if (eObj.data?.sandboxRestricted) setSandboxRestricted(true);
      setError(eObj.message || 'Unable to resend code.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSandboxRestricted(false);
    setInfo('');
    setLoading(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setInfo(res.message);
      setView('reset');
    } catch (err) {
      const eObj = err as Error & { data?: { sandboxRestricted?: boolean } };
      if (eObj.data?.sandboxRestricted) setSandboxRestricted(true);
      setError(eObj.message || 'Failed to send reset code.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ email, code, newPassword }),
      });
      setInfo(res.message);
      setCode('');
      setNewPassword('');
      setView('login');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset password.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col lg:flex-row">
      {/* Left Brand / Editorial Panel */}
      <div className="relative lg:w-1/2 overflow-hidden flex flex-col justify-between px-5 pt-5 pb-4 sm:p-8 lg:p-14 border-b lg:border-b-0 lg:border-r border-[var(--gold-primary)]/20 pt-safe">
        <img
          src="/src/assets/images/asturachat_welcome_backdrop_1797554664651.jpg"
          alt="AsturaChat architectural obsidian and gold backdrop"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-50"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#060606] via-[#060606]/70 to-[#060606]/40" />
        <div className="pointer-events-none absolute -top-24 -right-24 w-72 h-72 rounded-full bg-[#F5CF65]/12 blur-3xl" />

        <div className="relative z-10 flex items-center gap-3">
          <div className="rounded-2xl gold-glow-subtle">
            <AsturaLogo size={42} />
          </div>
          <div>
            <span className="font-display text-2xl font-bold tracking-wide gold-text-gradient">AsturaChat</span>
            <p className="text-[11px] text-[#CFC19E] tracking-[0.16em]">Connect · Chat · Share</p>
          </div>
        </div>

        <div className="relative z-10 max-w-lg my-5 sm:my-7 lg:my-0">
          <h1 className="font-display text-[32px] sm:text-4xl lg:text-5xl font-bold leading-[1.1] text-[#F9F4E8]" style={{ textWrap: 'balance' }}>
            Private global messaging, crafted in gold and obsidian.
          </h1>
          <p className="mt-2.5 sm:mt-4 text-xs sm:text-sm lg:text-base text-[#C8BC9E] leading-relaxed max-w-md">
            End-to-end encrypted conversations, real-time Agora &amp; WebRTC voice and video calls, communities, and verified Gmail identity.
          </p>
          {initialInviteCode && (
            <p className="mt-3 text-xs text-[var(--gold-champagne)]">
              Invite code <span className="font-mono-tabular font-semibold">{initialInviteCode}</span> ready to accept after sign-in.
            </p>
          )}
        </div>

        <div className="relative z-10 flex items-center gap-4 text-[11px] sm:text-xs text-[#A39678]">
          <button type="button" onClick={() => setLegalDoc('terms')} className="hover:text-[var(--gold-champagne)] transition-colors cursor-pointer">
            Terms of Service
          </button>
          <span aria-hidden="true">·</span>
          <button type="button" onClick={() => setLegalDoc('privacy')} className="hover:text-[var(--gold-champagne)] transition-colors cursor-pointer">
            Privacy Policy
          </button>
        </div>
      </div>

      {/* Right Interactive Auth Panel */}
      <div className="flex-1 flex items-center justify-center px-5 py-6 sm:p-10 lg:p-16 pb-safe relative">
        <div className="pointer-events-none absolute bottom-0 left-1/2 -translate-x-1/2 w-80 h-40 rounded-full bg-[#D6AF45]/8 blur-3xl" />
        <div className="w-full max-w-md relative z-10">
          {view !== 'welcome' && (
            <button
              type="button"
              onClick={() => {
                setError('');
                setSandboxRestricted(false);
                setInfo('');
                setView(view === 'reset' ? 'forgot' : 'welcome');
              }}
              className="inline-flex items-center gap-2 text-sm text-[var(--text-secondary)] hover:text-[var(--gold-champagne)] mb-5 transition-colors min-h-[40px] cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
          )}

          {error && (
            <div className={`mb-5 p-4 rounded-xl text-sm space-y-3 ${
              sandboxRestricted
                ? 'bg-[#1D1508]/95 border border-[var(--gold-primary)]/55 text-[#F9E7B2] gold-border-glow'
                : 'alert-error'
            }`}>
              <p className="leading-relaxed">{error}</p>
              {sandboxRestricted && (
                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  disabled={loading}
                  className="w-full h-10 px-4 rounded-lg bg-[#16130D] hover:bg-[#231D11] border border-[var(--gold-primary)]/50 text-[var(--gold-champagne)] text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3.3 14.7 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12s4.3 9.6 9.6 9.6c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z" />
                  </svg>
                  <span>Continue with Google Instead</span>
                </button>
              )}
            </div>
          )}
          {info && (
            <div className="mb-5 p-3.5 rounded-xl bg-amber-950/50 border border-[var(--gold-primary)]/50 text-[var(--gold-champagne)] text-sm">
              {info}
            </div>
          )}

          {view === 'welcome' && (
            <div className="space-y-5 p-5 sm:p-7 rounded-2xl glass-surface border border-[var(--gold-primary)]/25 gold-border-glow">
              <div>
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-[var(--text-primary)]">Welcome to AsturaChat</h2>
                <p className="mt-1.5 text-xs sm:text-sm text-[var(--text-secondary)]">
                  Sign in with your verified Gmail account or create a new profile to connect instantly.
                </p>
              </div>

              <div className="space-y-3">
                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  disabled={loading}
                  className="liquid-btn-glass w-full h-12 px-5 rounded-2xl text-sm font-semibold text-[var(--text-primary)] flex items-center justify-center gap-3 cursor-pointer"
                >
                  <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3.3 14.7 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12s4.3 9.6 9.6 9.6c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z" />
                  </svg>
                  <span>Continue with Google</span>
                </button>

                <button
                  type="button"
                  onClick={() => setView('login')}
                  className="liquid-btn-gold w-full h-12 px-5 rounded-2xl text-sm font-bold cursor-pointer"
                >
                  Sign In with Email
                </button>

                <button
                  type="button"
                  onClick={() => setView('register')}
                  className="liquid-btn-glass w-full h-12 px-5 rounded-2xl text-[var(--gold-champagne)] text-sm font-semibold cursor-pointer"
                >
                  Create New Account
                </button>
              </div>
            </div>
          )}

          {view === 'login' && (
            <form onSubmit={handleLogin} className="space-y-4 glass-surface rounded-2xl p-6 sm:p-7 border border-[var(--gold-primary)]/24 gold-border-glow">
              <div>
                <h2 className="font-display text-3xl font-bold gold-text-gradient">Sign In</h2>
                <p className="mt-1 text-sm text-[var(--text-secondary)]">Access your encrypted AsturaChat workspace.</p>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">Email Address</label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[var(--text-secondary)] absolute left-3.5 top-3.5" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@gmail.com"
                    className="w-full h-11 pl-10 pr-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] focus:border-[var(--gold-primary)] outline-none text-sm"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">Password</label>
                  <button
                    type="button"
                    onClick={() => {
                      setError('');
                      setView('forgot');
                    }}
                    className="text-xs text-[var(--gold-champagne)] hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[var(--text-secondary)] absolute left-3.5 top-3.5" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full h-11 pl-10 pr-11 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] focus:border-[var(--gold-primary)] outline-none text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-2.5 p-1 text-[var(--text-secondary)]"
                    aria-label="Toggle password visibility"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full h-12 rounded-xl gold-btn font-bold text-sm disabled:opacity-50 cursor-pointer"
              >
                {loading ? 'Signing in...' : 'Sign In'}
              </button>

              <div className="text-center pt-2">
                <button
                  type="button"
                  onClick={() => setView('register')}
                  className="text-xs text-[var(--text-secondary)] hover:text-[var(--gold-champagne)]"
                >
                  New to AsturaChat? Create an account
                </button>
              </div>
            </form>
          )}

          {view === 'register' && (
            <form onSubmit={handleRegister} className="space-y-3.5 glass-surface rounded-2xl p-5 sm:p-6 border border-[var(--gold-primary)]/24 gold-border-glow">
              <div>
                <h2 className="font-display text-3xl font-bold gold-text-gradient">Create Account</h2>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                  Use Google for instant verified Gmail sign-up, or register with email for a 6-digit verification code.
                </p>
              </div>

              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={loading}
                className="liquid-btn-glass w-full h-11 px-4 rounded-xl text-xs font-semibold text-[var(--text-primary)] flex items-center justify-center gap-2.5 cursor-pointer"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3.3 14.7 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12s4.3 9.6 9.6 9.6c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z" />
                </svg>
                <span>Instant Sign-Up with Google</span>
              </button>

              <div className="flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                <div className="flex-1 gold-hairline" />
                <span>or email code</span>
                <div className="flex-1 gold-hairline" />
              </div>

              <div className="flex items-center gap-4 py-1">
                <label className="relative cursor-pointer group">
                  <div className="w-16 h-16 rounded-full border border-[var(--gold-primary)]/60 bg-[var(--bg-surface)] flex items-center justify-center overflow-hidden">
                    {avatarUrl ? (
                      <img src={avatarUrl} alt="Avatar preview" className="w-full h-full object-cover" />
                    ) : (
                      <Camera className="w-5 h-5 text-[var(--gold-champagne)]" />
                    )}
                  </div>
                  <input type="file" accept="image/*" onChange={handleAvatarUpload} className="hidden" />
                </label>
                <div className="text-xs text-[var(--text-secondary)]">
                  <p className="font-medium text-[var(--text-primary)]">Profile Photo (Optional)</p>
                  <p>Tap to select an image</p>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Full Name</label>
                <div className="relative">
                  <UserIcon className="w-4 h-4 text-[var(--text-secondary)] absolute left-3 top-3.5" />
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Amina Hassan"
                    className="w-full h-11 pl-9 pr-3.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] focus:border-[var(--gold-primary)] outline-none text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Gmail / Email Address</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@gmail.com"
                  className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] focus:border-[var(--gold-primary)] outline-none text-sm"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Password</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Min 8 characters"
                    className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] focus:border-[var(--gold-primary)] outline-none text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Confirm Password</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat password"
                    className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] focus:border-[var(--gold-primary)] outline-none text-sm"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full h-12 rounded-xl gold-btn font-bold text-sm disabled:opacity-50 cursor-pointer"
              >
                {loading ? 'Sending Verification Code...' : 'Register & Send 6-Digit Code'}
              </button>
            </form>
          )}

          {view === 'verify' && (
            <form onSubmit={handleVerifyCode} className="space-y-5 glass-surface rounded-2xl p-6 sm:p-7 border border-[var(--gold-primary)]/24 gold-border-glow">
              {verifiedSuccess ? (
                <div className="py-10 text-center space-y-3">
                  <CheckCircle2 className="w-14 h-14 text-emerald-400 mx-auto animate-bounce" />
                  <h2 className="font-display text-3xl font-bold text-[var(--gold-champagne)]">Account Activated</h2>
                  <p className="text-sm text-[var(--text-secondary)]">Redirecting to your AsturaChat dashboard...</p>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-xl bg-[var(--gold-primary)]/15 border border-[var(--gold-primary)]/40 flex items-center justify-center">
                      <ShieldCheck className="w-5 h-5 text-[var(--gold-champagne)]" />
                    </div>
                    <div>
                      <h2 className="font-display text-2xl font-bold">Verify Your Email</h2>
                      <p className="text-xs text-[var(--text-secondary)]">Sent to {email}</p>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-2">6-Digit Verification Code</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="000000"
                      className="w-full h-14 text-center font-mono-tabular text-2xl tracking-[0.45em] rounded-xl bg-[var(--bg-surface)] border border-[var(--gold-primary)]/60 focus:border-[var(--gold-champagne)] outline-none text-[var(--gold-champagne)]"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={loading || code.length !== 6}
                    className="w-full h-12 rounded-xl gold-btn font-bold text-sm disabled:opacity-50 cursor-pointer"
                  >
                    {loading ? 'Verifying...' : 'Verify & Activate Account'}
                  </button>

                  <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                    <span>Code expires in 10 minutes</span>
                    <button
                      type="button"
                      disabled={cooldown > 0 || loading}
                      onClick={handleResendCode}
                      className="inline-flex items-center gap-1.5 text-[var(--gold-champagne)] hover:underline disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>{cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend Code'}</span>
                    </button>
                  </div>
                </>
              )}
            </form>
          )}

          {view === 'forgot' && (
            <form onSubmit={handleForgotPassword} className="space-y-4 glass-surface rounded-2xl p-6 sm:p-7 border border-[var(--gold-primary)]/24 gold-border-glow">
              <div>
                <h2 className="font-display text-3xl font-bold gold-text-gradient">Reset Password</h2>
                <p className="mt-1 text-sm text-[var(--text-secondary)]">Enter your account email to receive a 6-digit recovery code.</p>
              </div>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@gmail.com"
                className="w-full h-11 px-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] focus:border-[var(--gold-primary)] outline-none text-sm"
              />
              <button
                type="submit"
                disabled={loading}
                className="w-full h-12 rounded-xl gold-btn font-bold text-sm cursor-pointer"
              >
                {loading ? 'Sending Code...' : 'Send Reset Code'}
              </button>
            </form>
          )}

          {view === 'reset' && (
            <form onSubmit={handleResetPassword} className="space-y-4 glass-surface rounded-2xl p-6 sm:p-7 border border-[var(--gold-primary)]/24 gold-border-glow">
              <div>
                <h2 className="font-display text-3xl font-bold gold-text-gradient">Enter Reset Code</h2>
                <p className="mt-1 text-sm text-[var(--text-secondary)]">Choose a new password for {email}.</p>
              </div>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="6-digit code"
                className="w-full h-12 text-center font-mono-tabular text-xl tracking-[0.35em] rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] outline-none"
              />
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password (min 8 chars)"
                className="w-full h-11 px-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] outline-none text-sm"
              />
              <button
                type="submit"
                disabled={loading}
                className="w-full h-12 rounded-xl gold-btn font-bold text-sm cursor-pointer"
              >
                {loading ? 'Updating...' : 'Update Password'}
              </button>
            </form>
          )}
        </div>
      </div>

      {legalDoc && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 space-y-4">
            <h3 className="font-display text-2xl font-bold text-[var(--gold-champagne)]">
              {legalDoc === 'terms' ? 'AsturaChat Terms of Service' : 'AsturaChat Privacy Policy'}
            </h3>
            <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
              {legalDoc === 'terms'
                ? 'AsturaChat connects verified users for private messaging, communities, status updates, and real-time voice and video calls. Abuse, spam, harassment, and impersonation are strictly prohibited and subject to account suspension.'
                : 'AsturaChat never requests or stores your Gmail password. Private 1-on-1 conversations support Web Crypto ECDH P-256 + AES-GCM-256 encryption. You control your last seen, profile photo, status visibility, data export, and account deletion at any time in Settings.'}
            </p>
            <button
              type="button"
              onClick={() => setLegalDoc(null)}
              className="px-5 py-2 rounded-xl bg-[var(--gold-primary)] text-[#080808] text-sm font-semibold"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
