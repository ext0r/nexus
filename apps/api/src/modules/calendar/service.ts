import type { AppConfig } from "../../config/env.js";
import { decryptSecret, encryptSecret } from "../../crypto/encryption.js";
import { type EventFields, GoogleCalendarClient, GoogleCalendarError, type GoogleCredentials, refreshCalendarToken } from "./google.js";
import type { CalendarAccountRecord, CalendarEventRecord, CalendarStore } from "./store.js";

const LEASE_MS = 2 * 60_000;

export type SyncOutcome = "no_account" | "busy" | "synced" | "failed";

/**
 * The owner's calendar. Nexus's copy on the server is the source of truth: every change is saved there first, so the
 * calendar keeps working when Google is unreachable, and changes go to Google on the next sync.
 */
export class CalendarService {
  constructor(
    private readonly config: AppConfig,
    private readonly store: CalendarStore,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date()
  ) {}

  list(userId: string, from: Date, to: Date): Promise<CalendarEventRecord[]> {
    return this.store.listEvents(userId, from, to);
  }

  async create(userId: string, f: EventFields): Promise<CalendarEventRecord> {
    const account = await this.store.getAccount(userId);
    return this.store.createEvent(userId, account?.id ?? null, f, account ? "pending_create" : "local");
  }

  async update(userId: string, id: string, f: EventFields): Promise<CalendarEventRecord | null> {
    const e = await this.store.getEvent(id, userId);
    if (!e || e.syncState === "pending_delete") return null;
    const syncState = e.syncState === "synced" ? "pending_update" : e.syncState; // a not-yet-created one stays a create
    await this.store.updateEvent(id, { ...f, syncState });
    return this.store.getEvent(id, userId);
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const e = await this.store.getEvent(id, userId);
    if (!e) return false;
    if (e.externalId && e.accountId) await this.store.updateEvent(id, { syncState: "pending_delete" });
    else await this.store.deleteEvent(id); // never reached Google
    return true;
  }

  private credentials(a: CalendarAccountRecord): GoogleCredentials {
    return JSON.parse(decryptSecret(a.credentialsEnc, this.config.NEXUS_ENCRYPTION_KEY)) as GoogleCredentials;
  }

  async saveGoogle(userId: string, emailAddress: string, credentials: GoogleCredentials): Promise<void> {
    await this.store.saveAccount(userId, emailAddress, encryptSecret(JSON.stringify(credentials), this.config.NEXUS_ENCRYPTION_KEY, this.config.NEXUS_ENCRYPTION_KEY_VERSION));
  }

  /** Pushes the owner's changes, then pulls Google's. Never throws: the outcome and error are kept on the account. */
  async sync(userId: string): Promise<SyncOutcome> {
    const account = await this.store.getAccount(userId);
    if (!account) return "no_account";
    const now = this.now();
    if (!(await this.store.claimSync(account.id, now, LEASE_MS))) return "busy";
    try {
      let creds = this.credentials(account);
      if (creds.expiresAt - now.getTime() < 60_000) {
        creds = await refreshCalendarToken(this.config, creds, this.fetchImpl);
        await this.store.updateAccount(account.id, { credentialsEnc: encryptSecret(JSON.stringify(creds), this.config.NEXUS_ENCRYPTION_KEY, this.config.NEXUS_ENCRYPTION_KEY_VERSION) });
      }
      const google = new GoogleCalendarClient(creds.accessToken, this.fetchImpl);
      // a full sync replaces the synced copies; done before pushing so pushed events keep their ids
      if (!account.syncToken) await this.store.clearSynced(account.id);

      for (const e of await this.store.pendingEvents(account.id)) {
        if (e.syncState === "pending_create") await this.store.updateEvent(e.id, { externalId: await google.insert(e), syncState: "synced" });
        else if (e.syncState === "pending_update" && e.externalId) {
          try {
            await google.patch(e.externalId, e);
            await this.store.updateEvent(e.id, { syncState: "synced" });
          } catch (err) {
            if (!(err instanceof GoogleCalendarError && (err.status === 404 || err.status === 410))) throw err;
            // deleted in Google while the owner edited it in Nexus: the owner's edit wins
            await this.store.updateEvent(e.id, { externalId: await google.insert(e), syncState: "synced" });
          }
        } else if (e.syncState === "pending_delete") {
          if (e.externalId) await google.remove(e.externalId);
          await this.store.deleteEvent(e.id);
        }
      }

      let pulled;
      try {
        pulled = await google.changes(account.syncToken, now);
      } catch (err) {
        if (!(err instanceof GoogleCalendarError && err.status === 410)) throw err;
        await this.store.clearSynced(account.id); // the sync token expired: start over
        pulled = await google.changes(null, now);
      }
      for (const e of pulled.events) await this.store.applyRemote(userId, account.id, e);
      await this.store.updateAccount(account.id, { syncToken: pulled.nextSyncToken, status: "active", lastError: null, lastSyncedAt: now });
      return "synced";
    } catch (err) {
      const signInAgain = err instanceof GoogleCalendarError && err.signInAgain;
      await this.store.updateAccount(account.id, {
        status: "error",
        lastError: signInAgain ? "Google needs you to sign in again." : err instanceof Error ? err.message.slice(0, 300) : "Sync failed."
      });
      return "failed";
    } finally {
      await this.store.releaseSync(account.id);
    }
  }
}
