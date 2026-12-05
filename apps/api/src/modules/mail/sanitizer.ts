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

const ENTITIES: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", zwnj: "", zwj: "", shy: "",
  reg: "®", copy: "©", trade: "™", hellip: "…", mdash: "—", ndash: "–", bull: "•", middot: "·",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", euro: "€", pound: "£"
};

/** Readable text from an HTML-only email: drops style/script/head blocks and comments, keeps line breaks, decodes entities. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head|title)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/tr|\/h[1-6]|\/li)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
      if (code[0] === "#") {
        const n = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        // invisible preheader padding (zero-width and soft-hyphen characters) is dropped
        return Number.isFinite(n) && n > 31 && ![0x200b, 0x200c, 0x200d, 0xad, 0x34f, 0xfeff].includes(n) ? String.fromCodePoint(n) : "";
      }
      return ENTITIES[code.toLowerCase()] ?? m;
    })
    .replace(/[​-‍­͏﻿]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

export function buildPreviewSnippet(bodyText: string, maxLen = 180): string {
  const normalized = bodyText.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) {
    return normalized;
  }
  return `${normalized.slice(0, maxLen - 3).trimEnd()}...`;
}
