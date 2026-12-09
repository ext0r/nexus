import type { ScheduledSendRepository } from "./modules/mail/scheduled.js";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import websocket from "@fastify/websocket";
import { type TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { ApiErrorEnvelope } from "@nexus/shared-types";
import type { AppConfig } from "./config/env.js";
import { AppHttpError } from "./errors/http-error.js";
import type { MailRepository } from "./modules/mail/mail.repository.js";
import type { MailOAuthExchanger } from "./modules/mail/providers/oauth.js";
import { Assistant } from "./modules/assistant/assistant.js";
import { registerAssistantRoutes } from "./modules/assistant/routes.js";
import { RemoteControl } from "./modules/control/remote-control.js";
import { registerControlRoutes } from "./modules/control/routes.js";
import { registerMailRoutes } from "./modules/mail/routes.js";
import type { MailSyncService } from "./modules/mail/sync.service.js";
import type { NotificationRepository } from "./modules/notifications/notification.repository.js";
import { registerNotificationRoutes } from "./modules/notifications/routes.js";
import type { PackageRepository } from "./modules/packages/package.repository.js";
import { registerPackageRoutes } from "./modules/packages/routes.js";
import type { PackageTrackingService } from "./modules/packages/tracking.service.js";
import type { PcRepository } from "./modules/pc/pc.repository.js";
import type { PcMonitoringService } from "./modules/pc/pc.service.js";
import { registerPcRoutes } from "./modules/pc/routes.js";
import { RealtimeHub } from "./modules/realtime/hub.js";
import { registerRealtimeRoutes } from "./modules/realtime/routes.js";
import { registerStatusRoutes } from "./modules/status/routes.js";
import type { StatusRepository } from "./modules/status/status.repository.js";
import type { StatusService } from "./modules/status/status.service.js";
import { registerWebRoutes } from "./modules/web/routes.js";
import { registerVoiceRoutes } from "./modules/voice/routes.js";
import { registerSmsRoutes } from "./modules/sms/routes.js";
import { registerCalendarRoutes } from "./modules/calendar/routes.js";
import { registerDesktopRoutes } from "./modules/desktop/routes.js";
import type { DesktopStore } from "./modules/desktop/store.js";
import { CalendarService } from "./modules/calendar/service.js";
import type { CalendarStore } from "./modules/calendar/store.js";
import { PhoneLine, type PlacedCalls } from "./modules/phone/call.js";
import { phoneDepsFromConfig, registerPhoneRoutes } from "./modules/phone/routes.js";
import { registerXccRoutes } from "./modules/xcc/routes.js";
import type { XccRepository } from "./modules/xcc/xcc.repository.js";
import type { XccMonitoringService } from "./modules/xcc/xcc.service.js";
import type { AuthRepository } from "./repositories/auth.repository.js";
import { registerAuthRoutes } from "./routes/auth.routes.js";
import { TotpReplayGuard } from "./crypto/login-guard.js";
import { registerCompanionCommandRoutes, registerCompanionRoutes } from "./modules/jarvis/companion.routes.js";
import { InputSessions, type InputSessionStore } from "./modules/jarvis/input-sessions.js";
import type { DeviceCommandStore } from "./modules/jarvis/device-commands.js";
import { CompanionCommandService } from "./modules/jarvis/companion-service.js";
import { companionGate } from "./modules/jarvis/companion-gate.js";
import { Close, CompanionSocketHub, MAX_MESSAGE_BYTES, registerCompanionSocket } from "./modules/jarvis/companion-socket.js";
import { deviceTools } from "./modules/jarvis/device-tools.js";
import { registerDeviceRoutes } from "./routes/devices.routes.js";
import { registerHealthRoutes, type HealthChecker } from "./routes/health.routes.js";
import { registerSecurityRoutes } from "./routes/security.routes.js";
import { registerProfileRoutes } from "./routes/profile.routes.js";
import { registerReminderRoutes, type ReminderRepository } from "./modules/reminders/reminders.js";
import { JarvisChat, type JarvisRepository } from "./modules/jarvis/conversations.js";
import { createJarvisGateway, quotaFromConfig, type ModelGateway } from "./modules/jarvis/gateway.js";
import { ANTHROPIC_MODEL } from "./modules/jarvis/anthropic-provider.js";
import type { QuotaStore } from "./modules/jarvis/quota.js";
import { registerJarvisRoutes } from "./modules/jarvis/routes.js";
import { registerJarvisJobRoutes } from "./modules/jarvis/jobs.routes.js";
import type { JobRepository } from "./modules/jarvis/jobs.js";
import type { PermissionStore } from "./modules/jarvis/permissions.js";
import { assistantTools, ToolRegistry } from "./modules/jarvis/tools.js";
import { createMemoryService, type MemoryService, type MemoryStore } from "./modules/jarvis/memory.js";
import { memoryTools } from "./modules/jarvis/memory-tools.js";
import { registerJarvisMemoryRoutes } from "./modules/jarvis/memory.routes.js";
import { Dreaming, type DreamStore } from "./modules/jarvis/dreaming.js";
import { registerJarvisDreamingRoutes } from "./modules/jarvis/dreaming.routes.js";
import type { SkillRepository } from "./modules/jarvis/skills.js";
import { registerJarvisSkillRoutes } from "./modules/jarvis/skills.routes.js";

export interface AppDependencies {
  /** tests: stands in for Dial, ElevenLabs speech-to-text and text-to-speech on the phone line */
  phoneFetch?: typeof fetch;
  /** calls the worker placed, shared through Redis in production; in memory when absent */
  phonePlaced?: PlacedCalls;
  config: AppConfig;
  authRepo: AuthRepository;
  notificationRepo: NotificationRepository;
  realtimeHub?: RealtimeHub;
  mailRepo?: MailRepository;
  mailSyncService?: MailSyncService;
  mailOAuthExchanger?: MailOAuthExchanger;
  enqueueAccountSync?: (accountId: string) => Promise<void>;
  packageRepo?: PackageRepository;
  packageTrackingService?: PackageTrackingService;
  pcRepo?: PcRepository;
  pcService?: PcMonitoringService;
  statusRepo?: StatusRepository;
  statusService?: StatusService;
  xccRepo?: XccRepository;
  xccService?: XccMonitoringService;
  healthChecker: HealthChecker;
  assistant?: Assistant;
  control?: RemoteControl;
  reminderRepo?: ReminderRepository;
  /** the owner's calendar (Nexus copy + Google) */
  calendarStore?: CalendarStore;
  calendarFetch?: typeof fetch;
  /** Claude's desktop: its tasks, and the hand-off to jarvis-worker */
  desktopStore?: DesktopStore;
  enqueueDesktopTask?: (taskId: string) => Promise<void>;
  scheduledSendRepo?: ScheduledSendRepository;
  scheduledSendIntervalMs?: number;
  jarvisRepo?: JarvisRepository;
  /** tests pass a fake; production builds one from the JARVIS_LLM_* settings */
  jarvisGateway?: ModelGateway;
  /** voice questions (PC voice and the phone); default: Claude Haiku 5.5 only, when its key is set */
  voiceGateway?: ModelGateway;
  jarvisJobs?: JobRepository;
  jarvisPermissions?: PermissionStore;
  jarvisMemoryStore?: MemoryStore;
  jarvisDreams?: DreamStore;
  jarvisSkills?: SkillRepository;
  /** tests: the screenshot analyser (production routes it to Claude Haiku 5.5 only) and a hook to await its work */
  jarvisScreenshotVision?: ModelGateway;
  trackScreenshotAnalysis?: (analysis: Promise<void>) => void;
  /** shared request count for capped routes (Gemini free tier) */
  jarvisQuota?: QuotaStore;
  jarvisCommands?: DeviceCommandStore;
  /** D6 keyboard and mouse sessions */
  jarvisInputSessions?: InputSessionStore;
  /** live companion sockets; server.ts relays worker events into it */
  companionHub?: CompanionSocketHub;
  /** tests: capture the log at debug level (to prove no ticket or credential is ever logged) */
  logStream?: { write(line: string): void };
  /** tests pass a service with a fake embedder; production builds one from config */
  jarvisMemory?: MemoryService;
  /** tests pass their own tools; production wraps the assistant's */
  jarvisTools?: ToolRegistry;
  /** hands a Job to jarvis-worker; Jobs routes are only registered when this is set */
  enqueueJarvisJob?: (jobId: string) => Promise<void>;
  registerExtraRoutes?: (app: FastifyInstance, deps: AppDependencies) => Promise<void> | void;
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const { config, authRepo, notificationRepo, healthChecker } = deps;
  const realtimeHub = deps.realtimeHub ?? new RealtimeHub();

  const app = Fastify({
    // Only Caddy on the private Docker network is a trusted proxy; trusting any address would let clients spoof their IP via X-Forwarded-For.
    trustProxy: ["loopback", "linklocal", "uniquelocal"],
    logger:
      config.NODE_ENV === "test" && !deps.logStream
        ? false
        : {
            ...(deps.logStream ? { stream: deps.logStream } : {}),
            level: deps.logStream ? "debug" : config.LOG_LEVEL,
            redact: {
              paths: [
                "req.headers.authorization",
                "req.body.password",
                "req.body.refreshToken",
                "req.body.code",
                "req.body.pairingCode"
              ],
              censor: "[REDACTED]"
            }
          }
  }).withTypeProvider<TypeBoxTypeProvider>();

  app.decorateRequest("auth", null);

  // Fastify's own JSON parser, but keeping the exact bytes: companion requests are signed over them
  const parseJson = app.getDefaultJsonParser("error", "error");
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (request, body, done) => {
    request.rawBody = body as Buffer;
    parseJson(request, (body as Buffer).toString("utf8"), done);
  });

  await app.register(helmet, {
    contentSecurityPolicy: false
  });

  await app.register(cors, {
    origin: config.CORS_ORIGINS.length > 0 ? config.CORS_ORIGINS : false,
    credentials: true
  });

  await app.register(rateLimit, {
    max: 120,
    timeWindow: "1 minute"
  });

  // every socket message is small; the companion's limit is also checked per message
  await app.register(websocket, { options: { maxPayload: MAX_MESSAGE_BYTES } });

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Nexus API",
        version: "0.1.0",
        description: "Central VPS backend API for Nexus."
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "JWT"
          }
        }
      }
    }
  });

  app.get("/api/v1/openapi.json", async () => {
    return app.swagger();
  });

  app.setErrorHandler((error: FastifyError | AppHttpError, request, reply) => {
    const requestId = request.id;
    if (error instanceof AppHttpError) {
      const payload: ApiErrorEnvelope = {
        error: {
          code: error.code,
          message: error.message,
          requestId
        }
      };
      return reply.code(error.statusCode).send(payload);
    }

    const statusCode = error.statusCode ?? 500;
    const isValidation = Boolean((error as { validation?: unknown }).validation);
    const code = isValidation
      ? "VALIDATION_ERROR"
      : statusCode === 429
        ? "RATE_LIMITED"
        : statusCode >= 500
          ? "INTERNAL_ERROR"
          : "REQUEST_ERROR";

    if (statusCode >= 500) {
      request.log.error(error);
    }

    const payload: ApiErrorEnvelope = {
      error: {
        code,
        message: statusCode >= 500 ? "Internal server error." : error.message,
        requestId
      }
    };
    return reply.code(statusCode).send(payload);
  });

  registerHealthRoutes(app, healthChecker);
  registerWebRoutes(app);
  const totpReplayGuard = new TotpReplayGuard(); // one per process: a code used to sign in can not also enroll a machine
  registerAuthRoutes(app, config, authRepo, totpReplayGuard);
  const companionHub = deps.companionHub ?? new CompanionSocketHub();
  // D6: ends are audited and pushed straight to the PC (input_session_end); the worker's ends arrive through Redis
  const jobsForAudit = deps.jarvisJobs;
  const inputSessions =
    deps.jarvisInputSessions && jobsForAudit
      ? new InputSessions(deps.jarvisInputSessions, { audit: (e) => jobsForAudit.audit(e), publish: (u, t, p) => companionHub.onJarvisEvent(u, t, p) })
      : undefined;
  const endDeviceSessions = (deviceId: string) =>
    void (async () => {
      const d = inputSessions ? await authRepo.findDeviceById(deviceId) : null;
      if (d) await inputSessions!.endAll(d.userId, "companion_revoked", { deviceId });
    })().catch(() => {});
  registerCompanionRoutes(app, {
    config, authRepo, totpReplayGuard,
    onSwitch: (userId, disabled) => {
      if (!disabled) return;
      void inputSessions?.endAll(userId, "control_disabled").catch(() => {});
      companionHub.closeUser(userId, Close.notAllowed, "COMPANION_PAUSED");
    },
    onRevoke: (deviceId) => {
      endDeviceSessions(deviceId);
      companionHub.close(deviceId, Close.notAllowed, "COMPANION_REVOKED");
    }
  });
  registerDeviceRoutes(app, config, authRepo);
  registerSecurityRoutes(app, config, authRepo, (deviceId) => {
    endDeviceSessions(deviceId);
    companionHub.close(deviceId, Close.notAllowed, "COMPANION_REVOKED");
  });
  registerProfileRoutes(app, config, authRepo);
  if (deps.reminderRepo) {
    registerReminderRoutes(app, { config, authRepo, reminderRepo: deps.reminderRepo, ...(deps.mailRepo ? { mailRepo: deps.mailRepo } : {}) });
  }
  registerNotificationRoutes(app, config, authRepo, notificationRepo);
  registerRealtimeRoutes(app, config, authRepo, realtimeHub);

  if (deps.mailRepo && deps.mailSyncService) {
    registerMailRoutes(app, {
      config,
      authRepo,
      mailRepo: deps.mailRepo,
      syncService: deps.mailSyncService,
      ...(deps.mailOAuthExchanger ? { oauthExchanger: deps.mailOAuthExchanger } : {}),
      ...(deps.enqueueAccountSync ? { enqueueAccountSync: deps.enqueueAccountSync } : {}),
      ...(deps.scheduledSendRepo ? { scheduledSendRepo: deps.scheduledSendRepo } : {}),
      ...(deps.scheduledSendIntervalMs ? { scheduledSendIntervalMs: deps.scheduledSendIntervalMs } : {})
    });
  }

  if (deps.packageRepo && deps.packageTrackingService) {
    registerPackageRoutes(app, {
      config,
      authRepo,
      packageRepo: deps.packageRepo,
      trackingService: deps.packageTrackingService
    });
  }

  if (deps.pcRepo && deps.pcService) {
    registerPcRoutes(app, {
      config,
      authRepo,
      pcRepo: deps.pcRepo,
      pcService: deps.pcService
    });
  }

  if (deps.statusService) {
    registerStatusRoutes(app, {
      config,
      authRepo,
      statusService: deps.statusService
    });
  }

  if (deps.xccRepo && deps.xccService) {
    registerXccRoutes(app, {
      config,
      authRepo,
      xccRepo: deps.xccRepo,
      xccService: deps.xccService
    });
  }

  const control = deps.control ?? new RemoteControl();
  registerControlRoutes(app, { config, authRepo, control });

  registerVoiceRoutes(app, { config, authRepo });

  // Claude Haiku 5.5 is for voice only (owner, 2026-12-09): a gateway whose one route is Anthropic's, sharing the Haiku cap
  const voiceGateway = deps.voiceGateway ?? (config.ANTHROPIC_API_KEY
    ? createJarvisGateway({ ...config, JARVIS_MODEL_ROUTES: [{ provider: "anthropic", model: ANTHROPIC_MODEL }], JARVIS_VISION_ROUTES: [] }, undefined, quotaFromConfig(config, deps.jarvisQuota))
    : undefined);
  const assistant =
      deps.assistant ??
      new Assistant({
        config,
        ...(voiceGateway ? { voiceGateway } : {}),
        ...(deps.mailRepo ? { mailRepo: deps.mailRepo } : {}),
        ...(deps.packageRepo ? { packageRepo: deps.packageRepo } : {}),
        ...(deps.packageTrackingService ? { trackingService: deps.packageTrackingService } : {}),
        ...(deps.pcRepo ? { pcRepo: deps.pcRepo } : {}),
        ...(deps.xccRepo ? { xccRepo: deps.xccRepo } : {}),
        ...(deps.reminderRepo ? { reminderRepo: deps.reminderRepo } : {}),
        control
      });
  registerAssistantRoutes(app, { config, authRepo, assistant });
  if (deps.desktopStore && deps.enqueueDesktopTask) {
    registerDesktopRoutes(app, { config, authRepo, store: deps.desktopStore, enqueue: deps.enqueueDesktopTask });
  }
  if (deps.calendarStore) {
    registerCalendarRoutes(app, { config, authRepo, store: deps.calendarStore, service: new CalendarService(config, deps.calendarStore, deps.calendarFetch) });
  }
  registerSmsRoutes(app, { config, authRepo, assistant });

  if (deps.jarvisRepo) {
    const gateway = deps.jarvisGateway ?? createJarvisGateway(config, undefined, quotaFromConfig(config, deps.jarvisQuota));
    const memory = deps.jarvisMemory ?? (deps.jarvisMemoryStore ? createMemoryService(config, deps.jarvisMemoryStore, deps.jarvisRepo) : undefined);
    const chat = new JarvisChat(deps.jarvisRepo, gateway, undefined, memory);
    registerJarvisRoutes(app, { config, authRepo, repo: deps.jarvisRepo, chat });
    // phoning Jarvis (Dial audio pipe): the voice assistant, read-only; never Jobs or actions
    const phoneLine = new PhoneLine(phoneDepsFromConfig(config, authRepo, assistant, (event, fields) => app.log.info({ event, ...fields }, "phone"), deps.phoneFetch), deps.phonePlaced);
    registerPhoneRoutes(app, { config, authRepo, line: phoneLine, ...(deps.phoneFetch ? { fetchImpl: deps.phoneFetch } : {}) });
    if (deps.jarvisJobs && deps.jarvisPermissions && deps.enqueueJarvisJob) {
      const tools =
        deps.jarvisTools ??
        new ToolRegistry([
          ...assistantTools({
            assistant,
            ...(deps.mailRepo ? { mailRepo: deps.mailRepo } : {}),
            ...(deps.packageRepo ? { packageRepo: deps.packageRepo } : {}),
            ...(deps.reminderRepo ? { reminderRepo: deps.reminderRepo } : {})
          }),
          ...(memory ? memoryTools(memory) : []),
          ...(config.JARVIS_COMPANION_ENABLED ? deviceTools() : [])
        ]);
      registerJarvisJobRoutes(app, {
        config,
        authRepo,
        jobs: deps.jarvisJobs,
        conversations: deps.jarvisRepo,
        permissions: deps.jarvisPermissions,
        tools,
        enqueueJob: deps.enqueueJarvisJob,
        ...(deps.jarvisSkills ? { skills: deps.jarvisSkills } : {}),
        ...(inputSessions ? { inputSessions } : {}),
        ...(deps.desktopStore ? { desktop: deps.desktopStore } : {})
      });
      if (deps.jarvisSkills) {
        registerJarvisSkillRoutes(app, { config, authRepo, skills: deps.jarvisSkills, jobs: deps.jarvisJobs, tools, enqueueJob: deps.enqueueJarvisJob });
      }
      if (deps.jarvisCommands) {
        const enqueue = deps.enqueueJarvisJob;
        const gate = companionGate(config, authRepo);
        const service = new CompanionCommandService({ commands: deps.jarvisCommands, jobs: deps.jarvisJobs, tools, enqueue: async (id) => enqueue(id), gate, ...(inputSessions ? { sessions: inputSessions } : {}) });
        // screenshots go to Claude Haiku 5.5 only: a gateway whose one vision route is Anthropic's, sharing the Haiku cap
        const vision =
          deps.jarvisScreenshotVision ??
          createJarvisGateway({ ...config, JARVIS_MODEL_ROUTES: [], JARVIS_VISION_ROUTES: [{ provider: "anthropic", model: ANTHROPIC_MODEL }] }, undefined, quotaFromConfig(config, deps.jarvisQuota));
        const jarvisRepo = deps.jarvisRepo;
        registerCompanionCommandRoutes(app, {
          config,
          authRepo,
          service,
          gate,
          screenshot: { vision, modelLog: jarvisRepo, ...(deps.trackScreenshotAnalysis ? { track: deps.trackScreenshotAnalysis } : {}) }
        });
        registerCompanionSocket(app, { config, authRepo, hub: companionHub, service, commands: deps.jarvisCommands, gate, ...(inputSessions ? { sessions: inputSessions } : {}) });
      }
      if (memory && deps.jarvisMemoryStore) {
        const jobs = deps.jarvisJobs;
        registerJarvisMemoryRoutes(app, { config, authRepo, memory, store: deps.jarvisMemoryStore, audit: (e) => jobs.audit(e) });
        if (deps.jarvisDreams) {
          const dreaming = new Dreaming({ store: deps.jarvisDreams, memories: deps.jarvisMemoryStore, memory, gateway, modelLog: deps.jarvisRepo, audit: (e) => jobs.audit(e) });
          registerJarvisDreamingRoutes(app, { config, authRepo, dreaming, store: deps.jarvisDreams });
        }
      }
    }
  }

  if (deps.registerExtraRoutes) {
    await deps.registerExtraRoutes(app, deps);
  }

  return app;
}
