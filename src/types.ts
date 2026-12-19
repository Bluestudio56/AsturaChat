export type ThemeMode = 'dark' | 'light' | 'gold';
export type LanguageCode = 'en' | 'so' | 'ar' | 'es' | 'fr';
export type MainTab = 'chats' | 'updates' | 'communities' | 'calls' | 'settings';

export interface UserSettings {
  user_id: string;
  last_seen_privacy: 'everyone' | 'contacts' | 'except' | 'nobody';
  profile_photo_privacy: 'everyone' | 'contacts' | 'except' | 'nobody';
  status_privacy: 'contacts' | 'except' | 'only';
  group_invite_privacy: 'everyone' | 'contacts' | 'except';
  read_receipts: number;
  online_visibility: number;
  notify_messages: number;
  notify_groups: number;
  notify_calls: number;
  custom_sound: string;
  theme: ThemeMode;
  chat_wallpaper: string;
  auto_download_media: number;
  language: LanguageCode;
}

export interface UserProfile {
  id: string;
  email: string;
  username: string;
  email_verified: number;
  status: string;
  two_factor_enabled: number;
  invite_code: string;
  created_at: string;
  full_name: string;
  bio: string;
  avatar_url: string;
  online: number | boolean;
  last_seen: string | null;
  public_key_jwk?: string;
  admin_role: 'owner' | 'admin' | 'moderator' | null;
  settings?: UserSettings;
}

export interface PeerUser {
  id: string;
  username: string;
  full_name: string;
  bio: string;
  avatar_url: string;
  online: boolean;
  last_seen: string | null;
  public_key_jwk?: string;
  invite_code?: string;
  role?: string;
  created_at?: string;
}

export interface MessageReaction {
  emoji: string;
  user_id: string;
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  sender_name: string;
  sender_avatar: string;
  sender_username: string;
  message_type: 'text' | 'image' | 'video' | 'voice' | 'document' | 'pdf' | 'contact' | 'location' | 'sticker' | 'gif';
  body: string;
  media_url: string;
  media_name: string;
  media_size: number;
  media_mime: string;
  encrypted_payload: string;
  reply_to_id: string | null;
  replyTo?: { id: string; body: string; message_type: string; sender_name: string } | null;
  forwarded_from_id: string | null;
  pinned: number;
  edited_at: string | null;
  deleted_for_everyone: number;
  expires_at: string | null;
  created_at: string;
  reactions: MessageReaction[];
  starred: boolean;
  deliveryStatus: 'sent' | 'delivered' | 'read';
}

export interface Conversation {
  id: string;
  type: 'direct' | 'group' | 'community_channel';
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
  peer: PeerUser | null;
  members: PeerUser[];
  lastMessage: {
    id: string;
    sender_id: string;
    message_type: string;
    body: string;
    deleted_for_everyone: number;
    created_at: string;
    sender_name: string;
  } | null;
}

export interface StatusUpdateItem {
  id: string;
  user_id: string;
  username: string;
  full_name: string;
  avatar_url: string;
  kind: 'text' | 'photo' | 'video' | 'voice';
  content: string;
  media_url: string;
  caption: string;
  background_color: string;
  privacy: string;
  expires_at: string;
  created_at: string;
  viewers: Array<{
    viewer_id: string;
    reaction: string;
    viewed_at: string;
    full_name: string;
    avatar_url: string;
  }>;
  likes_count?: number;
  liked_by_me?: boolean;
}

export interface CommunityItem {
  id: string;
  name: string;
  description: string;
  banner_url: string;
  avatar_url: string;
  invite_code: string;
  visibility: string;
  created_by: string;
  created_at: string;
  member_count: number;
  my_role: string | null;
  channels: Array<{
    id: string;
    title: string;
    description: string;
    is_announcement: number;
    updated_at: string;
  }>;
  members: Array<{
    user_id: string;
    role: string;
    full_name: string;
    avatar_url: string;
    username: string;
  }>;
}

export interface CallParticipant {
  user_id: string;
  role: string;
  state: string;
  full_name: string;
  avatar_url: string;
  username: string;
}

export interface CallRecord {
  id: string;
  channel_name: string;
  call_type: 'voice' | 'video';
  is_group: number;
  conversation_id: string | null;
  caller_id: string;
  caller?: PeerUser | null;
  status: 'ringing' | 'accepted' | 'declined' | 'ended' | 'missed';
  provider: 'agora' | 'webrtc';
  started_at: string;
  answered_at: string | null;
  ended_at: string | null;
  duration_seconds: number;
  created_at: string;
  participants: CallParticipant[];
}

export interface AppNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  ref_id: string;
  read_at: string | null;
  created_at: string;
}
