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
// D5: what the PC reports about itself and its apps, and its media, is off until the owner switches it on
// D6: keyboard and mouse too, and even switched on, every session is approved by the owner
const OFF_BY_DEFAULT: ReadonlySet<JarvisScope> = new Set(["pc:read", "pc:apps:manage", "pc:media:control", "pc:input"]);

/** The level a scope has while the owner never set it; asks = it holds a tool that changes something or reads privately. */
export const defaultLevel = (scope: JarvisScope, asks: boolean): PermissionLevel => (OFF_BY_DEFAULT.has(scope) ? 0 : asks ? DEFAULT_WRITE : DEFAULT_READ);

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
    const asks = tool.sideEffect || tool.sensitive === true || tool.alwaysAsk === true;
    const level = set ?? defaultLevel(tool.scope, asks);
    if (level === 0) return { kind: "deny", reason: set === 0 ? `The owner revoked ${tool.scope}.` : `${tool.scope} is off until the owner switches it on.` };
    if (!asks) return { kind: "allow" };
    if (level < 3) return { kind: "deny", reason: `${tool.scope} is limited to ${level === 1 ? "observing" : "preparing"}; this ${tool.sideEffect ? "action changes something" : "reads something private"}.` };
    return level === 4 && tool.alwaysAsk !== true ? { kind: "allow" } : { kind: "needs_approval" };
  }
}
