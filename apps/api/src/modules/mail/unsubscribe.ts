/**
 * Where to unsubscribe: the List-Unsubscribe header first (<https://...>, <mailto:...>), else an
 * https link in the body whose text says "unsubscribe". Nexus never fetches these itself; the
 * owner's own browser or a mail they press Send on does the unsubscribing.
 */
export function parseUnsubscribe(header: string | null | undefined, html: string | null | undefined): { web: string | null; mail: string | null } | null {
  let web: string | null = null;
  let mail: string | null = null;
  for (const m of (header ?? "").matchAll(/<([^>\s]+)>/g)) {
    const target = m[1]!;
    if (!web && /^https:\/\//i.test(target) && isHttps(target)) web = target;
    else if (!mail && /^mailto:/i.test(target)) mail = target;
  }
  if (!web && !mail && html) {
    for (const a of html.matchAll(/<a\b[^>]*href\s*=\s*"(https:\/\/[^"]+)"[^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
      const href = a[1]!.replace(/&amp;/g, "&");
      if (/unsubscribe|opt[\s-]?out/i.test(a[2]!.replace(/<[^>]+>/g, " ")) && isHttps(href)) {
        web = href;
        break;
      }
    }
  }
  return web || mail ? { web, mail } : null;
}

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === "https:" && url.length <= 2000;
  } catch {
    return false;
  }
}
