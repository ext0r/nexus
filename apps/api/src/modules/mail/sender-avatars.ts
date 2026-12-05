import { createHash } from "node:crypto";
import { sniffImage } from "../../routes/profile.routes.js";

export interface SenderAvatar {
  mime: string;
  data: string;
}

type Fetcher = (url: string, init: { signal: AbortSignal }) => Promise<{ status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 2000;
const MAX_BYTES = 128 * 1024;

/**
 * Sender pictures from Gravatar, only for senders who have one (d=404 means "none").
 * Gravatar sees a SHA-256 of the address and the server's IP, never the owner's.
 * Results, including "no picture", are cached in memory for a week so each sender is asked once.
 */
export class SenderAvatarCache {
  private readonly cache = new Map<string, { avatar: SenderAvatar | null; at: number }>();

  constructor(private readonly fetchImpl: Fetcher = fetch as unknown as Fetcher) {}

  static hash(email: string): string {
    return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
  }

  /**
   * Looks up at most `budget` uncached senders per call. `pending` lists the ones not answered yet
   * (over budget or a network failure); every other asked sender without a picture has none.
   */
  async lookup(emails: string[], budget = 10): Promise<{ avatars: Record<string, SenderAvatar>; pending: string[] }> {
    const out: Record<string, SenderAvatar> = {};
    const missing: string[] = [];
    const pending: string[] = [];
    for (const email of new Set(emails.map((e) => e.trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)))) {
      const hit = this.cache.get(email);
      if (hit && Date.now() - hit.at < TTL_MS) {
        if (hit.avatar) out[email] = hit.avatar;
      } else if (missing.length < budget) {
        missing.push(email);
      } else {
        pending.push(email);
      }
    }
    await Promise.all(
      missing.map(async (email) => {
        const avatar = await this.fetchOne(email);
        if (avatar === undefined) { pending.push(email); return; } // network trouble: try again next time
        this.remember(email, avatar);
        if (avatar) out[email] = avatar;
      })
    );
    return { avatars: out, pending };
  }

  private async fetchOne(email: string): Promise<SenderAvatar | null | undefined> {
    const signal = AbortSignal.timeout(4000);
    try {
      const res = await this.fetchImpl(`https://gravatar.com/avatar/${SenderAvatarCache.hash(email)}?s=96&d=404`, { signal });
      if (res.status === 404) return null;
      if (res.status !== 200) return undefined;
      const bytes = Buffer.from(await res.arrayBuffer());
      const mime = bytes.length <= MAX_BYTES ? sniffImage(bytes) : null;
      return mime ? { mime, data: bytes.toString("base64") } : null;
    } catch {
      return undefined;
    }
  }

  private remember(email: string, avatar: SenderAvatar | null): void {
    if (this.cache.size >= MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(email, { avatar, at: Date.now() });
  }
}
