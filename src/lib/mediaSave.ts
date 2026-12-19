const MEDIA_CACHE_NAME = 'asturachat-media-v1';

/**
 * Saves an image, video, audio, or document to the user's device gallery or downloads.
 * - On mobile manual taps, prefers the native share sheet (`Save Image` / `Save Video` to Photos/Gallery).
 * - Always caches media locally for fast offline access and falls back to `<a download>`.
 */
export async function saveMediaToDevice(
  url: string,
  filename: string,
  mimeType = '',
  options: { preferShareSheet?: boolean; silentAuto?: boolean } = {}
): Promise<'shared' | 'downloaded' | 'cached'> {
  const safeName = (filename || 'asturachat-media').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);

  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) {
    throw new Error('Unable to download media');
  }
  const blob = await response.blob();
  const resolvedType = mimeType || blob.type || 'application/octet-stream';

  // Store in Cache API for instant offline replay
  if ('caches' in window) {
    try {
      const cache = await caches.open(MEDIA_CACHE_NAME);
      await cache.put(url, new Response(blob.slice(0), { headers: { 'Content-Type': resolvedType } }));
    } catch {
      // Ignore storage quota errors
    }
  }

  const file = new File([blob], safeName, { type: resolvedType });

  // Use native mobile share sheet when user explicitly taps "Save to Gallery"
  if (
    options.preferShareSheet &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [file] })
  ) {
    try {
      await navigator.share({ files: [file], title: safeName });
      return 'shared';
    } catch (err) {
      // User dismissed share sheet — do not fall back to duplicate download
      if (err instanceof Error && err.name === 'AbortError') {
        return 'cached';
      }
    }
  }

  // Trigger clean file download into device Downloads / Gallery
  try {
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = safeName;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
    return 'downloaded';
  } catch {
    if (options.silentAuto) return 'cached';
    throw new Error('Browser blocked download.');
  }
}
