import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { NexusDb } from "../../db/client.js";
import { jarvisQuotaBlocks, jarvisQuotaEvents } from "../../db/schema.js";

/**
 * Request quota for a rate-limited route (Gemini free tier). Every attempt reserves a slot in Postgres before it is
 * sent, so the API and every worker share one count, and a restart forgets nothing.
 */
export interface QuotaLimits {
  perDay: number;
  perMinute: number;
  tokensPerMinute: number;
  /** share of perDay that only interactive requests may use (0.2 = background stops at 80%) */
  interactiveReserve: number;
}
export type QuotaPriority = "interactive" | "background";
export type Reservation = { ok: true; id: string } | { ok: false; reason: string };

export interface QuotaStore {
  /** atomically checks the caps and records the attempt; refused requests are not recorded */
  reserve(route: string, input: { at: Date; tokens: number; priority: QuotaPriority; limits: QuotaLimits }): Promise<Reservation>;
  /** what happened to a reserved attempt (ok, or the error kind) */
  settle(id: string, outcome: string): Promise<void>;
  /** no requests to this route until then (from Google's own 429) */
  block(route: string, until: Date, reason: string): Promise<void>;
  usage(route: string, at: Date): Promise<{ day: string; today: number; lastMinute: number; blockedUntil: Date | null }>;
}

const PT = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
const ptParts = (t: number) => Object.fromEntries(PT.formatToParts(new Date(t)).map((p) => [p.type, p.value]));

/** Google resets daily quota at midnight Pacific time: the PT calendar day an instant falls in. */
export function pacificDay(at: Date): string {
  const p = ptParts(at.getTime());
  return `${p.year}-${p.month}-${p.day}`;
}

/** The instant of the next midnight in Los Angeles (PST is UTC-8, PDT UTC-7). */
export function nextPacificMidnight(at: Date): Date {
  const p = ptParts(at.getTime());
  const nextDay = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day) + 1);
  for (const offset of [7, 8]) {
    const t = nextDay + offset * 3_600_000;
    const q = ptParts(t);
    if (q.hour === "00" && `${q.year}-${q.month}-${q.day}` === new Date(nextDay).toISOString().slice(0, 10)) return new Date(t);
  }
  throw new Error("could not find the next Pacific midnight");
}

/** Rough input size for the tokens-per-minute cap: ~4 characters per token, images counted as 1,000. */
export function estimateTokens(body: unknown): number {
  const text = JSON.stringify(body);
  const images = (text.match(/data:image\//g) ?? []).length;
  return Math.ceil(text.replace(/data:image\/[^"]+/g, "").length / 4) + images * 1000;
}

/** The checks every store applies; kept in one place so the in-memory and Postgres stores agree. */
export function refusal(
  state: { today: number; lastMinute: number; tokensLastMinute: number; blockedUntil: Date | null },
  input: { at: Date; tokens: number; priority: QuotaPriority; limits: QuotaLimits }
): string | null {
  const { limits } = input;
  if (state.blockedUntil && state.blockedUntil > input.at) return `blocked by the provider until ${state.blockedUntil.toISOString()}`;
  const dayCap = input.priority === "background" ? Math.floor(limits.perDay * (1 - limits.interactiveReserve)) : limits.perDay;
  if (state.today >= dayCap) {
    return input.priority === "background" && state.today < limits.perDay
      ? `daily cap: ${state.today} of ${limits.perDay} used; the rest is kept for interactive requests`
      : `daily cap of ${limits.perDay} reached; resets at midnight Pacific`;
  }
  if (state.lastMinute >= limits.perMinute) return `per-minute cap of ${limits.perMinute} reached`;
  if (state.tokensLastMinute + input.tokens > limits.tokensPerMinute) return `input-tokens-per-minute cap of ${limits.tokensPerMinute} would be exceeded`;
  return null;
}

export class DrizzleQuotaStore implements QuotaStore {
  constructor(private readonly db: NexusDb) {}

  async reserve(route: string, input: { at: Date; tokens: number; priority: QuotaPriority; limits: QuotaLimits }): Promise<Reservation> {
    const day = pacificDay(input.at);
    return this.db.transaction(async (tx) => {
      // one reservation per route at a time, across every process
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"jarvis_quota:" + route}))`);
      const minuteAgo = new Date(input.at.getTime() - 60_000);
      const [counts] = await tx
        .select({
          today: sql<number>`count(*) filter (where ${jarvisQuotaEvents.day} = ${day})::int`,
          lastMinute: sql<number>`count(*) filter (where ${jarvisQuotaEvents.at} > ${minuteAgo})::int`,
          tokensLastMinute: sql<number>`coalesce(sum(${jarvisQuotaEvents.tokens}) filter (where ${jarvisQuotaEvents.at} > ${minuteAgo}), 0)::int`
        })
        .from(jarvisQuotaEvents)
        .where(and(eq(jarvisQuotaEvents.route, route), gt(jarvisQuotaEvents.at, new Date(input.at.getTime() - 2 * 86_400_000))));
      const [block] = await tx.select().from(jarvisQuotaBlocks).where(eq(jarvisQuotaBlocks.route, route));
      const reason = refusal({ today: counts?.today ?? 0, lastMinute: counts?.lastMinute ?? 0, tokensLastMinute: counts?.tokensLastMinute ?? 0, blockedUntil: block?.blockedUntil ?? null }, input);
      if (reason) return { ok: false as const, reason };
      const [row] = await tx.insert(jarvisQuotaEvents).values({ route, day, at: input.at, tokens: input.tokens, priority: input.priority }).returning({ id: jarvisQuotaEvents.id });
      await tx.delete(jarvisQuotaEvents).where(and(eq(jarvisQuotaEvents.route, route), lt(jarvisQuotaEvents.at, new Date(input.at.getTime() - 30 * 86_400_000))));
      return { ok: true as const, id: row!.id };
    });
  }

  async settle(id: string, outcome: string): Promise<void> {
    await this.db.update(jarvisQuotaEvents).set({ outcome }).where(eq(jarvisQuotaEvents.id, id));
  }

  async block(route: string, until: Date, reason: string): Promise<void> {
    await this.db
      .insert(jarvisQuotaBlocks)
      .values({ route, blockedUntil: until, reason })
      .onConflictDoUpdate({ target: jarvisQuotaBlocks.route, set: { blockedUntil: sql`greatest(${jarvisQuotaBlocks.blockedUntil}, ${until})`, reason } });
  }

  async usage(route: string, at: Date) {
    const day = pacificDay(at);
    const [c] = await this.db
      .select({
        today: sql<number>`count(*) filter (where ${jarvisQuotaEvents.day} = ${day})::int`,
        lastMinute: sql<number>`count(*) filter (where ${jarvisQuotaEvents.at} > ${new Date(at.getTime() - 60_000)})::int`
      })
      .from(jarvisQuotaEvents)
      .where(eq(jarvisQuotaEvents.route, route));
    const [block] = await this.db.select().from(jarvisQuotaBlocks).where(eq(jarvisQuotaBlocks.route, route));
    return { day, today: c?.today ?? 0, lastMinute: c?.lastMinute ?? 0, blockedUntil: block && block.blockedUntil > at ? block.blockedUntil : null };
  }
}
