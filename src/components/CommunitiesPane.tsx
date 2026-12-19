import React, { useEffect, useState } from 'react';
import { Copy, Hash, Megaphone, Plus, Users, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type { CommunityItem } from '../types.ts';

interface CommunitiesPaneProps {
  onOpenChannel: (conversationId: string) => void;
}

export function CommunitiesPane({ onOpenChannel }: CommunitiesPaneProps) {
  const [communities, setCommunities] = useState<CommunityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');

  const [newChannelCommId, setNewChannelCommId] = useState<string | null>(null);
  const [channelTitle, setChannelTitle] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadCommunities = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ communities: CommunityItem[] }>('/api/communities');
      setCommunities(res.communities);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCommunities();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/communities', {
      method: 'POST',
      body: JSON.stringify({ name, description, visibility }),
    });
    setShowCreate(false);
    setName('');
    setDescription('');
    await loadCommunities();
  };

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newChannelCommId) return;
    await apiFetch(`/api/communities/${newChannelCommId}/channels`, {
      method: 'POST',
      body: JSON.stringify({ title: channelTitle }),
    });
    setNewChannelCommId(null);
    setChannelTitle('');
    await loadCommunities();
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 lg:p-10 max-w-6xl mx-auto w-full space-y-8">
      {/* Banner */}
      <div className="relative rounded-2xl overflow-hidden border border-[var(--border-hairline)] min-h-[190px] flex items-end p-6 sm:p-8">
        <img
          src="/src/assets/images/asturachat_community_banner_1797554666708.jpg"
          alt="AsturaChat private communities banner"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-50"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#080808]/95 via-[#080808]/75 to-transparent" />
        <div className="relative z-10 flex flex-col sm:flex-row sm:items-end justify-between gap-4 w-full">
          <div>
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-[#F5CF65]">Communities</h2>
            <p className="text-sm text-[#C8BEAA] mt-1 max-w-xl">
              Organize announcements, topic channels, and verified member groups under a single invite link.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="h-11 px-5 rounded-xl bg-gradient-to-r from-[#D6AF45] to-[#F5CF65] text-[#080808] font-bold text-sm inline-flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Create Community</span>
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-[var(--text-secondary)]">Loading communities...</p>
      ) : communities.length === 0 ? (
        <div className="p-10 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-center space-y-3">
          <p className="text-sm text-[var(--text-secondary)]">No communities created yet.</p>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="px-5 py-2.5 rounded-xl bg-[var(--gold-primary)] text-[#080808] text-xs font-bold cursor-pointer"
          >
            Launch First Community
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {communities.map((comm) => (
            <div key={comm.id} className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-2xl font-bold">{comm.name}</h3>
                  <p className="text-xs text-[var(--text-secondary)] mt-1">{comm.description || 'Community hub'}</p>
                  <p className="text-xs text-[var(--gold-champagne)] mt-1.5 font-mono-tabular">
                    {comm.member_count} members · {comm.visibility} · {comm.invite_code}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(`${window.location.origin}/?invite=${comm.invite_code}`);
                      setCopiedId(comm.id);
                      setTimeout(() => setCopiedId(null), 1800);
                    }}
                    className="p-2 rounded-lg border border-[var(--border-hairline)] hover:border-[var(--gold-primary)] text-xs cursor-pointer"
                    title="Copy Community Invite Link"
                  >
                    <Copy className="w-4 h-4 text-[var(--gold-champagne)]" />
                  </button>
                  {comm.my_role ? (
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/communities/${comm.id}/leave`, { method: 'POST' });
                        void loadCommunities();
                      }}
                      className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs text-[var(--text-secondary)] hover:text-red-500 cursor-pointer"
                    >
                      Leave
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/communities/${comm.id}/join`, { method: 'POST' });
                        void loadCommunities();
                      }}
                      className="px-3.5 py-1.5 rounded-lg bg-[var(--gold-primary)] text-[#080808] text-xs font-bold cursor-pointer"
                    >
                      Join
                    </button>
                  )}
                </div>
              </div>

              {copiedId === comm.id && (
                <p className="text-xs text-emerald-400">Community invite link copied.</p>
              )}

              <div className="space-y-1.5 pt-2 border-t border-[var(--border-hairline)]">
                <div className="flex items-center justify-between text-xs text-[var(--text-secondary)] mb-1">
                  <span>Channels & Groups</span>
                  {(comm.my_role === 'owner' || comm.my_role === 'admin') && (
                    <button
                      type="button"
                      onClick={() => setNewChannelCommId(comm.id)}
                      className="text-[var(--gold-champagne)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Group
                    </button>
                  )}
                </div>
                {comm.channels.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    disabled={!comm.my_role}
                    onClick={() => onOpenChannel(ch.id)}
                    className="w-full p-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] hover:border-[var(--gold-primary)] flex items-center justify-between text-left text-sm disabled:opacity-50 cursor-pointer"
                  >
                    <span className="flex items-center gap-2 truncate">
                      {ch.is_announcement === 1 ? (
                        <Megaphone className="w-4 h-4 text-[var(--gold-champagne)] shrink-0" />
                      ) : (
                        <Hash className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                      )}
                      <span className="truncate">{ch.title}</span>
                    </span>
                    <Users className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleCreate} className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-2xl font-bold">New Community</h3>
              <button type="button" onClick={() => setShowCreate(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Community name"
              className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm outline-none"
            />
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What is this community about?"
              className="w-full p-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm outline-none"
            />
            <select
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as 'public' | 'private')}
              className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
            >
              <option value="public">Public (Discoverable + Invite Link)</option>
              <option value="private">Private (Invite Link Only)</option>
            </select>
            <button
              type="submit"
              className="w-full h-11 rounded-xl bg-gradient-to-r from-[#D6AF45] to-[#F5CF65] text-[#080808] font-bold text-sm cursor-pointer"
            >
              Create Community
            </button>
          </form>
        </div>
      )}

      {newChannelCommId && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleCreateChannel} className="w-full max-w-sm rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-xl font-bold">Add Community Group</h3>
              <button type="button" onClick={() => setNewChannelCommId(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              required
              value={channelTitle}
              onChange={(e) => setChannelTitle(e.target.value)}
              placeholder="Channel or group name"
              className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm outline-none"
            />
            <button
              type="submit"
              className="w-full h-11 rounded-xl bg-[var(--gold-primary)] text-[#080808] font-bold text-sm cursor-pointer"
            >
              Create Group
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
