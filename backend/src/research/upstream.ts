// All callers construct URLs from a known provider and a validated listing.
// Browser input is never used as a fetch destination.
export async function sourceText(url: string, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {'User-Agent': 'Fomo personal issuer research dashboard', ...init.headers},
    signal: AbortSignal.timeout(11000),
    redirect: 'follow',
  });
  if (!response.ok) throw Error('SOURCE_HTTP_' + response.status);
  const text = await response.text();
  if (text.length > 12 * 1024 * 1024) throw Error('SOURCE_TOO_LARGE');
  return text;
}
export async function sourceJson<T>(url: string, init?: RequestInit): Promise<T> {
  return JSON.parse(await sourceText(url, init)) as T;
}
export function cleanText(html: string) {
  return html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
export function publicUrl(value: string, base?: string) {
  try {
    const url = new URL(value.replace(/&amp;/g, '&'), base);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {return null;}
}
