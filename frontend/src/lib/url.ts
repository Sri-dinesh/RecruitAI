/**
 * Safely allow only `http:` and `https:` URLs for untrusted external links,
 * preventing `javascript:` / `data:` URI XSS inside `<a href={...}>`.
 */
export function safeExternalHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}
