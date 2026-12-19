import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  BellOff,
  Check,
  CheckCheck,
  Copy,
  Download,
  Edit3,
  FileText,
  Forward,
  Link2,
  Lock,
  MapPin,
  Mic,
  Paperclip,
  Phone,
  Pin,
  Plus,
  Reply,
  Search,
  Send,
  ShieldAlert,
  Smile,
  Square,
  Star,
  Trash2,
  UserPlus,
  Users,
  Video,
  X,
} from 'lucide-react';
import { apiFetch, uploadMediaFile } from '../lib/api.ts';
import { decryptMessageText, encryptMessageText } from '../lib/crypto.ts';
import { saveMediaToDevice } from '../lib/mediaSave.ts';
import { resolveWallpaperStyle } from '../lib/wallpapers.ts';
import { t } from '../lib/i18n.ts';
import { Avatar } from './AsturaLogo.tsx';
import type { ChatMessage, Conversation, PeerUser, UserProfile } from '../types.ts';

interface ChatsPaneProps {
  currentUser: UserProfile;
  conversations: Conversation[];
  activeConversationId: string | null;
  onSelectConversation: (id: string | null) => void;
  onRefreshConversations: () => void;
  onStartCall: (callType: 'voice' | 'video', targetUserIds: string[], conversationId?: string) => void;
  typingUsers: Record<string, string[]>;
  wsSend: (type: string, payload: Record<string, unknown>) => void;
  latestMessageEvent: { type: string; payload: unknown } | null;
}

const EMOJI_SET = ['✨', '❤️', '👍', '🔥', '😂', '🙏', '👏', '🎉', '💛', '👑'];
const STICKER_SET = [
  '👑 Golden Crown',
  '✨ Astura Star',
  '🤝 Trusted Seal',
  '🔥 Pure Gold',
  '🕊️ Peace & Light',
];

