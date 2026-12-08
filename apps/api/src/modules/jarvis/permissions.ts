import type { JarvisScope, JarvisTool } from "./tools.js";

/** 0 revoked, 1 observe, 2 prepare, 3 approval per action, 4 earned autonomy (docs/JARVIS_SECURITY_MODEL.md). */
export type PermissionLevel = 0 | 1 | 2 | 3 | 4;

export interface PermissionStore {
  /** null when the owner never set this scope */
  getLevel(userId: string, scope: JarvisScope): Promise<PermissionLevel | null>;
  setLevel(userId: string, scope: JarvisScope, level: PermissionLevel): Promise<void>;
  list(userId: string): Promise<Array<{ scope: JarvisScope; level: PermissionLevel }>>;
}

export type Decision = { kind: "allow" } | { kind: "needs_approval" } | { kind: "deny"; reason: string };

// reading is allowed until revoked; anything that changes something needs approval until the owner grants level 4
const DEFAULT_READ: PermissionLevel = 1;
const DEFAULT_WRITE: PermissionLevel = 3;

/**
 * Enforced in code before every tool call, read from the store each time (no cache), so a revocation
 * applies to the very next call, including a step that was already approved.
 */
export class PermissionEngine {
  constructor(private readonly store: PermissionStore) {}

  async decide(userId: string, tool: JarvisTool): Promise<Decision> {
    for (const scope of tool.alsoReads ?? []) {
      if ((await this.store.getLevel(userId, scope)) === 0) return { kind: "deny", reason: `The owner revoked ${scope}, and this tool returns ${scope} data.` };
    }
    const set = await this.store.getLevel(userId, tool.scope);
    const asks = tool.sideEffect || tool.sensitive === true;
    const level = set ?? (asks ? DEFAULT_WRITE : DEFAULT_READ);
    if (level === 0) return { kind: "deny", reason: `The owner revoked ${tool.scope}.` };
    if (!asks) return { kind: "allow" };
    if (level < 3) return { kind: "deny", reason: `${tool.scope} is limited to ${level === 1 ? "observing" : "preparing"}; this ${tool.sideEffect ? "action changes something" : "reads something private"}.` };
    return level === 4 ? { kind: "allow" } : { kind: "needs_approval" };
  }
}
