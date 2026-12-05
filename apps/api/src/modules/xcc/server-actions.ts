import { randomUUID } from "node:crypto";

export type ServerActionKind = "logs" | "restart";
export type ServerActionStatus = "queued" | "sent" | "done" | "failed" | "expired";

export interface ServerAction {
  id: string;
  userId: string;
  nodeId: string;
  kind: ServerActionKind;
  unit: string;
  status: ServerActionStatus;
  output: string;
  createdAt: Date;
}

const KEEP_MS = 30 * 60_000;
const PICKUP_MS = 2 * 60_000;
const MAX_OUTPUT = 64 * 1024;

/**
 * Log tails and restarts for a server's watched services, picked up by the XCC agent (it polls every 5 s).
 * The agent checks its own allowlist again before running anything.
 * shortcut: kept in API memory like RemoteControl, so an API restart drops pending actions; move to Redis with it.
 */
export class ServerActions {
  private readonly actions = new Map<string, ServerAction>();
  private readonly lastPoll = new Map<string, Date>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  create(userId: string, nodeId: string, kind: ServerActionKind, unit: string): ServerAction {
    this.prune();
    const action: ServerAction = { id: randomUUID(), userId, nodeId, kind, unit, status: "queued", output: "", createdAt: this.now() };
    this.actions.set(action.id, action);
    return action;
  }

  /** The agent checks in; this also marks the node as running an agent that understands actions. */
  poll(nodeId: string): ServerAction[] {
    this.prune();
    this.lastPoll.set(nodeId, this.now());
    const due = [...this.actions.values()].filter((a) => a.nodeId === nodeId && a.status === "queued");
    for (const a of due) a.status = "sent";
    return due;
  }

  supportsActions(nodeId: string): boolean {
    const at = this.lastPoll.get(nodeId);
    return !!at && this.now().getTime() - at.getTime() < 60_000;
  }

  get(userId: string, id: string): ServerAction | null {
    const a = this.actions.get(id);
    return a && a.userId === userId ? a : null;
  }

  /** Only the node the action was sent to can report on it. */
  complete(nodeId: string, id: string, ok: boolean, output: string): ServerAction | null {
    const a = this.actions.get(id);
    if (!a || a.nodeId !== nodeId || a.status !== "sent") return null;
    a.status = ok ? "done" : "failed";
    a.output = output.slice(-MAX_OUTPUT);
    return a;
  }

  private prune(): void {
    const t = this.now().getTime();
    for (const [id, a] of this.actions) {
      const age = t - a.createdAt.getTime();
      if (age > KEEP_MS) this.actions.delete(id);
      else if (a.status === "queued" && age > PICKUP_MS) a.status = "expired";
    }
  }
}
