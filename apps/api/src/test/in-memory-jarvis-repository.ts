import { randomUUID } from "node:crypto";
import type { JarvisConversation, JarvisMessage, JarvisRepository } from "../modules/jarvis/conversations.js";
import type { ModelAttempt } from "../modules/jarvis/gateway.js";

export class InMemoryJarvisRepository implements JarvisRepository {
  conversations: JarvisConversation[] = [];
  messages: JarvisMessage[] = [];
  modelCalls: Array<ModelAttempt & { userId: string; conversationId: string | null; purpose: string }> = [];
  private tick = 0;
  // strictly increasing times, so ordering is stable inside one test
  private stamp = () => new Date(Date.UTC(2026, 11, 8) + this.tick++);

  async createConversation(userId: string, title: string) {
    const at = this.stamp();
    const row = { id: randomUUID(), userId, title, createdAt: at, updatedAt: at };
    this.conversations.push(row);
    return row;
  }

  async getConversation(id: string, userId: string) {
    return this.conversations.find((c) => c.id === id && c.userId === userId) ?? null;
  }

  async listConversations(userId: string, limit: number) {
    return this.conversations.filter((c) => c.userId === userId).sort((a, b) => +b.updatedAt - +a.updatedAt).slice(0, limit);
  }

  async addMessage(input: Omit<JarvisMessage, "id" | "createdAt">) {
    const row = { ...input, id: randomUUID(), createdAt: this.stamp() };
    this.messages.push(row);
    const c = this.conversations.find((x) => x.id === input.conversationId && x.userId === input.userId);
    if (c) c.updatedAt = row.createdAt;
    return row;
  }

  async recentMessages(conversationId: string, userId: string, limit: number) {
    return this.messages.filter((m) => m.conversationId === conversationId && m.userId === userId).slice(-limit);
  }

  async recordModelCalls(userId: string, conversationId: string | null, purpose: string, attempts: ModelAttempt[]) {
    this.modelCalls.push(...attempts.map((a) => ({ ...a, userId, conversationId, purpose })));
  }
}
