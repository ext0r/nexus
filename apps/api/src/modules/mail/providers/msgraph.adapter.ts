import type { AppConfig } from "../../../config/env.js";
import type { EmailAccountRecord } from "../mail.repository.js";
import { htmlToText } from "../sanitizer.js";
import type {
  MailProviderAdapter,
  MsGraphOAuthCredentials,
  OutgoingMessage,
  ProviderCredentials,
  ProviderSyncResult,
  SyncedAttachment,
  SyncedMessage
} from "./types.js";

interface GraphMessageItem {
  id: string;
  conversationId?: string;
  subject?: string;
  receivedDateTime?: string;
  isRead?: boolean;
  hasAttachments?: boolean;
  flag?: { flagStatus?: string };
  from?: { emailAddress?: { address?: string; name?: string } };
  toRecipients?: Array<{ emailAddress?: { address?: string } }>;
  ccRecipients?: Array<{ emailAddress?: { address?: string } }>;
  body?: { contentType?: string; content?: string };
  bodyPreview?: string;
  "@removed"?: { reason?: string };
}

interface GraphDeltaResponse {
  value?: GraphMessageItem[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
}

export async function renewGraphSubscription(
  accessToken: string,
  subscriptionId: string,
  expirationDateTime: Date,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  const res = await fetchImpl(
    `https://graph.microsoft.com/v1.0/subscriptions/${encodeURIComponent(subscriptionId)}`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        expirationDateTime: expirationDateTime.toISOString()
      })
    }
  );
  return res.ok;
}

export class MsGraphAdapter implements MailProviderAdapter {
  readonly provider = "outlook" as const;

