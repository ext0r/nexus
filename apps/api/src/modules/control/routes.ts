import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import { publicCommand, type ControlKind, type RemoteControl } from "./remote-control.js";

const KINDS: ControlKind[] = ["screenshot", "kill_app", "shutdown", "restart", "sleep", "lock", "cancel_shutdown"];
const IdParams = Type.Object({ id: Type.String({ format: "uuid" }) });
const DeviceId = Type.String({ minLength: 8, maxLength: 64, pattern: "^[A-Za-z0-9-]+$" });

const PollBody = Type.Object({
  deviceId: DeviceId,
  name: Type.String({ minLength: 1, maxLength: 64 }),
  screens: Type.Array(
    Type.Object({
      index: Type.Integer({ minimum: 0, maximum: 16 }),
      name: Type.String({ maxLength: 64 }),
      width: Type.Integer({ minimum: 1, maximum: 20000 }),
      height: Type.Integer({ minimum: 1, maximum: 20000 }),
      primary: Type.Boolean()
    }),
    { maxItems: 16 }
  )
});

const CreateBody = Type.Object({
  deviceId: DeviceId,
  kind: Type.Union(KINDS.map((k) => Type.Literal(k))),
  screen: Type.Optional(Type.Union([Type.Integer({ minimum: 0, maximum: 16 }), Type.Literal("all")])),
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 80 }))
});

const ResultBody = Type.Object({
  deviceId: DeviceId,
  ok: Type.Boolean(),
  message: Type.String({ maxLength: 2000 }),
  imageJpegBase64: Type.Optional(Type.String({ maxLength: 24_000_000 }))
});

export function registerControlRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; authRepo: AuthRepository; control: RemoteControl }
): void {
  const requireClient = requireScopes(deps.config, deps.authRepo, ["client:full"]);
  const { control } = deps;
  const find = (userId: string, id: string) => {
    const c = control.get(userId, id);
    if (!c) throw new AppHttpError(404, "COMMAND_NOT_FOUND", "No such command.");
    return c;
  };

  // the desktop app, every few seconds while signed in
  app.post(
    "/api/v1/control/poll",
    { preHandler: requireClient, schema: { body: PollBody }, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (request) => {
      const body = request.body as { deviceId: string; name: string; screens: [] };
      const due = control.poll(request.auth!.userId, body);
      return {
        commands: due.map((c) => ({
          id: c.id,
          kind: c.kind,
          screen: c.args.screen ?? null,
          name: c.args.name ?? null,
          action: c.args.action ?? null,
          url: c.args.url ?? null,
          browser: c.args.browser ?? null
        }))
      };
    }
  );

  app.post(
    "/api/v1/control/commands/:id/result",
    { preHandler: requireClient, schema: { params: IdParams, body: ResultBody }, bodyLimit: 25 * 1024 * 1024 },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = request.body as { deviceId: string; ok: boolean; message: string; imageJpegBase64?: string };
      const image = body.imageJpegBase64 ? Buffer.from(body.imageJpegBase64, "base64") : null;
      // JPEG starts with FF D8; anything else is not served back as an image
      if (image && !(image[0] === 0xff && image[1] === 0xd8)) throw new AppHttpError(400, "BAD_IMAGE", "Screenshots must be JPEG.");
      const done = control.complete(request.auth!.userId, id, body.deviceId, body.ok, body.message, image);
      if (!done) throw new AppHttpError(409, "COMMAND_NOT_PENDING", "That command is not waiting for this device.");
      return { ok: true };
    }
  );

  app.get("/api/v1/control/devices", { preHandler: requireClient }, async (request) => ({
    devices: control.listDevices(request.auth!.userId).map((d) => ({
      deviceId: d.deviceId,
      name: d.name,
      online: d.online,
      lastSeenAt: d.lastSeenAt.toISOString(),
      screens: d.screens
    }))
  }));

  // a button press in an app: the press is the confirmation
  app.post("/api/v1/control/commands", { preHandler: requireClient, schema: { body: CreateBody } }, async (request) => {
    const body = request.body as { deviceId: string; kind: ControlKind; screen?: number | "all"; name?: string };
    const device = control.resolveDevice(request.auth!.userId, body.deviceId);
    if (typeof device === "string") throw new AppHttpError(409, "DEVICE_UNAVAILABLE", device);
    if (body.kind === "kill_app" && !body.name) throw new AppHttpError(400, "NAME_REQUIRED", "Say which app to close.");
    const args = {
      ...(body.screen !== undefined ? { screen: body.screen } : {}),
      ...(body.name ? { name: body.name } : {})
    };
    return publicCommand(control.create(request.auth!.userId, device, body.kind, args, true));
  });

  app.get("/api/v1/control/commands/:id", { preHandler: requireClient, schema: { params: IdParams } }, async (request) =>
    publicCommand(find(request.auth!.userId, (request.params as { id: string }).id))
  );

  app.post("/api/v1/control/commands/:id/confirm", { preHandler: requireClient, schema: { params: IdParams } }, async (request) => {
    const c = control.confirm(request.auth!.userId, (request.params as { id: string }).id);
    if (!c) throw new AppHttpError(404, "COMMAND_NOT_FOUND", "No such command.");
    return publicCommand(c);
  });

  app.post("/api/v1/control/commands/:id/cancel", { preHandler: requireClient, schema: { params: IdParams } }, async (request) => {
    const c = control.cancel(request.auth!.userId, (request.params as { id: string }).id);
    if (!c) throw new AppHttpError(404, "COMMAND_NOT_FOUND", "No such command.");
    return publicCommand(c);
  });

  app.get("/api/v1/control/commands/:id/image", { preHandler: requireClient, schema: { params: IdParams } }, async (request, reply) => {
    const c = find(request.auth!.userId, (request.params as { id: string }).id);
    if (!c.image) throw new AppHttpError(404, "NO_IMAGE", "This command has no screenshot.");
    return reply.header("Content-Type", "image/jpeg").header("Cache-Control", "private, no-store").send(c.image);
  });
}
