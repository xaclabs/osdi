/**
 * Returns a safe external URL when the supplied value resolves to an `https:` or `http:`
 * URL, otherwise `null`. Use this for any untrusted URL rendered into an `<a href>`.
 */
export function safeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const base =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://localhost';
    const parsed = new URL(trimmed, base);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return trimmed;
  } catch {
    return null;
  }
}
