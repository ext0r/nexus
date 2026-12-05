import { and, asc, eq, lte, ne } from "drizzle-orm";
import { Type } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { ReminderItem, ReminderStatus } from "@nexus/shared-types";
import type { AppConfig } from "../../config/env.js";
import type { NexusDb } from "../../db/client.js";
import { reminders } from "../../db/schema.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { MailRepository } from "../mail/mail.repository.js";
import type { NotificationDispatcher } from "../notifications/dispatcher.js";

export interface ReminderRecord {
  id: string;
  userId: string;
  title: string;
  notes: string | null;
  dueAt: Date;
  status: ReminderStatus;
  threadId: string | null;
  createdAt: Date;
}

export interface ReminderRepository {
  list(userId: string, includeDone: boolean): Promise<ReminderRecord[]>;
  create(input: { userId: string; title: string; notes: string | null; dueAt: Date; threadId: string | null }): Promise<ReminderRecord>;
  update(id: string, userId: string, patch: Partial<Pick<ReminderRecord, "title" | "notes" | "dueAt" | "status">>): Promise<ReminderRecord | null>;
  remove(id: string, userId: string): Promise<boolean>;
  /** Marks every pending reminder due by now as sent and returns them, so two workers never push one twice. */
  claimDue(now: Date): Promise<ReminderRecord[]>;
}

export class DrizzleReminderRepository implements ReminderRepository {
  constructor(private readonly db: NexusDb) {}

  async list(userId: string, includeDone: boolean): Promise<ReminderRecord[]> {
    return this.db
      .select()
      .from(reminders)
      .where(includeDone ? eq(reminders.userId, userId) : and(eq(reminders.userId, userId), ne(reminders.status, "done")))
      .orderBy(asc(reminders.dueAt))
      .limit(500);
  }

  async create(input: { userId: string; title: string; notes: string | null; dueAt: Date; threadId: string | null }): Promise<ReminderRecord> {
    const [row] = await this.db.insert(reminders).values(input).returning();
    if (!row) throw new Error("Failed to create reminder.");
    return row;
  }

  async update(id: string, userId: string, patch: Partial<Pick<ReminderRecord, "title" | "notes" | "dueAt" | "status">>): Promise<ReminderRecord | null> {
    const [row] = await this.db.update(reminders).set(patch).where(and(eq(reminders.id, id), eq(reminders.userId, userId))).returning();
    return row ?? null;
  }

  async remove(id: string, userId: string): Promise<boolean> {
    const rows = await this.db.delete(reminders).where(and(eq(reminders.id, id), eq(reminders.userId, userId))).returning({ id: reminders.id });
    return rows.length > 0;
  }

  async claimDue(now: Date): Promise<ReminderRecord[]> {
    return this.db
      .update(reminders)
      .set({ status: "sent" })
      .where(and(eq(reminders.status, "pending"), lte(reminders.dueAt, now)))
      .returning();
  }
}

export function toReminderItem(r: ReminderRecord): ReminderItem {
  return {
    id: r.id,
    title: r.title,
    notes: r.notes,
    dueAt: r.dueAt.toISOString(),
    status: r.status,
    threadId: r.threadId,
    createdAt: r.createdAt.toISOString()
  };
}

/** Runs every 30 s in the worker: each due reminder goes out once through the normal channels (ntfy included). */
export async function fireDueReminders(repo: ReminderRepository, dispatcher: Pick<NotificationDispatcher, "emit">, now = new Date()): Promise<number> {
  const due = await repo.claimDue(now);
  for (const r of due) {
    await dispatcher.emit({
      userId: r.userId,
      category: "reminder",
      priority: "high",
      title: r.title,
      body: r.notes ?? (r.threadId ? "From an email in Nexus." : "Reminder from Nexus."),
      deepLink: r.threadId ? `nexus://mail/${r.threadId}` : "nexus://tasks",
      sourceRef: { reminderId: r.id, ...(r.threadId ? { threadId: r.threadId } : {}) }
    });
  }
  return due.length;
}

