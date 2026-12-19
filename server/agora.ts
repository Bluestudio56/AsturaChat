import agoraTokenPkg from 'agora-token';
const { RtcTokenBuilder, RtcRole } = agoraTokenPkg;

export interface AgoraTokenResponse {
  configured: boolean;
  appId?: string;
  channelName: string;
  token?: string;
  uid: number;
  expiresAt?: number;
}

export function userIdToAgoraUid(userId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < userId.length; i++) {
    hash ^= userId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const positive = (hash >>> 0) % 2147483000;
  return positive === 0 ? 1 : positive;
}

export function isAgoraConfigured(): boolean {
  return Boolean(process.env.AGORA_APP_ID?.trim() && process.env.AGORA_APP_CERTIFICATE?.trim());
}

export function generateAgoraToken(channelName: string, userId: string): AgoraTokenResponse {
  const appId = process.env.AGORA_APP_ID?.trim();
  const appCertificate = process.env.AGORA_APP_CERTIFICATE?.trim();
  const uid = userIdToAgoraUid(userId);

  if (!appId || !appCertificate) {
    return {
      configured: false,
      channelName,
      uid,
    };
  }

  const expirationInSeconds = 3600;
  const currentTimestamp = Math.floor(Date.now() / 1000);
  const privilegeExpiredTs = currentTimestamp + expirationInSeconds;

  const token = RtcTokenBuilder.buildTokenWithUid(
    appId,
    appCertificate,
    channelName,
    uid,
    RtcRole.PUBLISHER,
    privilegeExpiredTs,
    privilegeExpiredTs
  );

  return {
    configured: true,
    appId,
    channelName,
    token,
    uid,
    expiresAt: privilegeExpiredTs,
  };
}
