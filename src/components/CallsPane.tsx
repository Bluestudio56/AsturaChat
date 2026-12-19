import React, { useEffect, useState } from 'react';
import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Plus, Users, Video, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { Avatar } from './AsturaLogo.tsx';
import type { CallRecord, PeerUser, UserProfile } from '../types.ts';

interface CallsPaneProps {
  currentUser: UserProfile;
  onStartCall: (callType: 'voice' | 'video', targetUserIds: string[]) => void;
}

export function CallsPane({ currentUser, onStartCall }: CallsPaneProps) {
  const [calls, setCalls] = useState<CallRecord[]>([]);
  const [agoraConfigured, setAgoraConfigured] = useState(false);
  const [loading, setLoading] = useState(true);

  const [showNewCall, setShowNewCall] = useState(false);
  const [users, setUsers] = useState<PeerUser[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const loadCalls = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ calls: CallRecord[]; agoraConfigured: boolean }>('/api/calls');
      setCalls(res.calls);
      setAgoraConfigured(res.agoraConfigured);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCalls();
  }, []);

  const openCallLauncher = async () => {
    setShowNewCall(true);
    const res = await apiFetch<{ users: PeerUser[] }>('/api/users/search?q=');
    setUsers(res.users);
  };

  const formatDuration = (sec: number) => {
    if (!sec) return '0s';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 lg:p-10 max-w-5xl mx-auto w-full space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-3xl font-bold">Calls</h2>
          <p className="text-sm text-[var(--text-secondary)]">
            Real-time encrypted voice and video calls ({agoraConfigured ? 'Agora RTC + WebRTC ready' : 'WebRTC P2P signaling active'}).
          </p>
        </div>
        <button
          type="button"
          onClick={openCallLauncher}
          className="h-11 px-5 rounded-xl bg-gradient-to-r from-[#D6AF45] to-[#F5CF65] text-[#080808] font-bold text-sm inline-flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>New Voice / Video Call</span>
        </button>
      </div>

      {loading ? (
        <p className="text-sm text-[var(--text-secondary)]">Loading call history...</p>
      ) : calls.length === 0 ? (
        <div className="p-10 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-center space-y-3">
          <p className="text-sm text-[var(--text-secondary)]">No calls recorded yet.</p>
          <button
            type="button"
            onClick={openCallLauncher}
            className="px-5 py-2.5 rounded-xl bg-[var(--gold-primary)] text-[#080808] text-xs font-bold cursor-pointer"
          >
            Start a Real-Time Call
          </button>
        </div>
      ) : (
        <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] divide-y divide-[var(--border-hairline)]">
          {calls.map((c) => {
            const others = c.participants.filter((p) => p.user_id !== currentUser.id);
            const title = c.is_group
              ? `Group Call (${c.participants.length})`
              : others[0]?.full_name || 'AsturaChat User';
            const isOutgoing = c.caller_id === currentUser.id;
            const isMissed = c.status === 'missed' || c.status === 'declined';

            return (
              <div key={c.id} className="p-4 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <Avatar src={others[0]?.avatar_url} name={title} size={44} />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{title}</p>
                    <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)] mt-0.5">
                      {isMissed ? (
                        <PhoneMissed className="w-3.5 h-3.5 text-red-400" />
                      ) : isOutgoing ? (
                        <PhoneOutgoing className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <PhoneIncoming className="w-3.5 h-3.5 text-[var(--gold-champagne)]" />
                      )}
                      <span className="capitalize">{c.status}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{formatDuration(c.duration_seconds)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">
                        {new Date(c.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onStartCall('voice', others.map((o) => o.user_id))}
                    className="w-10 h-10 rounded-xl border border-[var(--border-hairline)] hover:border-[var(--gold-primary)] flex items-center justify-center text-[var(--gold-champagne)] cursor-pointer"
                    title="Voice Call"
                  >
                    <Phone className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onStartCall('video', others.map((o) => o.user_id))}
                    className="w-10 h-10 rounded-xl border border-[var(--border-hairline)] hover:border-[var(--gold-primary)] flex items-center justify-center text-[var(--gold-champagne)] cursor-pointer"
                    title="Video Call"
                  >
                    <Video className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showNewCall && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-2xl font-bold">Start Voice or Video Call</h3>
              <button type="button" onClick={() => setShowNewCall(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">Select one user for 1:1 calling or multiple users for a group call.</p>
            <div className="max-h-64 overflow-y-auto divide-y divide-[var(--border-hairline)]">
              {users.length === 0 ? (
                <p className="py-6 text-center text-xs text-[var(--text-secondary)]">No other verified accounts available yet.</p>
              ) : (
                users.map((u) => {
                  const checked = selectedIds.includes(u.id);
                  return (
                    <label key={u.id} className="py-2.5 flex items-center justify-between cursor-pointer">
                      <div className="flex items-center gap-3">
                        <Avatar src={u.avatar_url} name={u.full_name} size={36} online={u.online} />
                        <div>
                          <p className="text-sm font-medium">{u.full_name}</p>
                          <p className="text-xs text-[var(--text-secondary)]">@{u.username}</p>
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedIds((prev) => (checked ? prev.filter((x) => x !== u.id) : [...prev, u.id]))
                        }
                      />
                    </label>
                  );
                })
              )}
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={() => {
                  setShowNewCall(false);
                  onStartCall('voice', selectedIds);
                  setSelectedIds([]);
                }}
                className="flex-1 h-11 rounded-xl border border-[var(--gold-primary)] text-[var(--gold-champagne)] font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-40 cursor-pointer"
              >
                {selectedIds.length > 1 ? <Users className="w-4 h-4" /> : <Phone className="w-4 h-4" />}
                <span>Voice Call</span>
              </button>
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={() => {
                  setShowNewCall(false);
                  onStartCall('video', selectedIds);
                  setSelectedIds([]);
                }}
                className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#D6AF45] to-[#F5CF65] text-[#080808] font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-40 cursor-pointer"
              >
                <Video className="w-4 h-4" />
                <span>Video Call</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
