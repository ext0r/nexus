import { ASSISTANT_TOOLS, type Assistant } from "../assistant/assistant.js";
import type { MailRepository } from "../mail/mail.repository.js";
import type { PackageRepository } from "../packages/package.repository.js";
import type { ReminderRepository } from "../reminders/reminders.js";
import type { ToolSpec } from "./gateway.js";

/**
 * Jarvis tool registry. Each tool declares its scope, whether it changes anything, its timeout and how to verify
 * that a change really happened. Execution reuses the existing assistant tool code, so there is one implementation.
 * No tool takes free text that gets executed: the owner chose named, allowlisted commands only (option a).
 */
export type JarvisScope =
  | "mail:read"
  | "mail:write"
  | "packages:read"
  | "packages:write"
  | "pc:read"
  | "pc:control"
  | "pc:screen"
  | "pc:apps:manage"
  | "pc:media:control"
  | "pc:input"
  | "servers:read"
  | "reminders:read"
  | "reminders:write"
  | "memory:read"
  | "memory:write";

/** Where a call comes from, for provenance (a memory records the Job and step that wrote it). */
export interface ToolContext {
  jobId?: string;
  stepId?: string;
  conversationId?: string | null;
}

export interface Verification {
  ok: boolean;
  evidence: string;
}

export interface JarvisTool {
  id: string;
  description: string;
  parameters: Record<string, unknown>;
  scope: JarvisScope;
  /** further scopes whose data the tool also returns; revoking any of them blocks the tool */
  alsoReads?: JarvisScope[];
  /** changes something outside Jarvis: needs approval at first, is checked afterwards, and is never replayed blindly */
  sideEffect: boolean;
  /** for side-effect tools: how the owner can undo it, declared in code; absent = not known to be reversible */
  reversible?: string;
  timeoutMs: number;
  /** reads something private (the PC's screen): asks the owner each time, like a change, until granted level 4 */
  sensitive?: true;
  /** the owner approves every call, even at level 4 (closing an app) */
  alwaysAsk?: true;
  /** runs on the owner's PC: the runner dispatches a device command instead of calling run */
  device?: true;
  /** D6: "start" opens a keyboard/mouse session (approved every time); "action" only runs inside an active one */
  inputSession?: "start" | "action";
  /** rules across fields the flat schema can not state; null when the arguments are fine */
  check?(args: Record<string, unknown>): string | null;
  run(userId: string, args: Record<string, unknown>, ctx?: ToolContext): Promise<unknown>;
  /** reads the change back; required for every side-effect tool */
  verify?(userId: string, args: Record<string, unknown>, result: unknown): Promise<Verification>;
}

export class ToolRegistry {
  private readonly tools = new Map<string, JarvisTool>();

  constructor(tools: JarvisTool[]) {
    for (const t of tools) {
      if (this.tools.has(t.id)) throw new Error(`Duplicate tool ${t.id}.`);
      if (t.sideEffect && !t.verify) throw new Error(`Side-effect tool ${t.id} needs a verify step.`);
      if (acceptsFreeformCommand(t.parameters)) throw new Error(`Tool ${t.id} takes a free-form command: not allowed.`);
      if (t.device) assertStrictSchema(t.id, t.parameters);
      this.tools.set(t.id, t);
    }
  }

  get(id: string): JarvisTool | undefined {
    return this.tools.get(id);
  }

  list(): JarvisTool[] {
    return [...this.tools.values()];
  }

  specs(): ToolSpec[] {
    return this.list().map((t) => ({ type: "function", function: { name: t.id, description: t.description, parameters: t.parameters } }));
  }
}

// PC tools: arguments are checked on the server against a small, strict schema subset before anything is queued
const OBJECT_KEYS = new Set(["type", "properties", "required", "additionalProperties"]);
const FIELD_KEYS = new Set(["type", "enum", "description", "minLength", "maxLength", "pattern", "minimum", "maximum"]);

/** A device tool's schema must be fully understood by validateArgs; anything else fails at startup, not silently. */
function assertStrictSchema(id: string, schema: Record<string, unknown>): void {
  const bad = (why: string) => new Error(`Device tool ${id}: ${why}.`);
  for (const k of Object.keys(schema)) if (!OBJECT_KEYS.has(k)) throw bad(`unsupported schema keyword ${k}`);
  if (schema.type !== "object" || schema.additionalProperties !== false) throw bad("schema must be an object with additionalProperties: false");
  for (const [name, field] of Object.entries((schema.properties ?? {}) as Record<string, Record<string, unknown>>)) {
    for (const k of Object.keys(field)) if (!FIELD_KEYS.has(k)) throw bad(`unsupported keyword ${k} on ${name}`);
    if (!["string", "integer", "boolean"].includes(field.type as string)) throw bad(`unsupported type for ${name}`);
  }
}

