import React, { useEffect, useState } from 'react';
import { Eye, Heart, Image as ImageIcon, Loader2, Mic, Plus, Send, Square, Trash2, X } from 'lucide-react';
import { apiFetch, uploadMediaFile } from '../lib/api.ts';
import { Avatar } from './AsturaLogo.tsx';
import type { StatusUpdateItem, UserProfile } from '../types.ts';

interface UpdatesPaneProps {
  currentUser: UserProfile;
  onReplyToStatus: (userId: string, replyText: string) => void;
}

const STATUS_COLORS = ['#15120B', '#271E0B', '#18141D', '#0F1B17', '#261214'];

export function UpdatesPane({ currentUser, onReplyToStatus }: UpdatesPaneProps) {
  const [statuses, setStatuses] = useState<StatusUpdateItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [activeStatus, setActiveStatus] = useState<StatusUpdateItem | null>(null);

  const [kind, setKind] = useState<'text' | 'photo' | 'video' | 'voice'>('text');
  const [content, setContent] = useState('');
  const [caption, setCaption] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [mediaName, setMediaName] = useState('');
  const [bgColor, setBgColor] = useState(STATUS_COLORS[0]);
  const [privacy, setPrivacy] = useState<'contacts' | 'except' | 'only'>('contacts');
  const [replyText, setReplyText] = useState('');

  const [uploading, setUploading] = useState(false);
  const [posting, setPosting] = useState(false);
  const [formError, setFormError] = useState('');
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [recording, setRecording] = useState(false);
  const [recorder, setRecorder] = useState<MediaRecorder | null>(null);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg((curr) => (curr === msg ? null : curr)), 2400);
  };

  const loadStatuses = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ statuses: StatusUpdateItem[] }>('/api/statuses');
      setStatuses(res.statuses);
      setActiveStatus((prev) => (prev ? res.statuses.find((s) => s.id === prev.id) || null : null));
    } catch {
      // Handled gracefully during reconnect/restart
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadStatuses();
  }, []);

  const resetForm = () => {
    setKind('text');
    setContent('');
    setCaption('');
    setMediaUrl('');
    setMediaName('');
    setFormError('');
    setUploading(false);
    setPosting(false);
  };

  const handleMediaPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFormError('');

    if (file.size > 35 * 1024 * 1024) {
      setFormError('File is too large. Please choose a photo or video under 35 MB.');
      return;
    }

    setUploading(true);
    try {
      const uploaded = await uploadMediaFile(file);
      setMediaUrl(uploaded.url);
      setMediaName(uploaded.filename || file.name);
      if (uploaded.mimeType.startsWith('video/')) setKind('video');
      else if (uploaded.mimeType.startsWith('audio/')) setKind('voice');
      else setKind('photo');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to upload media. Try JPG, PNG, MP4, MOV, or WebM.');
    } finally {
      setUploading(false);
    }
  };

  const toggleVoiceStatus = async () => {
    setFormError('');
    if (recording && recorder) {
      recorder.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      mr.ondataavailable = (ev) => chunks.push(ev.data);
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setUploading(true);
        try {
          const mime = (mr.mimeType || 'audio/webm').split(';')[0];
          const file = new File([new Blob(chunks, { type: mime })], `status-${Date.now()}.webm`, { type: mime });
          const uploaded = await uploadMediaFile(file);
          setMediaUrl(uploaded.url);
          setMediaName('Voice note');
          setKind('voice');
        } catch (err) {
          setFormError(err instanceof Error ? err.message : 'Unable to upload voice note.');
        } finally {
          setUploading(false);
        }
      };
      setRecorder(mr);
      mr.start();
      setRecording(true);
    } catch {
      setFormError('Microphone permission is required to record a voice status.');
    }
  };

  const handlePostStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (uploading) return;
    if (kind === 'text' && !content.trim() && !mediaUrl) {
      setFormError('Add text or attach a photo, video, or voice note.');
      return;
    }

    setPosting(true);
    try {
      await apiFetch('/api/statuses', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          content: kind === 'text' ? content.trim() : '',
          mediaUrl,
          caption: kind === 'text' ? '' : caption.trim(),
          backgroundColor: bgColor,
          privacy,
        }),
      });
      setShowCreate(false);
      resetForm();
      showToast('Status published!');
      await loadStatuses();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not publish status update.');
    } finally {
      setPosting(false);
    }
  };

  const handleToggleLike = async (item: StatusUpdateItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const prevLiked = Boolean(item.liked_by_me);
    const prevCount = item.likes_count ?? 0;
    const optimisticLiked = !prevLiked;
    const optimisticCount = Math.max(0, prevCount + (optimisticLiked ? 1 : -1));

    setStatuses((prev) =>
      prev.map((s) => (s.id === item.id ? { ...s, liked_by_me: optimisticLiked, likes_count: optimisticCount } : s))
    );
    setActiveStatus((prev) =>
      prev && prev.id === item.id ? { ...prev, liked_by_me: optimisticLiked, likes_count: optimisticCount } : prev
    );

    try {
      const res = await apiFetch<{ liked: boolean; likes_count: number }>(`/api/statuses/${item.id}/like`, {
        method: 'POST',
      });
      setStatuses((prev) =>
        prev.map((s) => (s.id === item.id ? { ...s, liked_by_me: res.liked, likes_count: res.likes_count } : s))
      );
      setActiveStatus((prev) =>
        prev && prev.id === item.id ? { ...prev, liked_by_me: res.liked, likes_count: res.likes_count } : prev
      );
    } catch {
      setStatuses((prev) =>
        prev.map((s) => (s.id === item.id ? { ...s, liked_by_me: prevLiked, likes_count: prevCount } : s))
      );
      setActiveStatus((prev) =>
        prev && prev.id === item.id ? { ...prev, liked_by_me: prevLiked, likes_count: prevCount } : prev
      );
    }
  };

  const openStatus = async (item: StatusUpdateItem) => {
    setActiveStatus(item);
    await apiFetch(`/api/statuses/${item.id}/view`, { method: 'POST', body: JSON.stringify({}) }).catch(() => {});
  };

  const myStatuses = statuses.filter((s) => s.user_id === currentUser.id);
  const friendStatuses = statuses.filter((s) => s.user_id !== currentUser.id);

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-10 py-6 max-w-5xl mx-auto w-full space-y-8">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-3xl font-bold gold-text-gradient">Updates</h2>
          <p className="text-sm text-[var(--text-secondary)]">Statuses expire automatically after 24 hours.</p>
        </div>
        <button
          type="button"
          onClick={() => {
            resetForm();
            setShowCreate(true);
          }}
          className="liquid-btn-gold h-11 px-5 rounded-xl font-bold text-sm inline-flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>Post Status</span>
        </button>
      </div>

      {/* My Updates */}
      <section className="space-y-3">
        <h3 className="text-xs font-semibold text-[var(--text-secondary)] tracking-wider uppercase">My Status</h3>
        {myStatuses.length === 0 ? (
          <div className="p-5 rounded-2xl glass-card flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <Avatar src={currentUser.avatar_url} name={currentUser.full_name} size={48} />
              <div>
                <p className="text-sm font-semibold">Share an update</p>
                <p className="text-xs text-[var(--text-secondary)]">Post text, photos, video, or voice notes visible for 24h.</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                resetForm();
                setShowCreate(true);
              }}
              className="liquid-btn-glass px-4 h-9 rounded-xl text-xs font-semibold cursor-pointer"
            >
              Add Update
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {myStatuses.map((s) => (
              <div
                key={s.id}
                onClick={() => openStatus(s)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') openStatus(s);
                }}
                className="p-4 rounded-2xl glass-card cursor-pointer space-y-2.5 overflow-hidden"
              >
                {s.kind === 'photo' && s.media_url && (
                  <img src={s.media_url} alt="Status preview" className="w-full h-36 rounded-xl object-cover" />
                )}
                {s.kind === 'video' && s.media_url && (
                  <video src={s.media_url} muted playsInline className="w-full h-36 rounded-xl object-cover bg-black" />
                )}
                <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                  <span className="font-semibold text-[var(--gold-champagne)]">{s.kind.toUpperCase()}</span>
                  <div className="flex items-center gap-3 font-mono-tabular">
                    <span className="inline-flex items-center gap-1">
                      <Eye className="w-3.5 h-3.5" /> {s.viewers.length}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => void handleToggleLike(s, e)}
                      className={`inline-flex items-center gap-1 cursor-pointer transition-colors ${
                        s.liked_by_me ? 'text-rose-500 font-semibold' : 'hover:text-rose-500'
                      }`}
                      title={s.liked_by_me ? 'Unlike status' : 'Like status'}
                    >
                      <Heart className={`w-3.5 h-3.5 ${s.liked_by_me ? 'fill-current' : ''}`} />
                      <span>{s.likes_count ?? 0}</span>
                    </button>
                  </div>
                </div>
                <p className="text-sm font-medium line-clamp-2">{s.content || s.caption || `${s.kind} update`}</p>
                <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                  <span>{new Date(s.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  <button
                    type="button"
                    onClick={async (e) => {
                      e.stopPropagation();
                      await apiFetch(`/api/statuses/${s.id}`, { method: 'DELETE' });
                      showToast('Status deleted.');
                      void loadStatuses();
                    }}
                    className="text-red-500 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" /> Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Friends Updates */}
      <section className="space-y-3">
        <h3 className="text-xs font-semibold text-[var(--text-secondary)] tracking-wider uppercase">Recent Updates</h3>
        {loading ? (
          <p className="text-xs text-[var(--text-secondary)]">Loading updates...</p>
        ) : friendStatuses.length === 0 ? (
          <div className="p-8 rounded-2xl glass-card text-center text-sm text-[var(--text-secondary)]">
            No active updates from contacts yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {friendStatuses.map((s) => (
              <div
                key={s.id}
                onClick={() => openStatus(s)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') openStatus(s);
                }}
                className="p-4 rounded-2xl glass-card text-left space-y-3 cursor-pointer"
              >
                {s.kind === 'photo' && s.media_url && (
                  <img src={s.media_url} alt="Status preview" className="w-full h-36 rounded-xl object-cover" />
                )}
                {s.kind === 'video' && s.media_url && (
                  <video src={s.media_url} muted playsInline className="w-full h-36 rounded-xl object-cover bg-black" />
                )}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="p-0.5 rounded-full border-2 border-[var(--gold-champagne)] shrink-0">
                      <Avatar src={s.avatar_url} name={s.full_name} size={40} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold truncate">{s.full_name}</p>
                      <p className="text-xs text-[var(--text-secondary)] font-mono-tabular">
                        {new Date(s.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => void handleToggleLike(s, e)}
                    className={`h-8 px-2.5 rounded-full border text-xs font-mono-tabular inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-all ${
                      s.liked_by_me
                        ? 'bg-rose-500/15 border-rose-500/50 text-rose-500 font-semibold'
                        : 'border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-rose-500 hover:border-rose-500/40'
                    }`}
                    title={s.liked_by_me ? 'Unlike' : 'Like'}
                  >
                    <Heart className={`w-3.5 h-3.5 ${s.liked_by_me ? 'fill-current' : ''}`} />
                    <span>{s.likes_count ?? 0}</span>
                  </button>
                </div>
                <p className="text-sm text-[var(--text-secondary)] line-clamp-2">{s.content || s.caption || `${s.kind} update`}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Create Status Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handlePostStatus}
            className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-2xl font-bold">New 24h Status</h3>
              <button type="button" onClick={() => setShowCreate(false)} className="cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div role="alert" className="p-3 rounded-xl alert-error text-xs font-medium">
                {formError}
              </div>
            )}

            <div className="flex gap-2">
              <label className="flex-1 h-10 rounded-xl liquid-btn-glass flex items-center justify-center gap-2 text-xs font-semibold cursor-pointer">
                {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
                <span>{uploading ? 'Uploading...' : 'Photo / Video'}</span>
                <input
                  type="file"
                  accept="image/*,video/*,.mov,.mp4,.webm,.heic,.m4v"
                  onChange={handleMediaPick}
                  disabled={uploading}
                  className="hidden"
                />
              </label>
              <button
                type="button"
                disabled={uploading}
                onClick={toggleVoiceStatus}
                className={`flex-1 h-10 rounded-xl border flex items-center justify-center gap-2 text-xs font-semibold cursor-pointer ${
                  recording
                    ? 'bg-red-600 border-red-500 text-white'
                    : 'liquid-btn-glass'
                }`}
              >
                {recording ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                <span>{recording ? 'Stop Voice' : 'Voice Status'}</span>
              </button>
            </div>

            {mediaUrl && (
              <div className="relative rounded-xl overflow-hidden border border-[var(--gold-primary)]/35 bg-black/50">
                {kind === 'photo' && (
                  <img src={mediaUrl} alt="Selected status" className="w-full max-h-52 object-contain" />
                )}
                {kind === 'video' && (
                  <video src={mediaUrl} controls playsInline className="w-full max-h-52" />
                )}
                {kind === 'voice' && (
                  <div className="p-3">
                    <audio src={mediaUrl} controls className="w-full" />
                  </div>
                )}
                <div className="px-3 py-2 flex items-center justify-between text-[11px] text-white/90 bg-black/60">
                  <span className="truncate">{mediaName || `Attached ${kind}`}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setMediaUrl('');
                      setMediaName('');
                      setKind('text');
                    }}
                    className="text-red-300 hover:text-red-200 font-semibold ml-2 cursor-pointer"
                  >
                    Remove
                  </button>
                </div>
              </div>
            )}

            <textarea
              rows={3}
              value={kind === 'text' ? content : caption}
              onChange={(e) => (kind === 'text' ? setContent(e.target.value) : setCaption(e.target.value))}
              placeholder={kind === 'text' ? 'Share what is on your mind...' : 'Add a caption...'}
              className="w-full p-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm outline-none"
            />

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                {STATUS_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setBgColor(c)}
                    className={`w-6 h-6 rounded-full border cursor-pointer ${bgColor === c ? 'border-[var(--gold-champagne)] scale-110' : 'border-white/20'}`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
              <select
                value={privacy}
                onChange={(e) => setPrivacy(e.target.value as 'contacts' | 'except' | 'only')}
                className="h-9 px-2.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs outline-none"
              >
                <option value="contacts">My Contacts</option>
                <option value="except">Contacts Except</option>
                <option value="only">Only Share With</option>
              </select>
            </div>

            <button
              type="submit"
              disabled={uploading || posting}
              className="w-full h-11 rounded-xl liquid-btn-gold font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {(uploading || posting) && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{uploading ? 'Uploading Media...' : posting ? 'Publishing...' : 'Publish Update'}</span>
            </button>
          </form>
        </div>
      )}

      {/* Status Viewer Modal */}
      {activeStatus && (
        <div className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex items-center justify-center p-4">
          <div
            className="w-full max-w-md rounded-2xl border border-[var(--gold-primary)]/40 overflow-hidden flex flex-col max-h-[88vh]"
            style={{ backgroundColor: activeStatus.background_color || '#15120B' }}
          >
            <div className="p-4 flex items-center justify-between border-b border-white/10">
              <div className="flex items-center gap-3">
                <Avatar src={activeStatus.avatar_url} name={activeStatus.full_name} size={38} />
                <div>
                  <p className="text-sm font-semibold text-white">{activeStatus.full_name}</p>
                  <p className="text-[11px] text-white/70 font-mono-tabular">
                    {new Date(activeStatus.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleToggleLike(activeStatus)}
                  className={`h-9 px-3 rounded-full border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all ${
                    activeStatus.liked_by_me
                      ? 'bg-rose-500/25 border-rose-400 text-rose-200'
                      : 'bg-white/10 border-white/20 text-white hover:border-rose-400'
                  }`}
                >
                  <Heart className={`w-4 h-4 ${activeStatus.liked_by_me ? 'fill-current' : ''}`} />
                  <span className="font-mono-tabular">{activeStatus.likes_count ?? 0}</span>
                </button>
                <button type="button" onClick={() => setActiveStatus(null)} className="text-white cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 p-6 flex flex-col items-center justify-center text-center gap-4 overflow-y-auto">
              {activeStatus.kind === 'photo' && activeStatus.media_url && (
                <img src={activeStatus.media_url} alt="Status" className="rounded-xl max-h-80 object-contain" />
              )}
              {activeStatus.kind === 'video' && activeStatus.media_url && (
                <video src={activeStatus.media_url} controls autoPlay playsInline className="rounded-xl max-h-80 w-full" />
              )}
              {activeStatus.kind === 'voice' && activeStatus.media_url && (
                <audio src={activeStatus.media_url} controls autoPlay className="w-full" />
              )}
              {(activeStatus.content || activeStatus.caption) && (
                <p className="text-lg font-medium text-white leading-relaxed">
                  {activeStatus.content || activeStatus.caption}
                </p>
              )}
            </div>

            {activeStatus.user_id === currentUser.id ? (
              <div className="p-4 bg-black/40 border-t border-white/10 text-xs text-white/80 space-y-1.5">
                <div className="flex items-center justify-between">
                  <p className="font-semibold text-[#F8D66B]">Viewed by {activeStatus.viewers.length}</p>
                  <p className="font-semibold text-rose-300">{activeStatus.likes_count ?? 0} likes</p>
                </div>
                {activeStatus.viewers.map((v) => (
                  <div key={v.viewer_id} className="flex items-center justify-between">
                    <span>{v.full_name}</span>
                    <span>{v.reaction}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-4 bg-black/40 border-t border-white/10 space-y-2.5">
                <div className="flex items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => void handleToggleLike(activeStatus)}
                    className={`px-3 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border cursor-pointer transition-all ${
                      activeStatus.liked_by_me
                        ? 'bg-rose-500 border-rose-400 text-white'
                        : 'bg-white/10 border-white/25 text-white hover:bg-rose-500/40'
                    }`}
                  >
                    <Heart className={`w-3.5 h-3.5 ${activeStatus.liked_by_me ? 'fill-current' : ''}`} />
                    <span>{activeStatus.liked_by_me ? 'Liked' : 'Like'}</span>
                  </button>
                  {['❤️', '🔥', '👏', '😂'].map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => {
                        void apiFetch(`/api/statuses/${activeStatus.id}/view`, {
                          method: 'POST',
                          body: JSON.stringify({ reaction: em }),
                        });
                        showToast(`Reacted ${em}`);
                      }}
                      className="text-xl hover:scale-125 transition-transform cursor-pointer"
                    >
                      {em}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder="Reply privately to status..."
                    className="flex-1 h-10 px-3 rounded-xl bg-black/50 border border-white/20 text-white text-sm outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!replyText.trim()) return;
                      onReplyToStatus(activeStatus.user_id, `Status reply: ${replyText}`);
                      setReplyText('');
                      setActiveStatus(null);
                    }}
                    className="px-4 h-10 rounded-xl liquid-btn-gold font-semibold text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Reply</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-[60] toast-glass px-4 py-2.5 rounded-2xl text-xs font-semibold pointer-events-none"
        >
          {toastMsg}
        </div>
      )}
    </div>
  );
}
