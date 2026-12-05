import type { AppConfig } from "../../../config/env.js";
import type { EmailAccountRecord } from "../mail.repository.js";
import { htmlToText } from "../sanitizer.js";
import type {
  GmailOAuthCredentials,
  MailProviderAdapter,
  OutgoingMessage,
  ProviderCredentials,
  ProviderSyncResult,
  SyncedAttachment,
  SyncedMessage
} from "./types.js";

/** RFC 2047 encoded-word, so any subject (accents, emoji) survives the header. */
function encodeHeader(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

interface GmailMessagePart {
  mimeType?: string;
  filename?: string;
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailMessagePart[];
}

interface GmailMessagePayload {
  id: string;
  threadId: string;
  historyId?: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: GmailMessagePart & {
    headers?: Array<{ name: string; value: string }>;
  };
}

function decodeBase64Url(input: string): string {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(normalized, "base64").toString("utf8");
}

function splitAddresses(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function extractParts(
  part: GmailMessagePart | undefined,
  acc: { text: string; html: string | null; attachments: SyncedAttachment[] }
): void {
  if (!part) return;

  if (part.filename && part.body?.attachmentId) {
    acc.attachments.push({
      providerAttachmentId: part.body.attachmentId,
      filename: part.filename,
      mimeType: part.mimeType ?? "application/octet-stream",
      sizeBytes: part.body.size ?? 0
    });
  } else if (part.mimeType === "text/plain" && part.body?.data) {
    acc.text += (acc.text ? "\n" : "") + decodeBase64Url(part.body.data);
  } else if (part.mimeType === "text/html" && part.body?.data) {
    acc.html = (acc.html ?? "") + decodeBase64Url(part.body.data);
  }

  if (part.parts) {
    for (const child of part.parts) {
      extractParts(child, acc);
    }
  }
}

export class GmailAdapter implements MailProviderAdapter {
  readonly provider = "gmail" as const;

  constructor(
    private readonly config: Pick<AppConfig, "GMAIL_CLIENT_ID" | "GMAIL_CLIENT_SECRET">,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private async ensureFreshCredentials(
    creds: GmailOAuthCredentials
  ): Promise<{ creds: GmailOAuthCredentials; refreshed: boolean; needsReauth?: boolean; error?: string }> {
    if (creds.expiresAtMs > Date.now() + 60_000) {
      return { creds, refreshed: false };
    }
    if (!creds.refreshToken) {
      return { creds, refreshed: false, needsReauth: true, error: "Missing Gmail refresh token." };
    }

    const res = await this.fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.config.GMAIL_CLIENT_ID,
        client_secret: this.config.GMAIL_CLIENT_SECRET,
        refresh_token: creds.refreshToken,
        grant_type: "refresh_token"
      })
    });

    const bodyText = await res.text();
    if (!res.ok) {
      if (bodyText.includes("invalid_grant")) {
        return {
          creds,
          refreshed: false,
          needsReauth: true,
          error: "Gmail refresh token expired or revoked (invalid_grant). Reconnect required."
        };
      }
      throw new Error(`Gmail token refresh failed (${res.status}): ${bodyText}`);
    }

    const json = JSON.parse(bodyText) as { access_token: string; expires_in?: number };
    return {
      creds: {
        ...creds,
        accessToken: json.access_token,
        expiresAtMs: Date.now() + (json.expires_in ?? 3600) * 1000
      },
      refreshed: true
    };
  }

  private async fetchMessageDetail(accessToken: string, messageId: string): Promise<SyncedMessage | null> {
    const res = await this.fetchImpl(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=full`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    // deleted between the history call and now (e.g. auto-deleted codes): skip it, don't fail the sync
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Gmail message fetch failed (${res.status})`);
    }
    const raw = (await res.json()) as GmailMessagePayload;
    const headers = raw.payload?.headers ?? [];
    const headerMap = new Map(headers.map((h) => [h.name.toLowerCase(), h.value]));

    const bodyAcc = { text: "", html: null as string | null, attachments: [] as SyncedAttachment[] };
    extractParts(raw.payload, bodyAcc);

    const labels = raw.labelIds ?? [];
    const receivedMs = raw.internalDate ? Number(raw.internalDate) : Date.now();

    return {
      providerThreadId: raw.threadId,
      providerMessageId: raw.id,
      fromAddr: headerMap.get("from") ?? "",
      toAddrs: splitAddresses(headerMap.get("to")),
      ccAddrs: splitAddresses(headerMap.get("cc")),
      subject: headerMap.get("subject") ?? "(No subject)",
      bodyText: bodyAcc.text || (bodyAcc.html ? htmlToText(bodyAcc.html) : ""),
      bodyHtml: bodyAcc.html,
      receivedAt: new Date(Number.isFinite(receivedMs) ? receivedMs : Date.now()),
      isRead: !labels.includes("UNREAD"),
      isStarred: labels.includes("STARRED"),
      isArchived: !labels.includes("INBOX"),
      attachments: bodyAcc.attachments,
      listUnsubscribe: headerMap.get("list-unsubscribe") ?? null
    };
  }

  async sync(account: EmailAccountRecord, rawCreds: ProviderCredentials): Promise<ProviderSyncResult> {
    if (rawCreds.provider !== "gmail") {
      throw new Error("Invalid credential type for GmailAdapter.");
    }

    const tokenState = await this.ensureFreshCredentials(rawCreds);
    if (tokenState.needsReauth) {
      return {
        messages: [],
        nextCursor: account.syncCursor,
        needsReauth: true,
        errorMessage: tokenState.error ?? "Gmail authorization expired."
      };
    }

    const creds = tokenState.creds;
    let messageIds: string[] = [];
    let nextCursor = account.syncCursor;

    if (account.syncCursor) {
      const historyRes = await this.fetchImpl(
        `https://gmail.googleapis.com/gmail/v1/users/me/history?startHistoryId=${encodeURIComponent(account.syncCursor)}&historyTypes=messageAdded`,
        { headers: { Authorization: `Bearer ${creds.accessToken}` } }
      );
      if (historyRes.status === 404) {
        // History ID expired on Google side; fall back to recent list.
        nextCursor = null;
      } else if (!historyRes.ok) {
        throw new Error(`Gmail history sync failed (${historyRes.status})`);
      } else {
        const hist = (await historyRes.json()) as {
          historyId?: string;
          history?: Array<{ messagesAdded?: Array<{ message: { id: string } }> }>;
        };
        if (hist.historyId) {
          nextCursor = hist.historyId;
        }
        const ids = new Set<string>();
        for (const item of hist.history ?? []) {
          for (const added of item.messagesAdded ?? []) {
            ids.add(added.message.id);
          }
        }
        messageIds = Array.from(ids);
      }
    }

    if (!nextCursor) {
      const listRes = await this.fetchImpl(
        "https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=25",
        { headers: { Authorization: `Bearer ${creds.accessToken}` } }
      );
      if (!listRes.ok) {
        throw new Error(`Gmail list messages failed (${listRes.status})`);
      }
      const listJson = (await listRes.json()) as {
        messages?: Array<{ id: string }>;
      };
      messageIds = (listJson.messages ?? []).map((m) => m.id);

      const profileRes = await this.fetchImpl(
        "https://gmail.googleapis.com/gmail/v1/users/me/profile",
        { headers: { Authorization: `Bearer ${creds.accessToken}` } }
      );
      if (profileRes.ok) {
        const profile = (await profileRes.json()) as { historyId?: string };
        if (profile.historyId) {
          nextCursor = profile.historyId;
        }
      }
    }

    const messages: SyncedMessage[] = [];
    for (const id of messageIds) {
      const msg = await this.fetchMessageDetail(creds.accessToken, id);
      if (msg) messages.push(msg);
    }

    return {
      messages,
      nextCursor,
      ...(tokenState.refreshed ? { updatedCredentials: creds } : {})
    };
  }

  async updateFlags(
    rawCreds: ProviderCredentials,
    providerMessageIds: string[],
    flags: { isRead?: boolean; isStarred?: boolean; isArchived?: boolean }
  ): Promise<ProviderCredentials | null> {
    if (rawCreds.provider !== "gmail" || providerMessageIds.length === 0) {
      return null;
    }
    const tokenState = await this.ensureFreshCredentials(rawCreds);
    if (tokenState.needsReauth) {
      return null;
    }

    const addLabelIds: string[] = [];
    const removeLabelIds: string[] = [];
    if (flags.isRead === true) removeLabelIds.push("UNREAD");
    if (flags.isRead === false) addLabelIds.push("UNREAD");
    if (flags.isStarred === true) addLabelIds.push("STARRED");
    if (flags.isStarred === false) removeLabelIds.push("STARRED");
    if (flags.isArchived === true) removeLabelIds.push("INBOX");
    if (flags.isArchived === false) addLabelIds.push("INBOX");

    if (addLabelIds.length > 0 || removeLabelIds.length > 0) {
      await this.fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/messages/batchModify", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenState.creds.accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          ids: providerMessageIds,
          addLabelIds,
          removeLabelIds
        })
      });
    }

    return tokenState.refreshed ? tokenState.creds : null;
  }

  private async freshOrThrow(rawCreds: ProviderCredentials) {
    if (rawCreds.provider !== "gmail") throw new Error("Invalid credential type for GmailAdapter.");
    const state = await this.ensureFreshCredentials(rawCreds);
    if (state.needsReauth) throw new Error("Gmail needs you to reconnect this account.");
    return state;
  }

  async send(rawCreds: ProviderCredentials, msg: OutgoingMessage): Promise<ProviderCredentials | null> {
    const state = await this.freshOrThrow(rawCreds);
    const auth = { Authorization: `Bearer ${state.creds.accessToken}` };
    const headers = [
      `From: ${msg.from}`,
      `To: ${msg.to.join(", ")}`,
      ...(msg.cc.length > 0 ? [`Cc: ${msg.cc.join(", ")}`] : []),
      `Subject: ${encodeHeader(msg.subject)}`,
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: base64"
    ];
    if (msg.reply) {
      // threading headers come from the original, so Gmail and the recipient keep the conversation together
      const res = await this.fetchImpl(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(msg.reply.providerMessageId)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References`,
        { headers: auth }
      );
      if (res.ok) {
        const meta = (await res.json()) as { payload?: { headers?: Array<{ name: string; value: string }> } };
        const h = new Map((meta.payload?.headers ?? []).map((x) => [x.name.toLowerCase(), x.value]));
        const id = h.get("message-id");
        if (id) headers.push(`In-Reply-To: ${id}`, `References: ${[h.get("references"), id].filter(Boolean).join(" ")}`);
      }
    }
    const raw = `${headers.join("\r\n")}\r\n\r\n${Buffer.from(msg.body, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n")}`;
    const res = await this.fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({
        raw: Buffer.from(raw, "utf8").toString("base64url"),
        ...(msg.reply ? { threadId: msg.reply.providerThreadId } : {})
      })
    });
    if (!res.ok) throw new Error(`Gmail did not send the email (${res.status}).`);
    return state.refreshed ? state.creds : null;
  }

  async trash(rawCreds: ProviderCredentials, providerMessageIds: string[]): Promise<ProviderCredentials | null> {
    const state = await this.freshOrThrow(rawCreds);
    for (const id of providerMessageIds) {
      const res = await this.fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}/trash`, {
        method: "POST",
        headers: { Authorization: `Bearer ${state.creds.accessToken}` }
      });
      if (!res.ok && res.status !== 404) throw new Error(`Gmail did not move the email to Trash (${res.status}).`);
    }
    return state.refreshed ? state.creds : null;
  }

  async downloadAttachment(
    rawCreds: ProviderCredentials,
    providerMessageId: string,
    providerAttachmentId: string
  ): Promise<{ data: Buffer; updatedCredentials?: ProviderCredentials }> {
    if (rawCreds.provider !== "gmail") {
      throw new Error("Invalid credential type for GmailAdapter.");
    }
    const tokenState = await this.ensureFreshCredentials(rawCreds);
    if (tokenState.needsReauth) {
      throw new Error("Gmail account requires reauthorization.");
    }

    const res = await this.fetchImpl(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(providerMessageId)}/attachments/${encodeURIComponent(providerAttachmentId)}`,
      { headers: { Authorization: `Bearer ${tokenState.creds.accessToken}` } }
    );
    if (!res.ok) {
      throw new Error(`Gmail attachment download failed (${res.status})`);
    }
    const json = (await res.json()) as { data?: string };
    const normalized = (json.data ?? "").replace(/-/g, "+").replace(/_/g, "/");
    return {
      data: Buffer.from(normalized, "base64"),
      ...(tokenState.refreshed ? { updatedCredentials: tokenState.creds } : {})
    };
  }
}
