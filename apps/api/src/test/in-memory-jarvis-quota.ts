import { randomUUID } from "node:crypto";
import { pacificDay, refusal, type QuotaLimits, type QuotaPriority, type QuotaStore } from "../modules/jarvis/quota.js";

export class InMemoryQuotaStore implements QuotaStore {
  events: Array<{ id: string; route: string; day: string; at: Date; tokens: number; priority: QuotaPriority; outcome: string | null }> = [];
  blocks = new Map<string, Date>();
  down = false;
  async reserve(route: string, input: { at: Date; tokens: number; priority: QuotaPriority; limits: QuotaLimits }) {
    if (this.down) throw new Error("connection refused");
    const mine = this.events.filter((e) => e.route === route);
    const recent = mine.filter((e) => e.at.getTime() > input.at.getTime() - 60_000);
    const reason = refusal(
      { today: mine.filter((e) => e.day === pacificDay(input.at)).length, lastMinute: recent.length, tokensLastMinute: recent.reduce((t, e) => t + e.tokens, 0), blockedUntil: this.blocks.get(route) ?? null },
      input
    );
    if (reason) return { ok: false as const, reason };
    const id = randomUUID();
    this.events.push({ id, route, day: pacificDay(input.at), at: input.at, tokens: input.tokens, priority: input.priority, outcome: null });
    return { ok: true as const, id };
  }
  async settle(id: string, outcome: string) {
    this.events.find((e) => e.id === id)!.outcome = outcome;
  }
  async block(route: string, until: Date) {
    this.blocks.set(route, until);
  }
  async usage(route: string, at: Date) {
    const mine = this.events.filter((e) => e.route === route);
    return { day: pacificDay(at), today: mine.filter((e) => e.day === pacificDay(at)).length, lastMinute: mine.filter((e) => e.at.getTime() > at.getTime() - 60_000).length, blockedUntil: this.blocks.get(route) ?? null };
  }
}