  constructor(
    private readonly config: Pick<AppConfig, "MSGRAPH_CLIENT_ID" | "MSGRAPH_CLIENT_SECRET">,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private async ensureFreshCredentials(creds: MsGraphOAuthCredentials): Promise<{
    creds: MsGraphOAuthCredentials;
    refreshed: boolean;
    needsReauth?: boolean;
    error?: string;
  }> {
    if (creds.expiresAtMs > Date.now() + 60_000) {
      return { creds, refreshed: false };
    }
    if (!creds.refreshToken) {
      return { creds, refreshed: false, needsReauth: true, error: "Missing Outlook refresh token." };
    }

    const res = await this.fetchImpl(
      "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: this.config.MSGRAPH_CLIENT_ID,
          client_secret: this.config.MSGRAPH_CLIENT_SECRET,
          refresh_token: creds.refreshToken,
          grant_type: "refresh_token",
          scope: "offline_access Mail.ReadWrite Mail.Send User.Read"
        })
      }
    );

    const text = await res.text();
    if (!res.ok) {
      if (text.includes("invalid_grant")) {
        return {
          creds,
          refreshed: false,
          needsReauth: true,
          error: "Microsoft OAuth grant expired or revoked. Reconnect required."
        };
      }
      throw new Error(`Microsoft token refresh failed (${res.status}): ${text}`);
    }

    const json = JSON.parse(text) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };
    return {
      creds: {
        ...creds,
        accessToken: json.access_token,
        refreshToken: json.refresh_token ?? creds.refreshToken,
        expiresAtMs: Date.now() + (json.expires_in ?? 3600) * 1000
      },
      refreshed: true
    };
  }

  private async fetchAttachments(accessToken: string, messageId: string): Promise<SyncedAttachment[]> {
    const res = await this.fetchImpl(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(messageId)}/attachments?$select=id,name,contentType,size`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!res.ok) {
      return [];
    }
    const json = (await res.json()) as {
      value?: Array<{ id: string; name?: string; contentType?: string; size?: number }>;
    };
    return (json.value ?? []).map((att) => ({
      providerAttachmentId: att.id,
      filename: att.name ?? "attachment",
      mimeType: att.contentType ?? "application/octet-stream",
      sizeBytes: att.size ?? 0
    }));
  }

  async sync(account: EmailAccountRecord, rawCreds: ProviderCredentials): Promise<ProviderSyncResult> {
    if (rawCreds.provider !== "outlook") {
      throw new Error("Invalid credential type for MsGraphAdapter.");
    }

    const tokenState = await this.ensureFreshCredentials(rawCreds);
    if (tokenState.needsReauth) {
      return {
        messages: [],
        nextCursor: account.syncCursor,
        needsReauth: true,
        errorMessage: tokenState.error ?? "Microsoft authorization expired."
      };
    }

    const creds = tokenState.creds;
    let url: string | undefined =
      account.syncCursor ??
      "https://graph.microsoft.com/v1.0/me/mailFolders('inbox')/messages/delta?$top=25";
    let nextCursor = account.syncCursor;
    const messages: SyncedMessage[] = [];

    while (url) {
      const res = await this.fetchImpl(url, {
        headers: { Authorization: `Bearer ${creds.accessToken}` }
      });
      if (!res.ok) {
        throw new Error(`Microsoft Graph delta sync failed (${res.status})`);
      }

      const data = (await res.json()) as GraphDeltaResponse;
      for (const item of data.value ?? []) {
        if (item["@removed"]) {
          continue;
        }
        const isHtml = item.body?.contentType?.toLowerCase() === "html";
        const rawBody = item.body?.content ?? item.bodyPreview ?? "";
        const bodyText = isHtml ? htmlToText(rawBody) : rawBody;
        const attachments = item.hasAttachments
          ? await this.fetchAttachments(creds.accessToken, item.id)
          : [];

        messages.push({
          providerThreadId: item.conversationId ?? item.id,
          providerMessageId: item.id,
          fromAddr: item.from?.emailAddress?.address ?? "",
          toAddrs: (item.toRecipients ?? [])
            .map((r) => r.emailAddress?.address ?? "")
            .filter(Boolean),
          ccAddrs: (item.ccRecipients ?? [])
            .map((r) => r.emailAddress?.address ?? "")
            .filter(Boolean),
          subject: item.subject ?? "(No subject)",
          bodyText,
          bodyHtml: isHtml ? rawBody : null,
          receivedAt: item.receivedDateTime ? new Date(item.receivedDateTime) : new Date(),
          isRead: Boolean(item.isRead),
          isStarred: item.flag?.flagStatus === "flagged",
          isArchived: false,
          attachments
        });
      }

      if (data["@odata.deltaLink"]) {
        nextCursor = data["@odata.deltaLink"];
      }
      url = data["@odata.nextLink"];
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
    if (rawCreds.provider !== "outlook" || providerMessageIds.length === 0) {
      return null;
    }
    const tokenState = await this.ensureFreshCredentials(rawCreds);
    if (tokenState.needsReauth) {
      return null;
    }

    const patch: Record<string, unknown> = {};
    if (flags.isRead !== undefined) patch.isRead = flags.isRead;
    if (flags.isStarred !== undefined) {
      patch.flag = { flagStatus: flags.isStarred ? "flagged" : "notFlagged" };
    }

    if (Object.keys(patch).length > 0) {
      for (const id of providerMessageIds) {
        await this.fetchImpl(
          `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(id)}`,
          {
            method: "PATCH",
            headers: {
              Authorization: `Bearer ${tokenState.creds.accessToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify(patch)
          }
        );
      }
    }

    if (flags.isArchived === true) {
      for (const id of providerMessageIds) {
        await this.fetchImpl(
          `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(id)}/move`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${tokenState.creds.accessToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ destinationId: "archive" })
          }
        );
      }
    }

    return tokenState.refreshed ? tokenState.creds : null;
  }

  private async freshOrThrow(rawCreds: ProviderCredentials) {
    if (rawCreds.provider !== "outlook") throw new Error("Invalid credential type for MsGraphAdapter.");
    const state = await this.ensureFreshCredentials(rawCreds);
    if (state.needsReauth) throw new Error("Outlook needs you to reconnect this account.");
    return state;
  }

  async send(rawCreds: ProviderCredentials, msg: OutgoingMessage): Promise<ProviderCredentials | null> {
    const state = await this.freshOrThrow(rawCreds);
    const recipients = (list: string[]) => list.map((address) => ({ emailAddress: { address } }));
    const [url, body] = msg.reply
      ? [
          `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(msg.reply.providerMessageId)}/reply`,
          { message: { toRecipients: recipients(msg.to), ccRecipients: recipients(msg.cc) }, comment: msg.body }
        ]
      : [
          "https://graph.microsoft.com/v1.0/me/sendMail",
          {
            message: {
              subject: msg.subject,
              body: { contentType: "Text", content: msg.body },
              toRecipients: recipients(msg.to),
              ccRecipients: recipients(msg.cc)
            }
          }
        ];
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${state.creds.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    // accounts connected before Mail.Send was requested get 403 until they reconnect
    if (res.status === 403) throw new Error("Reconnect this Outlook account to allow sending.");
    if (!res.ok) throw new Error(`Outlook did not send the email (${res.status}).`);
    return state.refreshed ? state.creds : null;
  }

  async trash(rawCreds: ProviderCredentials, providerMessageIds: string[]): Promise<ProviderCredentials | null> {
    const state = await this.freshOrThrow(rawCreds);
    for (const id of providerMessageIds) {
      const res = await this.fetchImpl(`https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(id)}/move`, {
        method: "POST",
        headers: { Authorization: `Bearer ${state.creds.accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ destinationId: "deleteditems" })
      });
      if (!res.ok && res.status !== 404) throw new Error(`Outlook did not move the email to Deleted Items (${res.status}).`);
    }
    return state.refreshed ? state.creds : null;
  }

  async downloadAttachment(
    rawCreds: ProviderCredentials,
    providerMessageId: string,
    providerAttachmentId: string
  ): Promise<{ data: Buffer; updatedCredentials?: ProviderCredentials }> {
    if (rawCreds.provider !== "outlook") {
      throw new Error("Invalid credential type for MsGraphAdapter.");
    }
    const tokenState = await this.ensureFreshCredentials(rawCreds);
    if (tokenState.needsReauth) {
      throw new Error("Microsoft account requires reauthorization.");
    }

    const res = await this.fetchImpl(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(providerMessageId)}/attachments/${encodeURIComponent(providerAttachmentId)}/$value`,
      { headers: { Authorization: `Bearer ${tokenState.creds.accessToken}` } }
    );
    if (!res.ok) {
      throw new Error(`Microsoft attachment download failed (${res.status})`);
    }
    const arrayBuffer = await res.arrayBuffer();
    return {
      data: Buffer.from(arrayBuffer),
      ...(tokenState.refreshed ? { updatedCredentials: tokenState.creds } : {})
    };
  }
}
