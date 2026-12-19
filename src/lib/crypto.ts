// Standard Web Crypto ECDH P-256 + AES-GCM-256 End-to-End Encryption

const DB_NAME = 'asturachat_e2ee';
const STORE_NAME = 'keys';

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getStoredPair(userId: string): Promise<{ publicJwk: JsonWebKey; privateJwk: JsonWebKey } | null> {
  try {
    const db = await openKeyDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(userId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function storePair(userId: string, pair: { publicJwk: JsonWebKey; privateJwk: JsonWebKey }): Promise<void> {
  const db = await openKeyDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(pair, userId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function ensureUserKeyPair(userId: string): Promise<string> {
  let stored = await getStoredPair(userId);
  if (!stored) {
    const keyPair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey']
    );
    const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
    const privateJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
    stored = { publicJwk, privateJwk };
    await storePair(userId, stored);
  }
  return JSON.stringify(stored.publicJwk);
}

async function deriveSharedAesKey(userId: string, peerPublicJwkJson: string): Promise<CryptoKey | null> {
  try {
    const stored = await getStoredPair(userId);
    if (!stored) return null;
    const privateKey = await crypto.subtle.importKey(
      'jwk',
      stored.privateJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveKey']
    );
    const peerPublicJwk = JSON.parse(peerPublicJwkJson) as JsonWebKey;
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      peerPublicJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );
    return await crypto.subtle.deriveKey(
      { name: 'ECDH', public: publicKey },
      privateKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  } catch {
    return null;
  }
}

export async function encryptMessageText(userId: string, peerPublicJwkJson: string, plaintext: string): Promise<string | null> {
  const aesKey = await deriveSharedAesKey(userId, peerPublicJwkJson);
  if (!aesKey) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuffer = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, encoded);
  return JSON.stringify({
    alg: 'ECDH-P256-AES256GCM',
    iv: btoa(String.fromCharCode(...iv)),
    ct: btoa(String.fromCharCode(...new Uint8Array(cipherBuffer))),
  });
}

export async function decryptMessageText(userId: string, peerPublicJwkJson: string, payloadJson: string): Promise<string | null> {
  try {
    const payload = JSON.parse(payloadJson) as { iv: string; ct: string };
    const aesKey = await deriveSharedAesKey(userId, peerPublicJwkJson);
    if (!aesKey) return null;
    const iv = Uint8Array.from(atob(payload.iv), (c) => c.charCodeAt(0));
    const ct = Uint8Array.from(atob(payload.ct), (c) => c.charCodeAt(0));
    const plainBuffer = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ct);
    return new TextDecoder().decode(plainBuffer);
  } catch {
    return null;
  }
}
