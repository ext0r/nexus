import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import { SignJWT, jwtVerify } from "jose";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { DesktopStore, DesktopTask } from "./store.js";

export const VIEW_PATH = "/claude-desktop/";
const VIEW_COOKIE = "nexus_desktop_view";
const VIEW_HOURS = 2;

export interface DesktopRouteDeps {
  config: AppConfig;
  authRepo: AuthRepository;
  store: DesktopStore;
  enqueue: (taskId: string) => Promise<void>;
  now?: () => Date;
}

const view = (t: DesktopTask) => ({
  id: t.id,
  instruction: t.instruction,
  state: t.state,
  result: t.result,
  question: t.question,
  steps: t.steps,
  costUsd: t.costUsd,
  createdAt: t.createdAt.toISOString(),
  finishedAt: t.finishedAt?.toISOString() ?? null
});

const key = (secret: string) => new TextEncoder().encode(secret);
const sign = (userId: string, audience: string, ttl: string, secret: string) =>
  new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setIssuer("nexus-api").setAudience(audience).setIssuedAt().setExpirationTime(ttl).sign(key(secret));
const verify = async (token: string, audience: string, secret: string) => {
  const { payload } = await jwtVerify(token, key(secret), { issuer: "nexus-api", audience });
  if (typeof payload.sub !== "string") throw new Error("no subject");
  return payload.sub;
};