const Uuid = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const IdParams = Type.Object({ id: Type.String({ pattern: Uuid }) });
const Title = Type.String({ minLength: 1, maxLength: 200 });
const Notes = Type.Union([Type.String({ maxLength: 2000 }), Type.Null()]);
const When = Type.String({ format: "date-time" });

export function registerReminderRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; authRepo: AuthRepository; reminderRepo: ReminderRepository; mailRepo?: MailRepository }
): void {
  const { reminderRepo } = deps;
  const requireClient = requireScopes(deps.config, deps.authRepo, ["client:full"]);
  const parseWhen = (iso: string): Date => {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime()) || at.getTime() > Date.now() + 5 * 366 * 86_400_000) throw new AppHttpError(400, "INVALID_DUE", "Pick a valid time.");
    return at;
  };

  app.get(
    "/api/v1/reminders",
    { preHandler: requireClient, schema: { querystring: Type.Object({ includeDone: Type.Optional(Type.Boolean()) }) } },
    async (request): Promise<{ reminders: ReminderItem[] }> => {
      const { includeDone } = request.query as { includeDone?: boolean };
      return { reminders: (await reminderRepo.list(request.auth!.userId, includeDone ?? false)).map(toReminderItem) };
    }
  );

  app.post(
    "/api/v1/reminders",
    {
      preHandler: requireClient,
      schema: {
        body: Type.Object(
          { title: Title, dueAt: When, notes: Type.Optional(Notes), threadId: Type.Optional(Type.String({ pattern: Uuid })) },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply): Promise<{ reminder: ReminderItem }> => {
      const userId = request.auth!.userId;
      const body = request.body as { title: string; dueAt: string; notes?: string | null; threadId?: string };
      if (body.threadId && !(await deps.mailRepo?.getThreadDetail(body.threadId, userId))) {
        throw new AppHttpError(404, "MAIL_THREAD_NOT_FOUND", "Email thread not found.");
      }
      const created = await reminderRepo.create({
        userId,
        title: body.title.trim(),
        notes: body.notes?.trim() || null,
        dueAt: parseWhen(body.dueAt),
        threadId: body.threadId ?? null
      });
      reply.code(201);
      return { reminder: toReminderItem(created) };
    }
  );

  app.patch(
    "/api/v1/reminders/:id",
    {
      preHandler: requireClient,
      schema: {
        params: IdParams,
        body: Type.Object({ title: Type.Optional(Title), notes: Type.Optional(Notes), dueAt: Type.Optional(When), done: Type.Optional(Type.Boolean()) }, { additionalProperties: false })
      }
    },
    async (request): Promise<{ reminder: ReminderItem }> => {
      const body = request.body as { title?: string; notes?: string | null; dueAt?: string; done?: boolean };
      const patch: Partial<Pick<ReminderRecord, "title" | "notes" | "dueAt" | "status">> = {};
      if (body.title !== undefined) patch.title = body.title.trim();
      if (body.notes !== undefined) patch.notes = body.notes?.trim() || null;
      // a new time re-arms it; done wins over both
      if (body.dueAt !== undefined) {
        patch.dueAt = parseWhen(body.dueAt);
        patch.status = "pending";
      }
      if (body.done === true) patch.status = "done";
      else if (body.done === false && body.dueAt === undefined) patch.status = "pending";
      const updated = await reminderRepo.update((request.params as { id: string }).id, request.auth!.userId, patch);
      if (!updated) throw new AppHttpError(404, "REMINDER_NOT_FOUND", "Reminder not found.");
      return { reminder: toReminderItem(updated) };
    }
  );

  app.delete("/api/v1/reminders/:id", { preHandler: requireClient, schema: { params: IdParams } }, async (request) => {
    if (!(await reminderRepo.remove((request.params as { id: string }).id, request.auth!.userId))) {
      throw new AppHttpError(404, "REMINDER_NOT_FOUND", "Reminder not found.");
    }
    return { ok: true };
  });
}
