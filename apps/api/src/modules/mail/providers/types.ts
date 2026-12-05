import type { EmailProvider } from "@nexus/shared-types";
import type { EmailAccountRecord } from "../mail.repository.js";

export interface GmailOAuthCredentials {
  provider: "gmail";
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
}

export interface MsGraphOAuthCredentials {
  provider: "outlook";
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
}

export interface ImapCredentials {
  provider: "imap";
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
}

export type ProviderCredentials =
  | GmailOAuthCredentials
  | MsGraphOAuthCredentials
  | ImapCredentials;

export interface SyncedAttachment {
  providerAttachmentId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface SyncedMessage {
  providerThreadId: string;
  providerMessageId: string;
  fromAddr: string;
  toAddrs: string[];
  ccAddrs: string[];
  subject: string;
  bodyText: string;
  bodyHtml: string | null;
  receivedAt: Date;
  isRead: boolean;
  isStarred: boolean;
  isArchived: boolean;
  attachments: SyncedAttachment[];
  /** the raw List-Unsubscribe header, when the provider gives headers */
  listUnsubscribe?: string | null;
}

export interface ProviderSyncResult {
  messages: SyncedMessage[];
  nextCursor: string | null;
  updatedCredentials?: ProviderCredentials;
  needsReauth?: boolean;
  errorMessage?: string;
}

export interface DownloadedAttachment {
  filename: string;
  mimeType: string;
  data: Buffer;
}

export interface OutgoingMessage {
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  /** set when replying: the provider ids of the thread and of the message answered */
  reply?: { providerThreadId: string; providerMessageId: string };
}

export interface MailProviderAdapter {
  /** Sends as the account. Optional: IMAP accounts are read-only in Nexus. */
  send?(credentials: ProviderCredentials, message: OutgoingMessage): Promise<ProviderCredentials | null>;
  /** Moves messages to the provider's trash (recoverable there), never a permanent delete. */
  trash?(credentials: ProviderCredentials, providerMessageIds: string[]): Promise<ProviderCredentials | null>;
  readonly provider: EmailProvider;
  sync(account: EmailAccountRecord, credentials: ProviderCredentials): Promise<ProviderSyncResult>;
  updateFlags(
    credentials: ProviderCredentials,
    providerMessageIds: string[],
    flags: { isRead?: boolean; isStarred?: boolean; isArchived?: boolean }
  ): Promise<ProviderCredentials | null>;
  downloadAttachment(
    credentials: ProviderCredentials,
    providerMessageId: string,
    providerAttachmentId: string
  ): Promise<{ data: Buffer; updatedCredentials?: ProviderCredentials }>;
}