/** Claude's desktop under /api/v1/desktop: tasks, answers to its questions, and the live view (noVNC behind Caddy). */
export function registerDesktopRoutes(app: FastifyInstance, deps: DesktopRouteDeps): void {
  const { config, store } = deps;
  const requireClient = requireScopes(config, deps.authRepo, ["client:full"]);
  const now = deps.now ?? (() => new Date());
  const enabled = () => Boolean(config.DESKTOP_AGENT_URL && config.DESKTOP_AGENT_TOKEN);
  const mine = async (id: string, userId: string) => {
    const t = await store.get(id, userId);
    if (!t) throw new AppHttpError(404, "DESKTOP_TASK_NOT_FOUND", "Task not found.");
    return t;
  };
  const Id = Type.Object({ id: Type.String({ format: "uuid" }) });

  app.get("/api/v1/desktop", { preHandler: requireClient }, async (request) => {
    const userId = request.auth!.userId;
    const d = now();
    const spent = await store.spentSince(userId, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())));
    return { enabled: enabled(), capUsd: config.DESKTOP_DAILY_CENTS / 100, spentTodayUsd: spent, tasks: (await store.list(userId, 20)).map(view) };
  });

  app.post(
    "/api/v1/desktop/tasks",
    { preHandler: requireClient, schema: { body: Type.Object({ instruction: Type.String({ minLength: 1, maxLength: 4000 }) }, { additionalProperties: false }) } },
    async (request, reply) => {
      if (!enabled()) throw new AppHttpError(503, "DESKTOP_OFF", "Claude's desktop is not set up on this server.");
      const instruction = (request.body as { instruction: string }).instruction.trim();
      if (!instruction) throw new AppHttpError(400, "DESKTOP_TASK_EMPTY", "Say what Claude should do.");
      const task = await store.create(request.auth!.userId, instruction);
      await deps.enqueue(task.id);
      return reply.code(201).send({ task: view(task) });
    }
  );

  app.get("/api/v1/desktop/tasks/:id", { preHandler: requireClient, schema: { params: Id } }, async (request) => {
    const t = await mine((request.params as { id: string }).id, request.auth!.userId);
    const steps = await store.steps(t.id);
    return { task: view(t), steps: steps.map((s) => ({ id: s.id, kind: s.kind, detail: s.detail, hasScreenshot: s.hasScreenshot, at: s.createdAt.toISOString() })) };
  });

  app.get(
    "/api/v1/desktop/tasks/:id/steps/:stepId/screenshot",
    { preHandler: requireClient, schema: { params: Type.Object({ id: Type.String({ format: "uuid" }), stepId: Type.Integer({ minimum: 1 }) }) } },
    async (request, reply) => {
      const p = request.params as { id: string; stepId: number };
      await mine(p.id, request.auth!.userId);
      const img = await store.screenshot(p.id, p.stepId);
      if (!img) throw new AppHttpError(404, "DESKTOP_SCREENSHOT_NOT_FOUND", "No screenshot for this step (they are kept 7 days).");
      return reply.header("Cache-Control", "private, max-age=3600").type("image/jpeg").send(img);
    }
  );

  app.post(
    "/api/v1/desktop/tasks/:id/decision",
    { preHandler: requireClient, schema: { params: Id, body: Type.Object({ decision: Type.Union([Type.Literal("approved"), Type.Literal("declined")]) }, { additionalProperties: false }) } },
    async (request) => {
      const userId = request.auth!.userId;
      const t = await mine((request.params as { id: string }).id, userId);
      if (!(await store.decide(t.id, userId, (request.body as { decision: "approved" | "declined" }).decision))) {
        throw new AppHttpError(409, "DESKTOP_NOT_WAITING", "This task is not waiting for an answer.");
      }
      return { ok: true };
    }
  );

  app.post("/api/v1/desktop/tasks/:id/cancel", { preHandler: requireClient, schema: { params: Id } }, async (request) => {
    const userId = request.auth!.userId;
    const t = await mine((request.params as { id: string }).id, userId);
    return { cancelled: await store.requestCancel(userId, t.id) };
  });

  // live view: a one-minute ticket from the signed-in console becomes a 2-hour cookie for VIEW_PATH only
  app.post("/api/v1/desktop/view", { preHandler: requireClient }, async (request) => {
    if (!enabled()) throw new AppHttpError(503, "DESKTOP_OFF", "Claude's desktop is not set up on this server.");
    const ticket = await sign(request.auth!.userId, "nexus-desktop-ticket", "60s", config.JWT_ACCESS_SECRET);
    return { url: `/api/v1/desktop/view/open?ticket=${encodeURIComponent(ticket)}` };
  });

  app.get("/api/v1/desktop/view/open", { schema: { querystring: Type.Object({ ticket: Type.String({ maxLength: 2000 }) }) } }, async (request, reply) => {
    let userId: string;
    try {
      userId = await verify((request.query as { ticket: string }).ticket, "nexus-desktop-ticket", config.JWT_ACCESS_SECRET);
    } catch {
      throw new AppHttpError(401, "DESKTOP_TICKET_INVALID", "This link has expired. Open the live view again from the console.");
    }
    const cookie = await sign(userId, "nexus-desktop-view", `${VIEW_HOURS}h`, config.JWT_ACCESS_SECRET);
    reply.header("Set-Cookie", `${VIEW_COOKIE}=${cookie}; Path=${VIEW_PATH}; Max-Age=${VIEW_HOURS * 3600}; HttpOnly; Secure; SameSite=Strict`);
    reply.header("Cache-Control", "no-store");
    return reply.redirect(`${VIEW_PATH}vnc.html?path=${encodeURIComponent(VIEW_PATH.slice(1) + "websockify")}&autoconnect=1&resize=scale&reconnect=1`);
  });

  // Caddy's forward_auth asks this before every request to VIEW_PATH (the page, its files and the VNC socket)
  app.get("/api/v1/desktop/view/check", async (request, reply) => {
    const raw = /(?:^|;\s*)nexus_desktop_view=([^;]+)/.exec(request.headers.cookie ?? "")?.[1];
    try {
      if (!raw) throw new Error("no cookie");
      const userId = await verify(raw, "nexus-desktop-view", config.JWT_ACCESS_SECRET);
      if (!(await deps.authRepo.findUserById(userId))) throw new Error("no such user");
    } catch {
      return reply.code(401).header("Cache-Control", "no-store").send({ error: "sign in from the Nexus console" });
    }
    return reply.code(204).send();
  });
}
