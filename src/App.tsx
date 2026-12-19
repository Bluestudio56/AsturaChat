import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  CircleDot,
  MessageSquare,
  Phone,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, getAuthToken, setAuthToken } from './lib/api.ts';
import { ensureUserKeyPair } from './lib/crypto.ts';
import { signOutFirebase } from './lib/firebase.ts';
import { t } from './lib/i18n.ts';
import { AsturaLogo, Avatar } from './components/AsturaLogo.tsx';
import { AuthFlow } from './components/AuthFlow.tsx';
import { CallOverlay } from './components/CallOverlay.tsx';
import { CallsPane } from './components/CallsPane.tsx';
import { ChatsPane } from './components/ChatsPane.tsx';
import { CommunitiesPane } from './components/CommunitiesPane.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { SettingsPane } from './components/SettingsPane.tsx';
import { UpdatesPane } from './components/UpdatesPane.tsx';
import type {
  AppNotification,
  CallRecord,
  Conversation,
  MainTab,
  UserProfile,
} from './types.ts';

export default function App() {
  const [booting, setBooting] = useState(true);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [activeTab, setActiveTab] = useState<MainTab>('chats');

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [showNotifs, setShowNotifs] = useState(false);

  const [typingUsers, setTypingUsers] = useState<Record<string, string[]>>({});
  const [latestMessageEvent, setLatestMessageEvent] = useState<{ type: string; payload: unknown } | null>(null);

  // Calling state
  const [activeCall, setActiveCall] = useState<{ call: CallRecord; isIncoming: boolean } | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsSignalRef = useRef<((type: string, payload: Record<string, unknown>) => void) | null>(null);

  // Invite query param
  const [pendingInviteCode, setPendingInviteCode] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('invite');
  });

  // Apply theme & RTL direction
  useEffect(() => {
    const theme = currentUser?.settings?.theme || 'dark';
    const lang = currentUser?.settings?.language || 'en';
    const root = document.documentElement;
    root.classList.remove('theme-light', 'theme-gold');
    if (theme === 'light') root.classList.add('theme-light');
    else if (theme === 'gold') root.classList.add('theme-gold');
    root.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [currentUser?.settings?.theme, currentUser?.settings?.language]);

  // Restore active session on boot (retries once on transient server restart / network blip)
  useEffect(() => {
    let active = true;
    const minSplash = new Promise((r) => setTimeout(r, 750));
    const checkSession = async (): Promise<{ token: string; user: UserProfile } | null> => {
      try {
        return await apiFetch<{ token: string; user: UserProfile }>('/api/auth/me');
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status === 401) return null;
        await new Promise((r) => setTimeout(r, 900));
        return apiFetch<{ token: string; user: UserProfile }>('/api/auth/me').catch(() => null);
      }
    };

    Promise.all([minSplash, checkSession()]).then(([, session]) => {
      if (!active) return;
      if (session?.user && session.token) {
        setAuthToken(session.token);
        setCurrentUser(session.user);
      }
      setBooting(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const refreshConversations = useCallback(async () => {
    if (!currentUser) return;
    try {
      const res = await apiFetch<{ conversations: Conversation[] }>('/api/conversations');
      setConversations(res.conversations);
    } catch {
      // Ignore transient reconnect error
    }
  }, [currentUser]);

  const refreshNotifications = useCallback(async () => {
    if (!currentUser) return;
    try {
      const res = await apiFetch<{ notifications: AppNotification[] }>('/api/notifications');
      setNotifications(res.notifications);
    } catch {
      // Ignore transient reconnect error
    }
  }, [currentUser]);

  // Sync E2EE public key + initial data when signed in
  useEffect(() => {
    if (!currentUser) return;
    void refreshConversations();
    void refreshNotifications();

    void ensureUserKeyPair(currentUser.id).then(async (publicKeyJwk) => {
      if (currentUser.public_key_jwk !== publicKeyJwk) {
        await apiFetch('/api/auth/profile', {
          method: 'PATCH',
          body: JSON.stringify({ publicKeyJwk }),
        }).catch(() => {});
      }
    });

    if (pendingInviteCode) {
      const code = pendingInviteCode;
      setPendingInviteCode(null);
      window.history.replaceState({}, '', '/');
      void apiFetch<{ conversationId?: string }>(`/api/invites/${encodeURIComponent(code)}/accept`, {
        method: 'POST',
      })
        .then((res) => {
          void refreshConversations();
          if (res.conversationId) {
            setActiveTab('chats');
            setActiveConversationId(res.conversationId);
          }
        })
        .catch(() => {});
    }
  }, [currentUser?.id]);

  // WebSocket real-time connection with auto-reconnect
  useEffect(() => {
    if (!currentUser) return;
    let closedByUser = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      const token = getAuthToken();
      if (!token) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`);
      wsRef.current = ws;

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as { type: string; payload: Record<string, unknown> };

          if (msg.type.startsWith('message:')) {
            setLatestMessageEvent(msg);
          } else if (msg.type === 'typing:start') {
            const convId = String(msg.payload.conversationId || '');
            const uid = String(msg.payload.userId || '');
            setTypingUsers((prev) => ({
              ...prev,
              [convId]: Array.from(new Set([...(prev[convId] || []), uid])),
            }));
          } else if (msg.type === 'typing:stop') {
            const convId = String(msg.payload.conversationId || '');
            const uid = String(msg.payload.userId || '');
            setTypingUsers((prev) => ({
              ...prev,
              [convId]: (prev[convId] || []).filter((x) => x !== uid),
            }));
          } else if (msg.type === 'presence:update') {
            void refreshConversations();
          } else if (msg.type === 'notification:new') {
            const notif = msg.payload as unknown as AppNotification;
            setNotifications((prev) => [notif, ...prev]);
          } else if (msg.type === 'call:incoming') {
            const incomingCall = msg.payload as unknown as CallRecord;
            setActiveCall({ call: incomingCall, isIncoming: true });
          } else if (msg.type === 'call:declined' || msg.type === 'call:ended' || msg.type === 'call:missed') {
            const endedId = String(msg.payload.callId || '');
            setActiveCall((prev) => (prev && prev.call.id === endedId ? null : prev));
          } else if (msg.type === 'call:accepted' || msg.type.startsWith('webrtc:')) {
            wsSignalRef.current?.(msg.type, msg.payload);
          }
        } catch {
          // Ignore malformed WS payloads
        }
      };

      ws.onclose = () => {
        if (!closedByUser) {
          reconnectTimer = setTimeout(connect, 2500);
        }
      };
    };

    connect();

    return () => {
      closedByUser = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [currentUser?.id, refreshConversations]);

  const wsSend = useCallback((type: string, payload: Record<string, unknown>) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type, payload }));
    }
  }, []);

  const handleStartCall = async (callType: 'voice' | 'video', targetUserIds: string[], conversationId?: string) => {
    if (targetUserIds.length === 0) return;
    const res = await apiFetch<{ call: CallRecord }>('/api/calls/initiate', {
      method: 'POST',
      body: JSON.stringify({ callType, targetUserIds, conversationId }),
    });
    setActiveCall({ call: res.call, isIncoming: false });
  };

  const handleReplyToStatus = async (userId: string, replyText: string) => {
    const res = await apiFetch<{ conversationId: string }>('/api/conversations/direct', {
      method: 'POST',
      body: JSON.stringify({ peerUserId: userId }),
    });
    await apiFetch(`/api/conversations/${res.conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messageType: 'text', body: replyText }),
    });
    await refreshConversations();
    setActiveConversationId(res.conversationId);
    setActiveTab('chats');
  };

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    await signOutFirebase().catch(() => {});
    setAuthToken(null);
    setCurrentUser(null);
    setConversations([]);
    setActiveConversationId(null);
  };

  // Luxury Splash Screen
  if (booting) {
    return (
      <div className="min-h-[100dvh] bg-[#060606] text-[#F7F3E8] flex flex-col items-center justify-center p-6 gap-5 pt-safe pb-safe">
        <div className="p-3 rounded-3xl gold-glow-neon">
          <AsturaLogo size={80} />
        </div>
        <div className="text-center space-y-1.5">
          <h1 className="font-display text-4xl font-bold tracking-wide gold-text-gradient">AsturaChat</h1>
          <p className="text-xs tracking-[0.24em] text-[#B0A384] uppercase">Connect · Chat · Share</p>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <>
        <OfflineIndicator />
        <AuthFlow
          initialInviteCode={pendingInviteCode}
          onAuthenticated={(token, user) => {
            setAuthToken(token);
            setCurrentUser(user);
          }}
        />
      </>
    );
  }

  const lang = currentUser.settings?.language || 'en';
  const unreadChatCount = conversations.reduce((sum, c) => sum + (c.unread_count || 0), 0);
  const unreadNotifCount = notifications.filter((n) => !n.read_at).length;

  const tabs: Array<{ id: MainTab; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'chats', label: t(lang, 'chats'), icon: <MessageSquare className="w-5 h-5" />, badge: unreadChatCount },
    { id: 'updates', label: t(lang, 'updates'), icon: <CircleDot className="w-5 h-5" /> },
    { id: 'communities', label: t(lang, 'communities'), icon: <Users className="w-5 h-5" /> },
    { id: 'calls', label: t(lang, 'calls'), icon: <Phone className="w-5 h-5" /> },
    { id: 'settings', label: t(lang, 'settings'), icon: <Settings className="w-5 h-5" /> },
  ];

  const hideMobileNav = activeTab === 'chats' && Boolean(activeConversationId);

  return (
    <div className="h-[100dvh] w-screen overflow-hidden flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <OfflineIndicator />

      {/* Top Bar (3-zone contract) */}
      <header className={`${hideMobileNav ? 'hidden md:flex' : 'flex'} glass-bar min-h-[3.5rem] pt-safe px-4 sm:px-6 border-b border-[var(--gold-primary)]/22 items-center justify-between gap-4 shrink-0 z-30`}>
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0 py-2">
          <AsturaLogo size={32} />
          <span className="font-display text-xl font-bold gold-text-gradient">AsturaChat</span>
        </div>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`py-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer flex items-center gap-1.5 ${
                activeTab === tab.id
                  ? 'text-[var(--gold-champagne)] border-b-2 border-[var(--gold-champagne)] font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span>{tab.label}</span>
              {tab.badge ? (
                <span className="font-mono-tabular text-xs text-[var(--gold-champagne)]">· {tab.badge}</span>
              ) : null}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2 shrink-0 py-2">
          <button
            type="button"
            onClick={async () => {
              setShowNotifs(!showNotifs);
              if (!showNotifs && unreadNotifCount > 0) {
                await apiFetch('/api/notifications/read-all', { method: 'POST' }).catch(() => {});
                setNotifications((prev) => prev.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() })));
              }
            }}
            className="relative w-9 h-9 rounded-xl hover:bg-[var(--bg-elevated)] border border-transparent hover:border-[var(--gold-primary)]/30 flex items-center justify-center cursor-pointer transition-colors"
            title="Notifications"
          >
            <Bell className="w-4 h-4 text-[var(--gold-champagne)]" />
            {unreadNotifCount > 0 && (
              <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[var(--gold-neon)]" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className="flex items-center gap-2 cursor-pointer"
            title="Profile & Settings"
          >
            <Avatar src={currentUser.avatar_url} name={currentUser.full_name} size={34} online />
          </button>
        </div>
      </header>

      {/* Main Content Workspace */}
      <main className={`flex-1 flex min-h-0 overflow-hidden ${hideMobileNav ? '' : 'pb-[calc(4rem+env(safe-area-inset-bottom,0px))] md:pb-0'}`}>
        {activeTab === 'chats' && (
          <ChatsPane
            currentUser={currentUser}
            conversations={conversations}
            activeConversationId={activeConversationId}
            onSelectConversation={setActiveConversationId}
            onRefreshConversations={refreshConversations}
            onStartCall={handleStartCall}
            typingUsers={typingUsers}
            wsSend={wsSend}
            latestMessageEvent={latestMessageEvent}
          />
        )}

        {activeTab === 'updates' && (
          <UpdatesPane currentUser={currentUser} onReplyToStatus={handleReplyToStatus} />
        )}

        {activeTab === 'communities' && (
          <CommunitiesPane
            onOpenChannel={(conversationId) => {
              void refreshConversations();
              setActiveConversationId(conversationId);
              setActiveTab('chats');
            }}
          />
        )}

        {activeTab === 'calls' && (
          <CallsPane currentUser={currentUser} onStartCall={(type, ids) => handleStartCall(type, ids)} />
        )}

        {activeTab === 'settings' && (
          <SettingsPane
            currentUser={currentUser}
            onUserUpdated={setCurrentUser}
            onLogout={handleLogout}
          />
        )}
      </main>

      {/* Mobile Bottom Navigation Bar */}
      {!hideMobileNav && (
        <nav className="md:hidden fixed bottom-0 left-0 right-0 pb-safe glass-bar border-t border-[var(--gold-primary)]/24 z-40">
          <div className="h-16 grid grid-cols-5 items-center">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative min-h-[48px] flex flex-col items-center justify-center gap-0.5 cursor-pointer transition-colors ${
                    active ? 'text-[var(--gold-champagne)]' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {active && (
                    <span className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-0.5 rounded-full bg-[var(--gold-neon)] shadow-[0_0_10px_var(--gold-neon)]" />
                  )}
                  <div className="relative">
                    {tab.icon}
                    {tab.badge ? (
                      <span className="absolute -top-1.5 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-[var(--gold-champagne)] text-[#080808] text-[10px] font-bold font-mono-tabular flex items-center justify-center">
                        {tab.badge > 99 ? '99+' : tab.badge}
                      </span>
                    ) : null}
                  </div>
                  <span className="text-[10px] font-medium whitespace-nowrap">{tab.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* Notifications Drawer */}
      {showNotifs && (
        <div className="fixed top-[calc(3.75rem+env(safe-area-inset-top,0px))] right-4 z-50 w-80 max-w-[calc(100vw-2rem)] max-h-96 rounded-2xl bg-[var(--bg-surface)] border border-[var(--gold-primary)]/30 gold-glow-subtle shadow-2xl flex flex-col overflow-hidden">
          <div className="p-3.5 border-b border-[var(--border-hairline)] flex items-center justify-between">
            <span className="font-semibold text-sm">Notifications</span>
            <button type="button" onClick={() => setShowNotifs(false)}>
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-hairline)]">
            {notifications.length === 0 ? (
              <p className="p-6 text-center text-xs text-[var(--text-secondary)]">You are all caught up.</p>
            ) : (
              notifications.map((n) => (
                <div key={n.id} className="p-3 text-xs space-y-1">
                  <p className="font-semibold text-[var(--gold-champagne)]">{n.title}</p>
                  <p className="text-[var(--text-secondary)]">{n.body}</p>
                  <p className="text-[10px] text-[var(--text-secondary)] font-mono-tabular">
                    {new Date(n.created_at).toLocaleString()}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Real-Time Agora / WebRTC Voice & Video Call Overlay */}
      {activeCall && (
        <CallOverlay
          call={activeCall.call}
          currentUser={currentUser}
          isIncoming={activeCall.isIncoming}
          wsSend={wsSend}
          wsSignalRef={wsSignalRef}
          latestMessageEvent={latestMessageEvent}
          onClosed={() => setActiveCall(null)}
        />
      )}
    </div>
  );
}
