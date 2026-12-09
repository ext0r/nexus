import { randomUUID } from "node:crypto";
import type { ModelAttempt } from "../modules/jarvis/gateway.js";
import { EMBEDDING_DIMS, EmbeddingError, MAX_VECTOR_DISTANCE, normalize, type Embedder, type HistoryHit, type MemoryRecord, type MemoryStore, type NewMemory } from "../modules/jarvis/memory.js";

type Stored = MemoryRecord & { normalized: string; embedding: number[] | null };

export class InMemoryMemoryStore implements MemoryStore {
  rows: Stored[] = [];
  private tick = 0;
  constructor(private readonly messages: () => Array<{ userId: string; conversationId: string; role: "user" | "assistant"; content: string; createdAt: Date }> = () => []) {}

  private stamp = () => new Date(Date.UTC(2026, 11, 8) + this.tick++ * 1000);
  private out = (r: Stored): MemoryRecord => {
    const { normalized: _n, embedding: _e, ...m } = r;
    return structuredClone(m);
  };

  async findActive(userId: string, normalized: string) {
    const r = this.rows.find((x) => x.userId === userId && x.normalized === normalized && !x.supersededBy);
    return r ? this.out(r) : null;
  }
  async get(id: string, userId: string) {
    const r = this.rows.find((x) => x.id === id && x.userId === userId);
    return r ? this.out(r) : null;
  }
  async insert(row: NewMemory) {
    if (this.rows.some((x) => x.userId === row.userId && x.normalized === row.normalized && !x.supersededBy)) throw new Error("duplicate active memory"); // the partial unique index
    const at = this.stamp();
    const r: Stored = { ...structuredClone(row), id: randomUUID(), supersededBy: null, createdAt: at, updatedAt: at, lastRecalledAt: null };
    this.rows.push(r);
    return this.out(r);
  }
  async supersede(oldId: string, row: NewMemory) {
    const created = await this.insert(row);
    const old = this.rows.find((x) => x.id === oldId && x.userId === row.userId)!;
    old.supersededBy = created.id;
    return created;
  }
  async update(id: string, userId: string, patch: Partial<Pick<MemoryRecord, "status" | "confidence">>) {
    const r = this.rows.find((x) => x.id === id && x.userId === userId);
    if (!r) return null;
    Object.assign(r, patch, { updatedAt: this.stamp() });
    return this.out(r);
  }
  async deleteChain(id: string, userId: string) {
    const ids = new Set([id, ...(await this.previousVersions(id, userId)).map((m) => m.id)]);
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => !(r.userId === userId && ids.has(r.id)));
    return before - this.rows.length;
  }
  async list(userId: string, limit: number) {
    return this.rows.filter((r) => r.userId === userId && !r.supersededBy).sort((a, b) => +b.updatedAt - +a.updatedAt).slice(0, limit).map(this.out);
  }
  async previousVersions(id: string, userId: string) {
    const out: Stored[] = [];
    let frontier = [id];
    while (frontier.length) {
      const rows = this.rows.filter((x) => x.userId === userId && x.supersededBy !== null && frontier.includes(x.supersededBy));
      out.push(...rows);
      frontier = rows.map((r) => r.id);
    }
    return out.sort((a, b) => +b.updatedAt - +a.updatedAt).map(this.out);
  }
  async markSuperseded(ids: string[], byId: string, userId: string) {
    for (const r of this.rows) if (r.userId === userId && ids.includes(r.id) && !r.supersededBy) Object.assign(r, { supersededBy: byId, updatedAt: this.stamp() });
  }
  async keywordCandidates(userId: string, words: string[], limit: number) {
    // like the tsquery `w1:* | w2:*`: any word that starts a content word counts
    const hits = (text: string) => {
      const tokens = normalize(text).split(" ");
      return words.filter((w) => tokens.some((t) => t.startsWith(w) || t.startsWith(w.replace(/s$/, "")))).length;
    };
    return this.rows
      .filter((r) => r.userId === userId && !r.supersededBy && hits(r.content) > 0)
      .sort((a, b) => hits(b.content) - hits(a.content))
      .slice(0, limit)
      .map(this.out);
  }
  async vectorCandidates(userId: string, embedding: number[], model: string, limit: number) {
    return this.rows
      .filter((r) => r.userId === userId && !r.supersededBy && r.embeddingModel === model && r.embedding)
      .map((r) => ({ r, d: 1 - cosine(r.embedding!, embedding) }))
      .filter((x) => x.d < MAX_VECTOR_DISTANCE)
      .sort((a, b) => a.d - b.d)
      .slice(0, limit)
      .map((x) => this.out(x.r));
  }
  async touch(ids: string[], at: Date) {
    for (const r of this.rows) if (ids.includes(r.id)) r.lastRecalledAt = at;
  }
  async searchMessages(userId: string, words: string[], limit: number): Promise<HistoryHit[]> {
    return this.messages()
      .filter((m) => m.userId === userId && words.some((w) => normalize(m.content).split(" ").some((t) => t.startsWith(w))))
      .slice(-limit)
      .map((m) => ({ conversationId: m.conversationId, role: m.role, content: m.content, createdAt: m.createdAt }));
  }
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! ** 2;
    nb += b[i]! ** 2;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Bag-of-words vectors with a few synonyms folded together, so "drink" finds "tea" the way a real embedding would. */
export class FakeEmbedder implements Embedder {
  readonly model = "fake-embed";
  calls = 0;
  failNext = false;
  private static readonly SAME: Record<string, string> = { tea: "drink", coffee: "drink", beverage: "drink", drinks: "drink" };
  async embed(texts: string[]) {
    this.calls++;
    const attempt: ModelAttempt = { model: `openrouter:${this.model}`, ok: !this.failNext, latencyMs: 1 };
    if (this.failNext) {
      this.failNext = false;
      throw new EmbeddingError("HTTP 429: rate limited", { ...attempt, error: "HTTP 429: rate limited", errorKind: "rate_limited", httpStatus: 429 });
    }
    const vectors = texts.map((t) => {
      const v = new Array<number>(EMBEDDING_DIMS).fill(0);
      for (const word of normalize(t).split(" ")) {
        const w = FakeEmbedder.SAME[word] ?? word;
        let h = 0;
        for (const c of w) h = (h * 31 + c.charCodeAt(0)) % EMBEDDING_DIMS;
        v[h]! += 1;
      }
      return v;
    });
    return { vectors, attempt };
  }
}
