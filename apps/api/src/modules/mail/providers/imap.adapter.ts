import { ImapFlow } from "imapflow";
import { simpleParser, type AddressObject } from "mailparser";
import type { EmailAccountRecord } from "../mail.repository.js";
import type {
  ImapCredentials,
  MailProviderAdapter,
  ProviderCredentials,
  ProviderSyncResult,
  SyncedMessage
} from "./types.js";

function flattenAddresses(addrObj: AddressObject | AddressObject[] | undefined): string[] {
  if (!addrObj) return [];
  const list = Array.isArray(addrObj) ? addrObj : [addrObj];
  const out: string[] = [];
  for (const item of list) {
    for (const entry of item.value) {
      if (entry.address) out.push(entry.address);
    }
  }
  return out;
}

function parseCursor(cursor: string | null): { uidValidity: string; lastUid: number } | null {
  if (!cursor) return null;
  const [uidValidity, lastUidStr] = cursor.split(":");
  const lastUid = Number(lastUidStr);
  if (!uidValidity || !Number.isInteger(lastUid) || lastUid < 0) {
    return null;
  }
  return { uidValidity, lastUid };
}

export class ImapAdapter implements MailProviderAdapter {
  readonly provider = "imap" as const;

  private createClient(creds: ImapCredentials): ImapFlow {
    return new ImapFlow({
      host: creds.host,
      port: creds.port,
      secure: creds.secure,
      auth: {
        user: creds.username,
        pass: creds.password
      },
      logger: false
    });
  }

  async sync(account: EmailAccountRecord, rawCreds: ProviderCredentials): Promise<ProviderSyncResult> {
    if (rawCreds.provider !== "imap") {
      throw new Error("Invalid credential type for ImapAdapter.");
    }

    const client = this.createClient(rawCreds);
    const messages: SyncedMessage[] = [];
    let nextCursor = account.syncCursor;

    await client.connect();
    try {
      const lock = await client.getMailboxLock("INBOX");
      try {
        const mailbox = client.mailbox;
        if (!mailbox) {
          return { messages: [], nextCursor };
        }
        const uidValidity = mailbox.uidValidity.toString();
        const prev = parseCursor(account.syncCursor);
        const startUid =
          prev && prev.uidValidity === uidValidity
            ? prev.lastUid + 1
            : Math.max(1, mailbox.uidNext - 25);

        if (startUid >= mailbox.uidNext) {
          return { messages: [], nextCursor: `${uidValidity}:${mailbox.uidNext - 1}` };
        }

        let maxUid = prev?.uidValidity === uidValidity ? prev.lastUid : 0;
        for await (const msg of client.fetch(`${startUid}:*`, {
          uid: true,
          flags: true,
          source: true
        }, { uid: true })) {
          if (msg.uid > maxUid) maxUid = msg.uid;
          if (!msg.source) continue;

          const parsed = await simpleParser(msg.source);
          const messageId = parsed.messageId ?? `uid-${uidValidity}-${msg.uid}`;
          const threadId = parsed.inReplyTo ?? (Array.isArray(parsed.references) ? parsed.references[0] : parsed.references) ?? messageId;

          messages.push({
            providerThreadId: threadId,
            providerMessageId: String(msg.uid),
            fromAddr: flattenAddresses(parsed.from)[0] ?? "",
            toAddrs: flattenAddresses(parsed.to),
            ccAddrs: flattenAddresses(parsed.cc),
            subject: parsed.subject ?? "(No subject)",
            bodyText: parsed.text ?? "",
            bodyHtml: typeof parsed.html === "string" ? parsed.html : null,
            receivedAt: parsed.date ?? new Date(),
            isRead: msg.flags?.has("\\Seen") ?? false,
            isStarred: msg.flags?.has("\\Flagged") ?? false,
            isArchived: false,
            listUnsubscribe: parsed.headerLines?.find((h) => h.key === "list-unsubscribe")?.line.replace(/^[^:]*:\s*/, "") ?? null,
            attachments: parsed.attachments.map((att, index) => ({
              providerAttachmentId: String(index),
              filename: att.filename ?? `attachment-${index}`,
              mimeType: att.contentType ?? "application/octet-stream",
              sizeBytes: att.size ?? att.content.length
            }))
          });
        }

        nextCursor = `${uidValidity}:${maxUid}`;
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => undefined);
    }

    return {
      messages,
      nextCursor
    };
  }

  async updateFlags(
    rawCreds: ProviderCredentials,
    providerMessageIds: string[],
    flags: { isRead?: boolean; isStarred?: boolean; isArchived?: boolean }
  ): Promise<ProviderCredentials | null> {
    if (rawCreds.provider !== "imap" || providerMessageIds.length === 0) {
      return null;
    }

    const uidList = providerMessageIds
      .map((id) => Number(id))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (uidList.length === 0) {
      return null;
    }

    const client = this.createClient(rawCreds);
    await client.connect();
    try {
      const lock = await client.getMailboxLock("INBOX");
      try {
        const range = uidList.join(",");
        if (flags.isRead === true) {
          await client.messageFlagsAdd(range, ["\\Seen"], { uid: true });
        } else if (flags.isRead === false) {
          await client.messageFlagsRemove(range, ["\\Seen"], { uid: true });
        }
        if (flags.isStarred === true) {
          await client.messageFlagsAdd(range, ["\\Flagged"], { uid: true });
        } else if (flags.isStarred === false) {
          await client.messageFlagsRemove(range, ["\\Flagged"], { uid: true });
        }
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => undefined);
    }
    return null;
  }

  async downloadAttachment(
    rawCreds: ProviderCredentials,
    providerMessageId: string,
    providerAttachmentId: string
  ): Promise<{ data: Buffer; updatedCredentials?: ProviderCredentials }> {
    if (rawCreds.provider !== "imap") {
      throw new Error("Invalid credential type for ImapAdapter.");
    }
    const uid = Number(providerMessageId);
    const attIndex = Number(providerAttachmentId);
    if (!Number.isInteger(uid) || !Number.isInteger(attIndex) || attIndex < 0) {
      throw new Error("Invalid IMAP attachment reference.");
    }

    const client = this.createClient(rawCreds);
    await client.connect();
    try {
      const lock = await client.getMailboxLock("INBOX");
      try {
        const fetched = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!fetched || !fetched.source) {
          throw new Error("Message source not found on IMAP server.");
        }
        const parsed = await simpleParser(fetched.source);
        const att = parsed.attachments[attIndex];
        if (!att) {
          throw new Error("Attachment index not found in IMAP message.");
        }
        return { data: att.content };
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => undefined);
    }
  }
}