/** null when the arguments match the device tool's schema exactly; otherwise what is wrong. */
export function validateArgs(schema: Record<string, unknown>, input: unknown): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "arguments must be an object";
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const args = input as Record<string, unknown>;
  for (const key of Object.keys(args)) if (!(key in props)) return `unexpected field ${key}`;
  for (const key of (schema.required ?? []) as string[]) if (!(key in args)) return `missing ${key}`;
  for (const [key, value] of Object.entries(args)) {
    const f = props[key]!;
    const typeOk = f.type === "string" ? typeof value === "string" : f.type === "integer" ? Number.isInteger(value) : typeof value === "boolean";
    if (!typeOk) return `${key} must be ${String(f.type)}`;
    if (Array.isArray(f.enum) && !f.enum.includes(value)) return `${key} must be one of ${f.enum.join(", ")}`;
    if (typeof value === "string" && ((typeof f.maxLength === "number" && value.length > f.maxLength) || (typeof f.minLength === "number" && value.length < f.minLength))) return `${key} has the wrong length`;
    if (typeof value === "string" && typeof f.pattern === "string" && !new RegExp(f.pattern, "u").test(value)) return `${key} has characters that are not allowed`;
    if (typeof value === "number" && ((typeof f.minimum === "number" && value < f.minimum) || (typeof f.maximum === "number" && value > f.maximum))) return `${key} is out of range`;
  }
  return null;
}

const FREEFORM = /^(command|cmd|script|shell|powershell|bash|exec|code)$/i;

/** True if any parameter looks like a slot for executable text. */
export function acceptsFreeformCommand(schema: Record<string, unknown>): boolean {
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  return Object.entries(props).some(([name, p]) => (FREEFORM.test(name) && p.type === "string") || (p.type === "object" && acceptsFreeformCommand(p)));
}

export interface AssistantToolDeps {
  assistant: Pick<Assistant, "runTool">;
  mailRepo?: Pick<MailRepository, "getThreadDetail">;
  packageRepo?: Pick<PackageRepository, "listPackages">;
  reminderRepo?: Pick<ReminderRepository, "list">;
}

/** The existing Nexus assistant tools, minus PC control (that arrives with the desktop companion). */
export function assistantTools(deps: AssistantToolDeps): JarvisTool[] {
  // description and schema come from the assistant's own definitions, so the two can never drift apart
  const tool = (id: string, scope: JarvisScope, extra: Partial<JarvisTool> = {}): JarvisTool => {
    const def = ASSISTANT_TOOLS.find((t) => t.function.name === id);
    if (!def) throw new Error(`The assistant has no tool ${id}.`);
    return {
      id,
      description: def.function.description,
      parameters: def.function.parameters as Record<string, unknown>,
      scope,
      sideEffect: false,
      timeoutMs: 30_000,
      run: (userId, args) => deps.assistant.runTool(userId, id, args, { actions: [], pending: [], screenshots: [] }),
      ...extra
    };
  };

  return [
    // overview returns a summary of every area, so it needs read access to all of them
    tool("overview", "mail:read", { alsoReads: ["packages:read", "pc:read", "servers:read", "reminders:read"] }),
    tool("search_mail", "mail:read"),
    tool("read_email", "mail:read"),
    tool("list_packages", "packages:read"),
    tool("pc_status", "pc:read"),
    tool("server_status", "servers:read"),
    tool("list_reminders", "reminders:read"),
    tool("update_email", "mail:write", {
      sideEffect: true,
      reversible: "Yes: the read, star and archive flags can be set back.",
      async verify(userId, args) {
        const detail = await deps.mailRepo?.getThreadDetail(String(args.thread_id ?? "").trim(), userId);
        if (!detail) return { ok: false, evidence: "The thread could not be read back." };
        const t = detail.thread;
        const checks: Array<[string, boolean]> = [];
        if (typeof args.read === "boolean") checks.push([args.read ? "read" : "unread", args.read ? t.unreadCount === 0 : t.unreadCount > 0]);
        if (typeof args.starred === "boolean") checks.push([args.starred ? "starred" : "not starred", t.isStarred === args.starred]);
        if (typeof args.archived === "boolean") checks.push([args.archived ? "archived" : "in inbox", t.isArchived === args.archived]);
        const failed = checks.filter(([, ok]) => !ok).map(([w]) => w);
        return failed.length === 0
          ? { ok: true, evidence: `Read back: ${checks.map(([w]) => w).join(", ") || "no change requested"}.` }
          : { ok: false, evidence: `Read back does not show: ${failed.join(", ")}.` };
      }
    }),
    tool("track_package", "packages:write", {
      sideEffect: true,
      reversible: "Yes: the package can be archived or removed from Packages.",
      timeoutMs: 45_000,
      async verify(userId, args) {
        const wanted = String(args.tracking_number ?? "").replace(/\s+/g, "").toUpperCase();
        const rows = (await deps.packageRepo?.listPackages({ userId, archived: false, limit: 100 })) ?? [];
        const found = rows.some((p) => p.trackingNumber.toUpperCase() === wanted);
        return { ok: found, evidence: found ? `Package ${wanted} is in the tracked list.` : `Package ${wanted} is not in the tracked list.` };
      }
    }),
    tool("add_reminder", "reminders:write", {
      sideEffect: true,
      reversible: "Yes: the reminder can be deleted from Tasks.",
      timeoutMs: 15_000,
      async verify(userId, args) {
        const title = String(args.title ?? "").trim().slice(0, 200);
        const due = new Date(String(args.dueAt ?? "").trim()).getTime();
        const rows = (await deps.reminderRepo?.list(userId, false)) ?? [];
        const found = rows.some((r) => r.title === title && Math.abs(r.dueAt.getTime() - due) < 60_000);
        return { ok: found, evidence: found ? `Reminder "${title}" is in the list.` : `Reminder "${title}" is not in the list.` };
      }
    })
  ];
}