export function ChatsPane({
  currentUser,
  conversations,
  activeConversationId,
  onSelectConversation,
  onRefreshConversations,
  onStartCall,
  typingUsers,
  wsSend,
  latestMessageEvent,
}: ChatsPaneProps) {
  const lang = currentUser.settings?.language || 'en';
  const [filter, setFilter] = useState<'all' | 'unread' | 'groups' | 'archived'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [msgSearch, setMsgSearch] = useState('');
  const [showMsgSearch, setShowMsgSearch] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [decryptedBodies, setDecryptedBodies] = useState<Record<string, string>>({});
  const [loadingMsgs, setLoadingMsgs] = useState(false);

  const [composerText, setComposerText] = useState('');
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);
  const [forwardingMsg, setForwardingMsg] = useState<ChatMessage | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);

  // Voice recording
  const [recording, setRecording] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // Modals
  const [showNewChat, setShowNewChat] = useState(false);
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [showInfoPanel, setShowInfoPanel] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Contacts & discovery
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [discoveredUsers, setDiscoveredUsers] = useState<PeerUser[]>([]);
  const [contacts, setContacts] = useState<PeerUser[]>([]);

  // Group creation
  const [groupName, setGroupName] = useState('');
  const [groupDesc, setGroupDesc] = useState('');
  const [groupMemberIds, setGroupMemberIds] = useState<string[]>([]);

  // Invite link acceptance
  const [inviteInput, setInviteInput] = useState('');
  const [invitePreview, setInvitePreview] = useState<{ kind: string; target: Record<string, unknown> } | null>(null);
  const [inviteError, setInviteError] = useState('');

  // Sleek floating toast popup (no window.alert)
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2400);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const autoSavedIdsRef = useRef<Set<string>>(new Set());

  const activeConv = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) || null,
    [conversations, activeConversationId]
  );

  // Filter conversations (pinned always appear first)
  const filteredConvs = useMemo(() => {
    const filtered = conversations.filter((c) => {
      if (filter === 'archived') {
        if (c.archived !== 1) return false;
      } else if (c.archived === 1) {
        return false;
      }
      if (filter === 'unread' && c.unread_count === 0) return false;
      if (filter === 'groups' && c.type !== 'group') return false;

      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        const name = (c.type === 'direct' ? c.peer?.full_name || c.peer?.username : c.title) || '';
        return name.toLowerCase().includes(q) || (c.lastMessage?.body || '').toLowerCase().includes(q);
      }
      return true;
    });
    return filtered.sort((a, b) => {
      if ((b.pinned || 0) !== (a.pinned || 0)) return (b.pinned || 0) - (a.pinned || 0);
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
    });
  }, [conversations, filter, searchTerm]);

  const handleToggleConvFlag = async (
    conv: Conversation,
    payload: { pinned?: boolean; muted?: boolean; archived?: boolean; markUnread?: boolean }
  ) => {
    await apiFetch(`/api/conversations/${conv.id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }).catch(() => {});
    if (typeof payload.pinned === 'boolean') {
      showToast(payload.pinned ? 'Conversation pinned to top.' : 'Conversation unpinned.');
    } else if (typeof payload.muted === 'boolean') {
      showToast(payload.muted ? 'Notifications muted.' : 'Notifications unmuted.');
    } else if (typeof payload.archived === 'boolean') {
      showToast(payload.archived ? 'Conversation archived.' : 'Conversation restored.');
    } else if (payload.markUnread) {
      showToast('Marked as unread.');
    }
    onRefreshConversations();
  };

  // Load messages for active conversation
  const loadMessages = async (convId: string) => {
    setLoadingMsgs(true);
    try {
      const data = await apiFetch<{ messages: ChatMessage[] }>(`/api/conversations/${convId}/messages`);
      setMessages(data.messages);
      await apiFetch(`/api/conversations/${convId}/read`, { method: 'POST' }).catch(() => {});
      onRefreshConversations();
    } catch {
      // Handled gracefully during reconnect/restart
    } finally {
      setLoadingMsgs(false);
    }
  };

  useEffect(() => {
    if (activeConversationId) {
      void loadMessages(activeConversationId);
      setSelectedIds([]);
      setReplyTo(null);
      setEditingMsg(null);
    } else {
      setMessages([]);
    }
  }, [activeConversationId]);

  // Decrypt E2EE messages if encrypted_payload present
  useEffect(() => {
    if (!activeConv || activeConv.type !== 'direct' || !activeConv.peer?.public_key_jwk) return;
    const peerKey = activeConv.peer.public_key_jwk;
    messages.forEach(async (m) => {
      if (m.encrypted_payload && !decryptedBodies[m.id]) {
        const plain = await decryptMessageText(currentUser.id, peerKey, m.encrypted_payload);
        if (plain) {
          setDecryptedBodies((prev) => ({ ...prev, [m.id]: plain }));
        }
      }
    });
  }, [messages, activeConv, currentUser.id]);

  // Real-time WebSocket message events
  useEffect(() => {
    if (!latestMessageEvent) return;
    const { type, payload } = latestMessageEvent;
    const data = payload as Record<string, unknown>;

    if (type === 'message:new') {
      const msg = payload as ChatMessage;
      if (msg.conversation_id === activeConversationId) {
        setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
        void apiFetch(`/api/conversations/${activeConversationId}/read`, { method: 'POST' }).catch(() => {});
      }
      // Auto-save incoming shared photos/videos/files locally when enabled
      const isMedia =
        msg.media_url &&
        (msg.message_type === 'image' ||
          msg.message_type === 'gif' ||
          msg.message_type === 'video' ||
          msg.message_type === 'pdf' ||
          msg.message_type === 'document');
      if (
        isMedia &&
        msg.sender_id !== currentUser.id &&
        currentUser.settings?.auto_download_media === 1 &&
        !autoSavedIdsRef.current.has(msg.id)
      ) {
        autoSavedIdsRef.current.add(msg.id);
        const fallbackName = `asturachat-${msg.message_type}-${msg.id.slice(-6)}`;
        void saveMediaToDevice(msg.media_url, msg.media_name || fallbackName, msg.media_mime, {
          silentAuto: true,
        })
          .then((outcome) => {
            if (outcome === 'downloaded') {
              showToast(`Saved ${msg.message_type} to your device.`);
            }
          })
          .catch(() => {});
      }
      onRefreshConversations();
    } else if (type === 'message:updated' && data.conversation_id === activeConversationId) {
      setMessages((prev) =>
        prev.map((m) => (m.id === data.id ? { ...m, body: String(data.body), edited_at: String(data.edited_at) } : m))
      );
    } else if (type === 'message:deleted' && data.conversation_id === activeConversationId) {
      setMessages((prev) =>
        prev.map((m) => (m.id === data.id ? { ...m, deleted_for_everyone: 1, body: 'This message was deleted', media_url: '' } : m))
      );
    } else if (type === 'message:reaction' && data.conversation_id === activeConversationId) {
      setMessages((prev) =>
        prev.map((m) => (m.id === data.id ? { ...m, reactions: data.reactions as ChatMessage['reactions'] } : m))
      );
    } else if (type === 'message:pinned' && data.conversation_id === activeConversationId) {
      setMessages((prev) => prev.map((m) => (m.id === data.id ? { ...m, pinned: Number(data.pinned) } : m)));
    } else if (type === 'message:receipt' && data.conversationId === activeConversationId) {
      setMessages((prev) => prev.map((m) => (m.sender_id === currentUser.id ? { ...m, deliveryStatus: 'read' } : m)));
    }
  }, [latestMessageEvent]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const loadContactsAndSearch = async (q = '') => {
    const [contactsRes, searchRes] = await Promise.all([
      apiFetch<{ contacts: PeerUser[] }>('/api/contacts'),
      apiFetch<{ users: PeerUser[] }>(`/api/users/search?q=${encodeURIComponent(q)}`),
    ]);
    setContacts(contactsRes.contacts);
    setDiscoveredUsers(searchRes.users);
  };

  useEffect(() => {
    if (showNewChat || showNewGroup) {
      void loadContactsAndSearch(userSearchQuery);
    }
  }, [showNewChat, showNewGroup, userSearchQuery]);

  const handleOpenDirectChat = async (peerUserId: string) => {
    const res = await apiFetch<{ conversationId: string }>('/api/conversations/direct', {
      method: 'POST',
      body: JSON.stringify({ peerUserId }),
    });
    setShowNewChat(false);
    await onRefreshConversations();
    onSelectConversation(res.conversationId);
  };

  const handleAddContact = async (peerUserId: string) => {
    await apiFetch('/api/contacts/add', {
      method: 'POST',
      body: JSON.stringify({ userId: peerUserId }),
    });
    await loadContactsAndSearch(userSearchQuery);
  };

  const handleImportDeviceContacts = async () => {
    const nav = navigator as Navigator & {
      contacts?: { select: (props: string[], opts?: { multiple: boolean }) => Promise<Array<{ name?: string[]; email?: string[] }>> };
    };
    if (nav.contacts?.select) {
      try {
        const picked = await nav.contacts.select(['name', 'email'], { multiple: true });
        for (const item of picked) {
          const email = item.email?.[0];
          if (email) {
            const res = await apiFetch<{ users: PeerUser[] }>(`/api/users/search?q=${encodeURIComponent(email)}`);
            for (const u of res.users) {
              await apiFetch('/api/contacts/add', { method: 'POST', body: JSON.stringify({ userId: u.id }) });
            }
          }
        }
        await loadContactsAndSearch(userSearchQuery);
      } catch {
        // User cancelled contact picker
      }
    } else {
      setUserSearchQuery('');
      await loadContactsAndSearch('');
    }
  };

  const handleSendMessage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!activeConv) return;

    const text = composerText.trim();
    if (!text) return;

    if (editingMsg) {
      await apiFetch(`/api/messages/${editingMsg.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ body: text }),
      });
      setEditingMsg(null);
      setComposerText('');
      return;
    }

    let encryptedPayload = '';
    let bodyToSend = text;
    if (activeConv.type === 'direct' && activeConv.peer?.public_key_jwk) {
      const cipher = await encryptMessageText(currentUser.id, activeConv.peer.public_key_jwk, text);
      if (cipher) {
        encryptedPayload = cipher;
        bodyToSend = '[Encrypted message]';
      }
    }

    const res = await apiFetch<{ message: ChatMessage }>(`/api/conversations/${activeConv.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        messageType: 'text',
        body: bodyToSend,
        encryptedPayload,
        replyToId: replyTo?.id || null,
      }),
    });

    if (encryptedPayload) {
      setDecryptedBodies((prev) => ({ ...prev, [res.message.id]: text }));
    }
    setComposerText('');
    setReplyTo(null);
    wsSend('typing:stop', { conversationId: activeConv.id });
  };

  const handleFileAttach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeConv) return;
    try {
      const uploaded = await uploadMediaFile(file, setUploadProgress);
      let messageType: ChatMessage['message_type'] = 'document';
      if (uploaded.mimeType.startsWith('image/')) messageType = uploaded.mimeType === 'image/gif' ? 'gif' : 'image';
      else if (uploaded.mimeType.startsWith('video/')) messageType = 'video';
      else if (uploaded.mimeType.startsWith('audio/')) messageType = 'voice';
      else if (uploaded.mimeType === 'application/pdf') messageType = 'pdf';

      await apiFetch(`/api/conversations/${activeConv.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          messageType,
          body: uploaded.filename,
          mediaUrl: uploaded.url,
          mediaName: uploaded.filename,
          mediaSize: uploaded.size,
          mediaMime: uploaded.mimeType,
        }),
      });
    } finally {
      setUploadProgress(null);
      e.target.value = '';
    }
  };

  const toggleVoiceRecording = async () => {
    if (!activeConv) return;
    if (recording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        const file = new File([blob], `voice-${Date.now()}.webm`, { type: 'audio/webm' });
        const uploaded = await uploadMediaFile(file);
        await apiFetch(`/api/conversations/${activeConv.id}/messages`, {
          method: 'POST',
          body: JSON.stringify({
            messageType: 'voice',
            body: 'Voice message',
            mediaUrl: uploaded.url,
            mediaName: uploaded.filename,
            mediaSize: uploaded.size,
            mediaMime: uploaded.mimeType,
          }),
        });
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      // Mic denied
    }
  };

  const handleShareLocation = () => {
    if (!activeConv || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const coords = `${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`;
      await apiFetch(`/api/conversations/${activeConv.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          messageType: 'location',
          body: `Shared location: ${coords}`,
        }),
      });
    });
  };

  const handleSendSticker = async (sticker: string) => {
    if (!activeConv) return;
    await apiFetch(`/api/conversations/${activeConv.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messageType: 'sticker', body: sticker }),
    });
    setShowEmojiPicker(false);
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiFetch<{ conversationId: string }>('/api/conversations/group', {
      method: 'POST',
      body: JSON.stringify({ name: groupName, description: groupDesc, memberIds: groupMemberIds }),
    });
    setShowNewGroup(false);
    setGroupName('');
    setGroupDesc('');
    setGroupMemberIds([]);
    await onRefreshConversations();
    onSelectConversation(res.conversationId);
  };

  const handleLookupInvite = async () => {
    setInviteError('');
    setInvitePreview(null);
    const cleaned = inviteInput.trim().split('/').pop() || inviteInput.trim();
    if (!cleaned) return;
    try {
      const res = await apiFetch<{ kind: string; target: Record<string, unknown> }>(`/api/invites/${encodeURIComponent(cleaned)}`);
      setInvitePreview(res);
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : 'Invalid invite code.');
    }
  };

  const handleAcceptInvite = async () => {
    const cleaned = inviteInput.trim().split('/').pop() || inviteInput.trim();
    const res = await apiFetch<{ kind: string; conversationId?: string }>(`/api/invites/${encodeURIComponent(cleaned)}/accept`, {
      method: 'POST',
    });
    setShowInviteModal(false);
    setInviteInput('');
    setInvitePreview(null);
    showToast('Invite accepted.');
    await onRefreshConversations();
    if (res.conversationId) onSelectConversation(res.conversationId);
  };

  const convTitle = (c: Conversation) =>
    c.type === 'direct' ? c.peer?.full_name || c.peer?.username || 'Direct Chat' : c.title;

  const convAvatar = (c: Conversation) => (c.type === 'direct' ? c.peer?.avatar_url : c.avatar_url);

  const visibleMessages = useMemo(() => {
    if (!msgSearch.trim()) return messages;
    const q = msgSearch.toLowerCase();
    return messages.filter((m) => (decryptedBodies[m.id] || m.body).toLowerCase().includes(q));
  }, [messages, msgSearch, decryptedBodies]);

  const pinnedMessages = useMemo(() => messages.filter((m) => m.pinned === 1), [messages]);

  const wallpaperStyle = useMemo(
    () => resolveWallpaperStyle(currentUser.settings?.chat_wallpaper),
    [currentUser.settings?.chat_wallpaper]
  );

  return (
    <div className="flex-1 flex min-h-0 h-full overflow-hidden">
      {/* Left Conversation List */}
      <aside
        className={`${
          activeConversationId ? 'hidden md:flex' : 'flex'
        } w-full md:w-88 lg:w-96 flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-surface)] shrink-0`}
      >
        <div className="p-4 border-b border-[var(--border-hairline)] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-2xl font-bold">{t(lang, 'chats')}</h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowNewGroup(true)}
                className="liquid-btn-glass w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer"
                title="New Group"
              >
                <Users className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setShowNewChat(true)}
                className="liquid-btn-gold w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer"
                title={t(lang, 'newChat')}
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-[var(--text-secondary)] absolute left-3 top-3" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={t(lang, 'search')}
              className="w-full h-10 pl-9 pr-3 rounded-xl bg-[var(--bg-canvas)]/75 border border-[var(--border-hairline)] focus:border-[var(--gold-primary)] outline-none text-sm"
            />
          </div>

          <div className="flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-canvas)]/75 border border-[var(--border-hairline)]">
            {(['all', 'unread', 'groups', 'archived'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`flex-1 py-1.5 text-xs font-semibold rounded-lg capitalize transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                  filter === tab
                    ? 'liquid-btn-gold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-hairline)]">
          {filteredConvs.length === 0 ? (
            <div className="p-8 text-center space-y-3">
              <p className="text-sm text-[var(--text-secondary)]">No conversations yet.</p>
              <button
                type="button"
                onClick={() => setShowNewChat(true)}
                className="liquid-btn-gold px-5 h-10 rounded-xl text-xs font-bold cursor-pointer"
              >
                Start Your First Chat
              </button>
            </div>
          ) : (
            filteredConvs.map((conv) => {
              const isSelected = conv.id === activeConversationId;
              const isTyping = (typingUsers[conv.id] || []).length > 0;
              const isPinned = conv.pinned === 1;
              const isMuted = conv.muted === 1;
              const isArchived = conv.archived === 1;
              return (
                <div
                  key={conv.id}
                  onClick={() => onSelectConversation(conv.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectConversation(conv.id);
                    }
                  }}
                  className={`group w-full p-3.5 flex items-center gap-3 text-left transition-all cursor-pointer border-l-2 ${
                    isSelected
                      ? 'bg-[var(--bg-hover)] border-l-[var(--gold-neon)]'
                      : isPinned
                      ? 'bg-[var(--gold-primary)]/6 hover:bg-[var(--bg-elevated)] border-l-[var(--gold-primary)]/70'
                      : 'hover:bg-[var(--bg-elevated)] border-l-transparent'
                  }`}
                >
                  <Avatar
                    src={convAvatar(conv)}
                    name={convTitle(conv)}
                    size={46}
                    online={Boolean(conv.type === 'direct' && conv.peer?.online)}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-semibold text-sm truncate">{convTitle(conv)}</span>
                        {isPinned && <Pin className="w-3 h-3 text-[var(--gold-champagne)] shrink-0 rotate-45" aria-label="Pinned chat" />}
                        {isMuted && <BellOff className="w-3 h-3 text-[var(--text-secondary)] shrink-0" aria-label="Muted chat" />}
                      </div>
                      {conv.lastMessage && (
                        <span className="text-[11px] font-mono-tabular text-[var(--text-secondary)] shrink-0">
                          {new Date(conv.lastMessage.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1">
                      <span className="text-xs text-[var(--text-secondary)] truncate">
                        {isTyping
                          ? 'Typing...'
                          : conv.lastMessage
                          ? conv.lastMessage.body
                          : 'Tap to start messaging'}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <div
                          className="hidden group-hover:flex items-center gap-0.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => handleToggleConvFlag(conv, { pinned: !isPinned })}
                            className={`p-1 rounded-md hover:bg-[var(--bg-canvas)] cursor-pointer ${
                              isPinned ? 'text-[var(--gold-champagne)]' : 'text-[var(--text-secondary)] hover:text-[var(--gold-champagne)]'
                            }`}
                            title={isPinned ? 'Unpin chat' : 'Pin chat'}
                          >
                            <Pin className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleConvFlag(conv, { muted: !isMuted })}
                            className="p-1 rounded-md text-[var(--text-secondary)] hover:text-[var(--gold-champagne)] hover:bg-[var(--bg-canvas)] cursor-pointer"
                            title={isMuted ? 'Unmute chat' : 'Mute chat'}
                          >
                            <BellOff className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleConvFlag(conv, { archived: !isArchived })}
                            className="p-1 rounded-md text-[var(--text-secondary)] hover:text-[var(--gold-champagne)] hover:bg-[var(--bg-canvas)] cursor-pointer"
                            title={isArchived ? 'Unarchive chat' : 'Archive chat'}
                          >
                            <Archive className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        {conv.unread_count > 0 && (
                          <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-gradient-to-br from-[#FFE388] to-[#D6AF45] text-[#080808] font-mono-tabular text-[10px] font-bold flex items-center justify-center shrink-0">
                            {conv.unread_count}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Active Thread */}
      <section className={`${activeConversationId ? 'flex' : 'hidden md:flex'} flex-1 flex-col min-w-0 bg-[var(--bg-canvas)] relative`}>
        {!activeConv ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <div className="max-w-md space-y-5 glass-surface rounded-3xl p-8 border border-[var(--gold-primary)]/22 gold-border-glow">
              <h3 className="font-display text-3xl font-bold gold-text-gradient">AsturaChat Messaging</h3>
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                Select a conversation or start a new encrypted chat, pinned thread, group conversation, or HD voice &amp; video call.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setShowNewChat(true)}
                  className="liquid-btn-gold px-6 h-11 rounded-xl text-sm font-bold cursor-pointer"
                >
                  New Conversation
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewGroup(true)}
                  className="liquid-btn-glass px-5 h-11 rounded-xl text-sm font-semibold cursor-pointer inline-flex items-center gap-2"
                >
                  <Users className="w-4 h-4" />
                  <span>New Group</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Thread Header */}
            <header className="min-h-[4rem] pt-safe px-4 border-b border-[var(--gold-primary)]/20 bg-[var(--bg-surface)] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => onSelectConversation(null)}
                  className="md:hidden w-9 h-9 rounded-lg border border-[var(--border-hairline)] flex items-center justify-center"
                >
                  <X className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowInfoPanel(!showInfoPanel)}
                  className="flex items-center gap-3 min-w-0 text-left cursor-pointer"
                >
                  <Avatar
                    src={convAvatar(activeConv)}
                    name={convTitle(activeConv)}
                    size={40}
                    online={Boolean(activeConv.type === 'direct' && activeConv.peer?.online)}
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <h3 className="font-semibold text-sm truncate">{convTitle(activeConv)}</h3>
                      {activeConv.type === 'direct' && activeConv.peer?.public_key_jwk && (
                        <Lock className="w-3.5 h-3.5 text-[var(--gold-champagne)] shrink-0" aria-label="End-to-end encrypted" />
                      )}
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] truncate">
                      {(typingUsers[activeConv.id] || []).length > 0
                        ? 'Typing...'
                        : activeConv.type === 'direct'
                        ? activeConv.peer?.online
                          ? 'Online'
                          : activeConv.peer?.last_seen
                          ? `Last seen ${new Date(activeConv.peer.last_seen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                          : 'Verified account'
                        : `${activeConv.members.length} members`}
                    </p>
                  </div>
                </button>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {selectedIds.length > 0 ? (
                  <button
                    type="button"
                    onClick={async () => {
                      for (const id of selectedIds) {
                        await apiFetch(`/api/messages/${id}?scope=me`, { method: 'DELETE' });
                      }
                      setSelectedIds([]);
                      void loadMessages(activeConv.id);
                    }}
                    className="px-3 h-9 rounded-lg bg-red-900/70 text-red-100 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete ({selectedIds.length})</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => handleToggleConvFlag(activeConv, { pinned: activeConv.pinned !== 1 })}
                      className={`w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer transition-colors ${
                        activeConv.pinned === 1
                          ? 'bg-[var(--gold-primary)]/20 text-[var(--gold-champagne)] border border-[var(--gold-primary)]/45'
                          : 'hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--gold-champagne)]'
                      }`}
                      title={activeConv.pinned === 1 ? 'Unpin conversation' : 'Pin conversation'}
                    >
                      <Pin className={`w-4 h-4 ${activeConv.pinned === 1 ? 'rotate-45' : ''}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onStartCall(
                          'voice',
                          activeConv.members.filter((m) => m.id !== currentUser.id).map((m) => m.id),
                          activeConv.id
                        )
                      }
                      className="w-9 h-9 rounded-xl hover:bg-[var(--bg-elevated)] flex items-center justify-center text-[var(--gold-champagne)] cursor-pointer"
                      title={t(lang, 'voiceCall')}
                    >
                      <Phone className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onStartCall(
                          'video',
                          activeConv.members.filter((m) => m.id !== currentUser.id).map((m) => m.id),
                          activeConv.id
                        )
                      }
                      className="w-9 h-9 rounded-xl hover:bg-[var(--bg-elevated)] flex items-center justify-center text-[var(--gold-champagne)] cursor-pointer"
                      title={t(lang, 'videoCall')}
                    >
                      <Video className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowMsgSearch(!showMsgSearch)}
                      className="w-9 h-9 rounded-xl hover:bg-[var(--bg-elevated)] flex items-center justify-center cursor-pointer"
                      title="Search messages"
                    >
                      <Search className="w-4 h-4" />
                    </button>
                  </>
                )}
              </div>
            </header>

            {showMsgSearch && (
              <div className="px-4 py-2 bg-[var(--bg-surface)] border-b border-[var(--border-hairline)] flex items-center gap-2">
                <Search className="w-4 h-4 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  value={msgSearch}
                  onChange={(e) => setMsgSearch(e.target.value)}
                  placeholder="Search inside this conversation..."
                  className="flex-1 bg-transparent outline-none text-sm"
                />
                <button type="button" onClick={() => { setMsgSearch(''); setShowMsgSearch(false); }}>
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {pinnedMessages.length > 0 && (
              <div className="px-4 py-2 bg-[var(--bg-elevated)] border-b border-[var(--border-hairline)] flex items-center gap-2 text-xs">
                <Pin className="w-3.5 h-3.5 text-[var(--gold-champagne)] shrink-0" />
                <span className="truncate text-[var(--text-secondary)]">
                  Pinned: {decryptedBodies[pinnedMessages[0].id] || pinnedMessages[0].body}
                </span>
              </div>
            )}

            {/* Message Feed */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3 relative" style={wallpaperStyle}>
              {loadingMsgs && messages.length === 0 ? (
                <p className="text-center text-xs text-[var(--text-secondary)] py-8">Loading messages...</p>
              ) : visibleMessages.length === 0 ? (
                <div className="text-center py-12 text-xs text-[var(--text-secondary)]">
                  Messages in this 1-on-1 chat are secured with Web Crypto ECDH + AES-GCM encryption when both peers have active keys.
                </div>
              ) : (
                visibleMessages.map((msg) => {
                  const mine = msg.sender_id === currentUser.id;
                  const displayBody = decryptedBodies[msg.id] || msg.body;
                  const isSelected = selectedIds.includes(msg.id);

                  return (
                    <div
                      key={msg.id}
                      onClick={() => {
                        if (selectedIds.length > 0) {
                          setSelectedIds((prev) =>
                            prev.includes(msg.id) ? prev.filter((x) => x !== msg.id) : [...prev, msg.id]
                          );
                        }
                      }}
                      className={`group flex flex-col ${mine ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`max-w-[82%] sm:max-w-[68%] rounded-2xl px-4 py-2.5 border transition-colors ${
                          isSelected
                            ? 'ring-2 ring-[var(--gold-champagne)]'
                            : mine
                            ? 'bg-[#221C10] border-[#D6AF45]/45 text-[#F8F3E4]'
                            : 'bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--text-primary)]'
                        }`}
                      >
                        {activeConv.type !== 'direct' && !mine && (
                          <p className="text-[11px] font-semibold text-[var(--gold-champagne)] mb-1">{msg.sender_name}</p>
                        )}

                        {msg.replyTo && (
                          <div className="mb-2 px-2.5 py-1.5 rounded-lg bg-black/25 border border-[var(--border-hairline)] text-xs">
                            <p className="font-semibold text-[var(--gold-champagne)]">{msg.replyTo.sender_name}</p>
                            <p className="truncate opacity-80">{msg.replyTo.body}</p>
                          </div>
                        )}

                        {msg.message_type === 'image' || msg.message_type === 'gif' ? (
                          <div className="relative mb-1.5 group/media">
                            <img
                              src={msg.media_url}
                              alt={msg.media_name || 'Shared image'}
                              referrerPolicy="no-referrer"
                              className="rounded-xl max-h-72 object-cover"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                void saveMediaToDevice(
                                  msg.media_url,
                                  msg.media_name || `asturachat-photo-${msg.id.slice(-6)}.jpg`,
                                  msg.media_mime,
                                  { preferShareSheet: true }
                                )
                                  .then((res) => {
                                    showToast(
                                      res === 'shared'
                                        ? 'Ready to save to gallery.'
                                        : res === 'downloaded'
                                        ? 'Photo saved to device.'
                                        : 'Photo cached offline.'
                                    );
                                  })
                                  .catch(() => showToast('Could not save photo.'));
                              }}
                              className="absolute bottom-2 right-2 h-8 px-2.5 rounded-full bg-black/70 hover:bg-black/90 text-[#F8D66B] border border-[#D6AF45]/50 text-[11px] font-semibold inline-flex items-center gap-1 backdrop-blur-sm cursor-pointer"
                              title="Save to Gallery"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Save</span>
                            </button>
                          </div>
                        ) : msg.message_type === 'video' ? (
                          <div className="space-y-1.5 mb-1.5">
                            <video src={msg.media_url} controls playsInline className="rounded-xl max-h-72 w-full bg-black" />
                            <button
                              type="button"
                              onClick={() => {
                                void saveMediaToDevice(
                                  msg.media_url,
                                  msg.media_name || `asturachat-video-${msg.id.slice(-6)}.mp4`,
                                  msg.media_mime,
                                  { preferShareSheet: true }
                                )
                                  .then((res) => {
                                    showToast(
                                      res === 'shared'
                                        ? 'Ready to save to gallery.'
                                        : res === 'downloaded'
                                        ? 'Video saved to device.'
                                        : 'Video cached offline.'
                                    );
                                  })
                                  .catch(() => showToast('Could not save video.'));
                              }}
                              className="h-7 px-2.5 rounded-full bg-black/60 hover:bg-black/85 text-[#F8D66B] border border-[#D6AF45]/45 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                              title="Save video to Gallery"
                            >
                              <Download className="w-3 h-3" />
                              <span>Save to Gallery</span>
                            </button>
                          </div>
                        ) : msg.message_type === 'voice' ? (
                          <audio src={msg.media_url} controls className="max-w-full my-1" />
                        ) : msg.message_type === 'pdf' || msg.message_type === 'document' ? (
                          <div className="flex items-center gap-2 p-2.5 rounded-xl bg-black/25 border border-[var(--border-hairline)] hover:border-[var(--gold-primary)] mb-1">
                            <a
                              href={msg.media_url}
                              target="_blank"
                              rel="noreferrer"
                              className="flex items-center gap-2.5 min-w-0 flex-1"
                            >
                              <FileText className="w-5 h-5 text-[var(--gold-champagne)] shrink-0" />
                              <div className="min-w-0">
                                <p className="text-xs font-medium truncate">{msg.media_name || displayBody}</p>
                                <p className="text-[11px] text-[var(--text-secondary)] font-mono-tabular">
                                  {Math.max(1, Math.round(msg.media_size / 1024))} KB
                                </p>
                              </div>
                            </a>
                            <button
                              type="button"
                              onClick={() => {
                                void saveMediaToDevice(msg.media_url, msg.media_name || 'document', msg.media_mime)
                                  .then(() => showToast('File saved to device.'))
                                  .catch(() => showToast('Could not save file.'));
                              }}
                              className="w-8 h-8 rounded-lg hover:bg-[var(--bg-elevated)] text-[var(--gold-champagne)] flex items-center justify-center shrink-0 cursor-pointer"
                              title="Save file"
                            >
                              <Download className="w-4 h-4" />
                            </button>
                          </div>
                        ) : msg.message_type === 'location' ? (
                          <div className="flex items-center gap-2 text-xs text-[var(--gold-champagne)]">
                            <MapPin className="w-4 h-4 shrink-0" />
                            <span>{displayBody}</span>
                          </div>
                        ) : (
                          <p className="text-sm whitespace-pre-wrap break-words leading-relaxed">{displayBody}</p>
                        )}

                        <div className="mt-1 flex items-center justify-end gap-2 text-[11px] text-[var(--text-secondary)] font-mono-tabular">
                          {msg.starred && <Star className="w-3 h-3 text-[var(--gold-champagne)] fill-current" />}
                          {msg.pinned === 1 && <Pin className="w-3 h-3 text-[var(--gold-champagne)]" />}
                          {msg.edited_at && <span>edited</span>}
                          <span>{new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                          {mine && (
                            msg.deliveryStatus === 'read' ? (
                              <CheckCheck className="w-3.5 h-3.5 text-[var(--gold-champagne)]" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )
                          )}
                        </div>
                      </div>

                      {/* Reactions row */}
                      {msg.reactions.length > 0 && (
                        <div className="flex items-center gap-1 mt-1 px-1 text-xs">
                          {Array.from(new Set(msg.reactions.map((r) => r.emoji))).map((emoji) => (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => apiFetch(`/api/messages/${msg.id}/react`, { method: 'POST', body: JSON.stringify({ emoji }) })}
                              className="px-1.5 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs"
                            >
                              {emoji} {msg.reactions.filter((r) => r.emoji === emoji).length}
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Hover Quick Actions */}
                      {msg.deleted_for_everyone === 0 && (
                        <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-1 mt-1">
                          {['❤️', '👍', '😂'].map((em) => (
                            <button
                              key={em}
                              type="button"
                              onClick={() => apiFetch(`/api/messages/${msg.id}/react`, { method: 'POST', body: JSON.stringify({ emoji: em }) })}
                              className="px-1.5 py-0.5 text-xs rounded hover:bg-[var(--bg-elevated)] cursor-pointer"
                            >
                              {em}
                            </button>
                          ))}
                          <button type="button" onClick={() => setReplyTo(msg)} className="p-1 text-[var(--text-secondary)] hover:text-[var(--gold-champagne)]" title="Reply">
                            <Reply className="w-3.5 h-3.5" />
                          </button>
                          <button type="button" onClick={() => setForwardingMsg(msg)} className="p-1 text-[var(--text-secondary)] hover:text-[var(--gold-champagne)]" title="Forward">
                            <Forward className="w-3.5 h-3.5" />
                          </button>
                          <button type="button" onClick={() => navigator.clipboard.writeText(displayBody)} className="p-1 text-[var(--text-secondary)] hover:text-[var(--gold-champagne)]" title="Copy">
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await apiFetch(`/api/messages/${msg.id}/star`, { method: 'POST' });
                              void loadMessages(activeConv.id);
                            }}
                            className="p-1 text-[var(--text-secondary)] hover:text-[var(--gold-champagne)]"
                            title="Star"
                          >
                            <Star className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => apiFetch(`/api/messages/${msg.id}/pin`, { method: 'POST' })}
                            className="p-1 text-[var(--text-secondary)] hover:text-[var(--gold-champagne)]"
                            title="Pin"
                          >
                            <Pin className="w-3.5 h-3.5" />
                          </button>
                          {mine && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMsg(msg);
                                setComposerText(displayBody);
                              }}
                              className="p-1 text-[var(--text-secondary)] hover:text-[var(--gold-champagne)]"
                              title="Edit"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={async () => {
                              await apiFetch(`/api/messages/${msg.id}?scope=${mine ? 'everyone' : 'me'}`, { method: 'DELETE' });
                              void loadMessages(activeConv.id);
                            }}
                            className="p-1 text-[var(--text-secondary)] hover:text-red-400"
                            title={mine ? 'Delete for everyone' : 'Delete for me'}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedIds((prev) => [...prev, msg.id])}
                            className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--gold-champagne)] px-1"
                          >
                            Select
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Reply / Edit Banner */}
            {(replyTo || editingMsg || uploadProgress !== null) && (
              <div className="px-4 py-2 bg-[var(--bg-surface)] border-t border-[var(--border-hairline)] flex items-center justify-between text-xs">
                <span className="truncate text-[var(--gold-champagne)]">
                  {uploadProgress !== null
                    ? `Uploading attachment (${uploadProgress}%)...`
                    : editingMsg
                    ? `Editing message: ${editingMsg.body}`
                    : `Replying to ${replyTo?.sender_name}: ${replyTo?.body}`}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setReplyTo(null);
                    setEditingMsg(null);
                  }}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Emoji & Sticker Drawer */}
            {showEmojiPicker && (
              <div className="px-4 py-3 bg-[var(--bg-surface)] border-t border-[var(--border-hairline)] space-y-2">
                <div className="flex flex-wrap gap-2">
                  {EMOJI_SET.map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => setComposerText((prev) => prev + em)}
                      className="text-xl hover:scale-110 transition-transform cursor-pointer"
                    >
                      {em}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  {STICKER_SET.map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => handleSendSticker(st)}
                      className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-xs hover:border-[var(--gold-primary)] cursor-pointer"
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Composer */}
            <form onSubmit={handleSendMessage} className="p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] bg-[var(--bg-surface)] border-t border-[var(--gold-primary)]/18 flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                className="w-10 h-10 rounded-xl hover:bg-[var(--bg-elevated)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--gold-champagne)] cursor-pointer"
                title="Emojis & Stickers"
              >
                <Smile className="w-5 h-5" />
              </button>

              <label className="w-10 h-10 rounded-xl hover:bg-[var(--bg-elevated)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--gold-champagne)] cursor-pointer" title="Attach Photo, Video, PDF, or Document">
                <Paperclip className="w-5 h-5" />
                <input type="file" onChange={handleFileAttach} className="hidden" />
              </label>

              <button
                type="button"
                onClick={handleShareLocation}
                className="hidden sm:flex w-10 h-10 rounded-xl hover:bg-[var(--bg-elevated)] items-center justify-center text-[var(--text-secondary)] hover:text-[var(--gold-champagne)] cursor-pointer"
                title="Share Location"
              >
                <MapPin className="w-5 h-5" />
              </button>

              <input
                type="text"
                value={composerText}
                onChange={(e) => {
                  setComposerText(e.target.value);
                  wsSend(e.target.value ? 'typing:start' : 'typing:stop', { conversationId: activeConv.id });
                }}
                placeholder={t(lang, 'typeMessage')}
                className="flex-1 h-11 px-4 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus:border-[var(--gold-primary)] outline-none text-sm"
              />

              <button
                type="button"
                onClick={toggleVoiceRecording}
                className={`w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer ${
                  recording ? 'bg-red-600 text-white' : 'hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--gold-champagne)]'
                }`}
                title={recording ? 'Stop Recording' : 'Record Voice Message'}
              >
                {recording ? <Square className="w-4 h-4" /> : <Mic className="w-5 h-5" />}
              </button>

              <button
                type="submit"
                className="liquid-btn-gold h-11 px-4 rounded-xl font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Send className="w-4 h-4" />
                <span className="hidden sm:inline">{t(lang, 'send')}</span>
              </button>
            </form>
          </>
        )}
      </section>

      {/* Conversation Details Drawer */}
      {showInfoPanel && activeConv && (
        <aside className="w-80 border-l border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 overflow-y-auto space-y-5 shrink-0">
          <div className="flex items-center justify-between">
            <h4 className="font-display text-xl font-bold">Conversation Info</h4>
            <button type="button" onClick={() => setShowInfoPanel(false)}>
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-col items-center text-center gap-2">
            <Avatar src={convAvatar(activeConv)} name={convTitle(activeConv)} size={72} />
            <p className="font-semibold">{convTitle(activeConv)}</p>
            <p className="text-xs text-[var(--text-secondary)]">
              {activeConv.type === 'direct' ? activeConv.peer?.bio : activeConv.description || 'Group chat'}
            </p>
          </div>

          {activeConv.invite_code && (
            <div className="p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-2">
              <p className="text-xs text-[var(--text-secondary)]">Group Invite Link</p>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-tabular text-xs text-[var(--gold-champagne)] truncate">GRP-••••••</span>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(`${window.location.origin}/?invite=${activeConv.invite_code}`).catch(() => {});
                    showToast('Group invite link copied.');
                  }}
                  className="text-xs font-semibold text-[var(--gold-champagne)] hover:underline shrink-0 cursor-pointer"
                >
                  Copy Link
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <button
              type="button"
              onClick={() => handleToggleConvFlag(activeConv, { pinned: activeConv.pinned !== 1 })}
              className="w-full p-2.5 rounded-xl glass-card text-xs font-medium flex items-center gap-2.5 cursor-pointer"
            >
              <Pin className={`w-4 h-4 text-[var(--gold-champagne)] ${activeConv.pinned === 1 ? 'rotate-45' : ''}`} />
              <span>{activeConv.pinned === 1 ? 'Unpin Conversation' : 'Pin Conversation to Top'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                void handleToggleConvFlag(activeConv, { markUnread: true });
                setShowInfoPanel(false);
                onSelectConversation(null);
              }}
              className="w-full p-2.5 rounded-xl glass-card text-xs font-medium flex items-center gap-2.5 cursor-pointer"
            >
              <Star className="w-4 h-4 text-[var(--gold-champagne)]" />
              <span>Mark as Unread</span>
            </button>

            <button
              type="button"
              onClick={() => handleToggleConvFlag(activeConv, { muted: activeConv.muted !== 1 })}
              className="w-full p-2.5 rounded-xl glass-card text-xs font-medium flex items-center gap-2.5 cursor-pointer"
            >
              <BellOff className="w-4 h-4 text-[var(--gold-champagne)]" />
              <span>{activeConv.muted === 1 ? 'Unmute Notifications' : 'Mute Notifications'}</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                await apiFetch(`/api/conversations/${activeConv.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ archived: activeConv.archived !== 1 }),
                });
                onRefreshConversations();
              }}
              className="w-full p-2.5 rounded-xl bg-[var(--bg-elevated)] text-xs font-medium flex items-center gap-2.5 cursor-pointer"
            >
              <Archive className="w-4 h-4 text-[var(--gold-champagne)]" />
              <span>{activeConv.archived === 1 ? 'Unarchive Chat' : 'Archive Chat'}</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                await apiFetch(`/api/conversations/${activeConv.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ disappearingSeconds: activeConv.disappearing_seconds > 0 ? 0 : 86400 }),
                });
                onRefreshConversations();
              }}
              className="w-full p-2.5 rounded-xl bg-[var(--bg-elevated)] text-xs font-medium flex items-center gap-2.5 cursor-pointer"
            >
              <Lock className="w-4 h-4 text-[var(--gold-champagne)]" />
              <span>Disappearing Messages: {activeConv.disappearing_seconds > 0 ? '24 Hours' : 'Off'}</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                await apiFetch(`/api/conversations/${activeConv.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ clearChat: true }),
                });
                void loadMessages(activeConv.id);
                showToast('Chat history cleared.');
              }}
              className="w-full p-2.5 rounded-xl btn-danger-soft text-xs font-medium flex items-center gap-2.5 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              <span>Clear Chat History</span>
            </button>

            {activeConv.type === 'direct' && activeConv.peer && (
              <>
                <button
                  type="button"
                  onClick={async () => {
                    await apiFetch(`/api/users/${activeConv.peer!.id}/block`, { method: 'POST' });
                    showToast(`${activeConv.peer!.full_name} blocked.`);
                    onSelectConversation(null);
                    onRefreshConversations();
                  }}
                  className="w-full p-2.5 rounded-xl btn-danger-soft text-xs font-medium flex items-center gap-2.5 cursor-pointer"
                >
                  <ShieldAlert className="w-4 h-4" />
                  <span>Block {activeConv.peer.full_name}</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await apiFetch(`/api/users/${activeConv.peer!.id}/report`, {
                      method: 'POST',
                      body: JSON.stringify({ reason: 'Inappropriate behavior', details: 'Reported from chat drawer' }),
                    });
                    setShowInfoPanel(false);
                    showToast('Report submitted.');
                  }}
                  className="w-full p-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-xs font-medium flex items-center gap-2.5 cursor-pointer"
                  style={{ color: 'var(--text-warning)' }}
                >
                  <ShieldAlert className="w-4 h-4" />
                  <span>Report User</span>
                </button>
              </>
            )}
          </div>

          {activeConv.type !== 'direct' && (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-[var(--text-secondary)]">Members ({activeConv.members.length})</p>
              {activeConv.members.map((m) => (
                <div key={m.id} className="flex items-center justify-between text-xs py-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <Avatar src={m.avatar_url} name={m.full_name} size={28} />
                    <span className="truncate">{m.full_name}</span>
                  </div>
                  <span className="text-[var(--gold-champagne)]">{m.role}</span>
                </div>
              ))}
            </div>
          )}
        </aside>
      )}

      {/* New Chat & Contacts Modal */}
      {showNewChat && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-2xl font-bold">Contacts & Directory</h3>
              <button type="button" onClick={() => setShowNewChat(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={userSearchQuery}
                onChange={(e) => setUserSearchQuery(e.target.value)}
                placeholder="Find AsturaChat users by name, @username, or email"
                className="flex-1 h-10 px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm outline-none"
              />
              <button
                type="button"
                onClick={handleImportDeviceContacts}
                className="h-10 px-3 rounded-xl border border-[var(--gold-primary)]/60 text-xs font-semibold text-[var(--gold-champagne)] whitespace-nowrap shrink-0 cursor-pointer"
              >
                Import Contacts
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-hairline)]">
              {discoveredUsers.length === 0 ? (
                <p className="py-8 text-center text-sm text-[var(--text-secondary)]">
                  No other verified users match that search yet. Share your invite link so friends can join.
                </p>
              ) : (
                discoveredUsers.map((u) => {
                  const isContact = contacts.some((c) => c.id === u.id);
                  return (
                    <div key={u.id} className="py-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar src={u.avatar_url} name={u.full_name} size={40} online={u.online} />
                        <div className="min-w-0">
                          <p className="text-sm font-semibold truncate">{u.full_name}</p>
                          <p className="text-xs text-[var(--text-secondary)] truncate">@{u.username}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {!isContact && (
                          <button
                            type="button"
                            onClick={() => handleAddContact(u.id)}
                            className="p-2 rounded-lg border border-[var(--border-hairline)] hover:border-[var(--gold-primary)] cursor-pointer"
                            title="Add Contact"
                          >
                            <UserPlus className="w-4 h-4 text-[var(--gold-champagne)]" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleOpenDirectChat(u.id)}
                          className="px-3.5 py-1.5 rounded-lg bg-[var(--gold-primary)] text-[#080808] text-xs font-bold cursor-pointer"
                        >
                          Message
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="pt-3 border-t border-[var(--border-hairline)] flex items-center justify-between gap-2 text-xs">
              <span className="text-[var(--text-secondary)]">Have a private invite code?</span>
              <button
                type="button"
                onClick={() => {
                  setShowNewChat(false);
                  setShowInviteModal(true);
                }}
                className="font-semibold text-[var(--gold-champagne)] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>Join with invite</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* New Group Modal */}
      {showNewGroup && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateGroup}
            className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-2xl font-bold">Create Group Chat</h3>
              <button type="button" onClick={() => setShowNewGroup(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <input
              type="text"
              required
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="Group name"
              className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm outline-none"
            />
            <input
              type="text"
              value={groupDesc}
              onChange={(e) => setGroupDesc(e.target.value)}
              placeholder="Description (optional)"
              className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm outline-none"
            />
            <div className="max-h-48 overflow-y-auto space-y-1.5">
              <p className="text-xs text-[var(--text-secondary)]">Select Members</p>
              {discoveredUsers.map((u) => {
                const checked = groupMemberIds.includes(u.id);
                return (
                  <label key={u.id} className="flex items-center gap-2.5 p-2 rounded-lg hover:bg-[var(--bg-elevated)] cursor-pointer text-sm">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setGroupMemberIds((prev) => (checked ? prev.filter((x) => x !== u.id) : [...prev, u.id]))
                      }
                    />
                    <span>{u.full_name} (@{u.username})</span>
                  </label>
                );
              })}
            </div>
            <button
              type="submit"
              className="w-full h-11 rounded-xl bg-gradient-to-r from-[#D6AF45] to-[#F5CF65] text-[#080808] font-bold text-sm cursor-pointer"
            >
              Create Group
            </button>
          </form>
        </div>
      )}

      {/* Join by Private Invite Modal (personal invite link stays private in Settings) */}
      {showInviteModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-2xl font-bold">Join with Invite</h3>
              <button type="button" onClick={() => setShowInviteModal(false)} className="cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2.5">
              <label className="block text-xs font-medium text-[var(--text-secondary)]">
                Paste a friend, group, or community invite link or code
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={inviteInput}
                  onChange={(e) => setInviteInput(e.target.value)}
                  placeholder="Paste invite link or AST-XXXX code"
                  className="flex-1 h-10 px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm outline-none"
                />
                <button
                  type="button"
                  onClick={handleLookupInvite}
                  className="liquid-btn-glass px-4 h-10 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  Check
                </button>
              </div>
              {inviteError && <p className="text-xs p-2.5 rounded-xl alert-error">{inviteError}</p>}
              {invitePreview && (
                <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--gold-primary)]/40 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs text-[var(--gold-champagne)] capitalize">{invitePreview.kind} Invite</p>
                    <p className="text-sm font-semibold truncate">
                      {String(invitePreview.target.full_name || invitePreview.target.name || '')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleAcceptInvite}
                    className="liquid-btn-gold px-4 py-2 rounded-lg text-xs font-bold cursor-pointer shrink-0"
                  >
                    Accept & Join
                  </button>
                </div>
              )}
            </div>

            <p className="text-[11px] text-[var(--text-secondary)]">
              Your personal invite link is kept private and can be viewed, copied, or rotated anytime in Settings.
            </p>
          </div>
        </div>
      )}

      {/* Forward Message Modal */}
      {forwardingMsg && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="font-display text-xl font-bold">Forward Message</h4>
              <button type="button" onClick={() => setForwardingMsg(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-64 overflow-y-auto divide-y divide-[var(--border-hairline)]">
              {conversations.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={async () => {
                    await apiFetch(`/api/conversations/${c.id}/messages`, {
                      method: 'POST',
                      body: JSON.stringify({
                        messageType: forwardingMsg.message_type,
                        body: decryptedBodies[forwardingMsg.id] || forwardingMsg.body,
                        mediaUrl: forwardingMsg.media_url,
                        mediaName: forwardingMsg.media_name,
                        forwardedFromId: forwardingMsg.id,
                      }),
                    });
                    setForwardingMsg(null);
                  }}
                  className="w-full py-2.5 text-left text-sm hover:text-[var(--gold-champagne)] cursor-pointer"
                >
                  {convTitle(c)}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {/* Floating Toast Notification */}
      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-[60] toast-glass px-4 py-2.5 rounded-2xl text-xs font-semibold flex items-center gap-2 pointer-events-none"
        >
          <Check className="w-3.5 h-3.5 text-[var(--gold-champagne)] shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}
    </div>
  );
}
