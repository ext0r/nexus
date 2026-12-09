import { randomUUID } from "node:crypto";
import type { JarvisConversation, JarvisMessage } from "../modules/jarvis/conversations.js";
import type { DreamState, DreamStore, MemoryProposal, ProposalState } from "../modules/jarvis/dreaming.js";

/** Same rules as DrizzleDreamStore; messages and conversations come from the in-memory chat repository. */
export class InMemoryDreamStore implements DreamStore {
  states = new Map<string, DreamState & { claimedUntil: Date | null }>();
  proposals: MemoryProposal[] = [];
  private tick = 0;
  constructor(private readonly chat: () => { messages: JarvisMessage[]; conversations: JarvisConversation[] }, private readonly clock: () => Date = () => new Date()) {}

  private out = (s: DreamState & { claimedUntil: Date | null }): DreamState => {
    const { claimedUntil: _c, ...rest } = s;
    return { ...rest };
  };

  async getState(userId: string) {
    const s = this.states.get(userId);
    return s ? this.out(s) : null;
  }
  async setEnabled(userId: string, enabled: boolean) {
    const s = this.states.get(userId) ?? { userId, enabled: false, watermark: null, day: null, runsToday: 0, lastRunAt: null, claimedUntil: null };
    s.enabled = enabled;
    if (enabled && !s.watermark) s.watermark = this.clock();
    this.states.set(userId, s);
    return this.out(s);
  }
  async claim(userId: string, now: Date, day: string, cap: number, claimMs: number) {
    const s = this.states.get(userId);
    if (!s?.enabled || (s.claimedUntil && s.claimedUntil >= now) || (s.day === day && s.runsToday >= cap)) return null;
    s.claimedUntil = new Date(now.getTime() + claimMs);
    return this.out(s);
  }
  async finish(userId: string, now: Date, day: string, counted: boolean, watermark: Date | null) {
    const s = this.states.get(userId)!;
    s.claimedUntil = null;
    if (counted) {
      s.runsToday = s.day === day ? s.runsToday + 1 : 1;
      s.day = day;
      s.lastRunAt = now;
    }
    if (watermark) s.watermark = watermark;
  }
  async dueUsers(now: Date) {
    return [...this.states.values()]
      .filter((s) => s.enabled && !(s.claimedUntil && s.claimedUntil >= now))
      .filter((s) => this.chat().messages.some((m) => m.userId === s.userId && m.role === "user" && (!s.watermark || m.createdAt > s.watermark)))
      .map((s) => s.userId);
  }
  async ownerMessagesSince(userId: string, after: Date | null, limit: number) {
    const { messages, conversations } = this.chat();
    return messages
      .filter((m) => m.userId === userId && m.role === "user" && (!after || m.createdAt > after) && conversations.some((c) => c.id === m.conversationId && c.userId === userId))
      .sort((a, b) => +a.createdAt - +b.createdAt)
      .slice(0, limit)
      .map((m) => ({ conversationId: m.conversationId, content: m.content, createdAt: m.createdAt }));
  }
  async addProposal(p: Omit<MemoryProposal, "id" | "state" | "createdAt" | "decidedAt">) {
    // a moment after anything stored so far, like now() in Postgres
    const row: MemoryProposal = { ...structuredClone(p), id: randomUUID(), state: "pending", createdAt: new Date(Date.UTC(2026, 11, 9) + this.tick++ * 1000), decidedAt: null };
    this.proposals.push(row);
    return structuredClone(row);
  }
  async listProposals(userId: string, state: ProposalState | null, limit: number) {
    return this.proposals.filter((p) => p.userId === userId && (!state || p.state === state)).reverse().slice(0, limit).map((p) => structuredClone(p));
  }
  async getProposal(id: string, userId: string) {
    const p = this.proposals.find((x) => x.id === id && x.userId === userId);
    return p ? structuredClone(p) : null;
  }
  async decide(id: string, userId: string, state: Exclude<ProposalState, "pending">, at: Date) {
    const p = this.proposals.find((x) => x.id === id && x.userId === userId && x.state === "pending");
    if (!p) return false;
    p.state = state;
    p.decidedAt = at;
    return true;
  }
}
