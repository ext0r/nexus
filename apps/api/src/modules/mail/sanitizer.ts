const BLOCKED_CONTAINER_TAGS = ["script", "style", "iframe", "object", "embed", "applet", "form"];
const BLOCKED_VOID_TAGS = ["meta", "base", "link"];

export function sanitizeEmailHtml(rawHtml: string): string {
  let clean = rawHtml;

  for (const tag of BLOCKED_CONTAINER_TAGS) {
    const paired = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
    const selfClosing = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
    clean = clean.replace(paired, "").replace(selfClosing, "");
  }

  for (const tag of BLOCKED_VOID_TAGS) {
    const pattern = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
    clean = clean.replace(pattern, "");
  }

  // Remove inline event handlers (onclick, onerror, onload, etc.)
  clean = clean.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");

  // Neutralize dangerous URI schemes inside href/src/xlink:href attributes
  clean = clean.replace(
    /(\s(?:href|src|xlink:href)\s*=\s*)(["']?)\s*(?:javascript|vbscript|data\s*:\s*text\/html):[^"'\s>]*\2/gi,
    "$1$2#$2"
  );

  return clean.trim();
}

export function buildPreviewSnippet(bodyText: string, maxLen = 180): string {
  const normalized = bodyText.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) {
    return normalized;
  }
  return `${normalized.slice(0, maxLen - 3).trimEnd()}...`;
}
