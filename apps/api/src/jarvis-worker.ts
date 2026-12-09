import "dotenv/config";
import { DrizzleInputSessionStore, InputSessions } from "./modules/jarvis/input-sessions.js";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { loadConfig } from "./config/env.js";
import { createDbClient } from "./db/client.js";
import { Assistant } from "./modules/assistant/assistant.js";
import { DrizzleJarvisRepository } from "./modules/jarvis/conversations.js";
import { createJarvisGateway, quotaFromConfig } from "./modules/jarvis/gateway.js";
import { DrizzleQuotaStore } from "./modules/jarvis/quota.js";
import { DrizzleDeviceCommandStore } from "./modules/jarvis/device-commands.js";
import { companionDeviceResolver, deviceTools } from "./modules/jarvis/device-tools.js";
import { DrizzleAuthRepository } from "./repositories/auth.repository.js";
import { DrizzleJobRepository, DrizzlePermissionStore, JobRunner } from "./modules/jarvis/jobs.js";
import { PermissionEngine } from "./modules/jarvis/permissions.js";
import { createMemoryService, DrizzleMemoryStore } from "./modules/jarvis/memory.js";
import { Dreaming, DrizzleDreamStore } from "./modules/jarvis/dreaming.js";
import { memoryTools } from "./modules/jarvis/memory-tools.js";
import { DrizzleSkillRepository, skillToolsResolver } from "./modules/jarvis/skills.js";
import { assistantTools, ToolRegistry } from "./modules/jarvis/tools.js";
import { DrizzleMailRepository } from "./modules/mail/mail.repository.js";
import { NotificationDispatcher } from "./modules/notifications/dispatcher.js";
import { DrizzleNotificationRepository } from "./modules/notifications/notification.repository.js";
import { ApnsTransport, NtfyTransport, WebPushTransport } from "./modules/notifications/transports.js";
import { AmazonLogisticsAdapter } from "./modules/packages/carriers/amazon.adapter.js";
import { DhlCarrierAdapter } from "./modules/packages/carriers/dhl.adapter.js";
import { FedExCarrierAdapter } from "./modules/packages/carriers/fedex.adapter.js";
import { UpsCarrierAdapter } from "./modules/packages/carriers/ups.adapter.js";
import { UspsCarrierAdapter } from "./modules/packages/carriers/usps.adapter.js";
import { DrizzlePackageRepository } from "./modules/packages/package.repository.js";
import { PackageTrackingService } from "./modules/packages/tracking.service.js";
import { DrizzlePcRepository } from "./modules/pc/pc.repository.js";
import { RealtimeHub } from "./modules/realtime/hub.js";
import { DrizzleReminderRepository } from "./modules/reminders/reminders.js";
import { DrizzleXccRepository } from "./modules/xcc/xcc.repository.js";
import { createQueueRegistry, JARVIS_EVENTS_CHANNEL, QUEUE_DESKTOP_TASKS, QUEUE_JARVIS_JOBS, type JarvisJobData } from "./workers/queues.js";
import Anthropic from "@anthropic-ai/sdk";
import { ANTHROPIC_MODEL } from "./modules/jarvis/anthropic-provider.js";
import { DesktopRunner, HttpDesktopAgent, type ModelReply } from "./modules/desktop/runner.js";
import { DrizzleDesktopStore, SCREENSHOT_DAYS } from "./modules/desktop/store.js";

/**
 * jarvis-worker: runs Jarvis Jobs, separate from nexus-worker so a long agent run never delays mail sync or reminders.
 * Every Job's state is in Postgres, so this process can stop at any moment and pick up where it left off.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const dbClient = createDbClient(config.DATABASE_URL);
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  const publisher = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 3 });
  const registry = createQueueRegistry(config.REDIS_URL);

  const mailRepo = new DrizzleMailRepository(dbClient.db);
  const packageRepo = new DrizzlePackageRepository(dbClient.db);
  const reminderRepo = new DrizzleReminderRepository(dbClient.db);
  const realtimeHub = new RealtimeHub(); // no sockets here: package events reach clients through notifications
  const dispatcher = new NotificationDispatcher(new DrizzleNotificationRepository(dbClient.db), realtimeHub, [
    new NtfyTransport(config),
    new WebPushTransport(config, { async listPushSubscriptions() { return []; } }),
    new ApnsTransport(config)
  ]);
  const trackingService = new PackageTrackingService({
    packageRepo,
    adapters: [new UspsCarrierAdapter(config), new UpsCarrierAdapter(config), new FedExCarrierAdapter(config), new DhlCarrierAdapter(config), new AmazonLogisticsAdapter()],
    notificationDispatcher: dispatcher,
    realtimeHub
  });
  const assistant = new Assistant({
    config, mailRepo, packageRepo, trackingService, pcRepo: new DrizzlePcRepository(dbClient.db), xccRepo: new DrizzleXccRepository(dbClient.db), reminderRepo
  });

  const jobs = new DrizzleJobRepository(dbClient.db);
  const modelLog = new DrizzleJarvisRepository(dbClient.db);
  const memoryStore = new DrizzleMemoryStore(dbClient.db);
  const memory = createMemoryService(config, memoryStore, modelLog);
  const toolRegistry = new ToolRegistry([
    ...assistantTools({ assistant, mailRepo, packageRepo, reminderRepo }),
    ...memoryTools(memory),
    ...(config.JARVIS_COMPANION_ENABLED ? deviceTools() : [])
  ]);
  const commands = new DrizzleDeviceCommandStore(dbClient.db);
  const publish = (userId: string, type: string, payload: Record<string, unknown>) => {
    void publisher.publish(JARVIS_EVENTS_CHANNEL, JSON.stringify({ userId, type, payload })).catch(() => {});
  };
  // D6: session ends here reach the PC through the API's companion socket (jarvis.input_session)
  const inputSessions = new InputSessions(new DrizzleInputSessionStore(dbClient.db), { audit: (e) => jobs.audit(e), publish });
  const gateway = createJarvisGateway(config, undefined, quotaFromConfig(config, new DrizzleQuotaStore(dbClient.db)));
  const runner = new JobRunner({
    inputSessions,
    repo: jobs,
    gateway,
    tools: toolRegistry,
    // a skill Job sees only its pinned version's tools (stubbed in a dry run), rebuilt from the Job row on every advance
    toolsFor: skillToolsResolver({ repo: new DrizzleSkillRepository(dbClient.db), registry: toolRegistry }),
    permissions: new PermissionEngine(new DrizzlePermissionStore(dbClient.db)),
    modelLog,
    commands,
    companionDevice: companionDeviceResolver(new DrizzleAuthRepository(dbClient.db)),
    publish
  });

  const enqueue = (jobId: string) => registry.jarvisJobsQueue.add("advance", { jobId });

  // concurrency 1: one Job step at a time (see the JobRunner shortcut note)
  const worker = new Worker<JarvisJobData>(QUEUE_JARVIS_JOBS, async (job) => runner.advance(job.data.jobId), { connection, concurrency: 1 });
  worker.on("failed", (job, err) => console.error("Jarvis Job advance failed:", job?.data.jobId, err.message));

  // Claude's desktop: its own queue and worker, so a long desktop task never holds up Jobs
  const desktopStore = new DrizzleDesktopStore(dbClient.db);
  let desktopWorker: Worker<{ taskId: string }> | null = null;
  if (config.DESKTOP_AGENT_URL && config.DESKTOP_AGENT_TOKEN && config.ANTHROPIC_API_KEY) {
    const anthropic = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 120_000 });
    const quotaStore = new DrizzleQuotaStore(dbClient.db);
    const desktop = new DesktopRunner({
      store: desktopStore,
      agent: new HttpDesktopAgent(config.DESKTOP_AGENT_URL, config.DESKTOP_AGENT_TOKEN),
      model: async (body) => (await anthropic.beta.messages.create(body as unknown as Anthropic.Beta.MessageCreateParamsNonStreaming)) as unknown as ModelReply,
      maxSteps: config.DESKTOP_MAX_STEPS,
      dailyCapUsd: config.DESKTOP_DAILY_CENTS / 100,
      quota: { store: quotaStore, limits: quotaFromConfig(config, quotaStore)!.limits[`anthropic:${ANTHROPIC_MODEL}`]! },
      notify: async (userId, title, body, priority) => {
        await dispatcher.emit({ userId, category: "ai_summary", priority, title, body, deepLink: "nexus://desktop", sourceRef: { desktop: true } });
      }
    });
    // a task that was running when this process stopped can not be resumed: it ends as failed
    const interrupted = await desktopStore.failInterrupted();
    if (interrupted) console.warn(`Claude's desktop: ${interrupted} interrupted task(s) marked failed`);
    desktopWorker = new Worker<{ taskId: string }>(QUEUE_DESKTOP_TASKS, async (job) => desktop.run(job.data.taskId), { connection, concurrency: 1, lockDuration: 120_000 });
    desktopWorker.on("failed", (job, err) => console.error("Claude's desktop task failed:", job?.data.taskId, err.message));
  }

  // after a restart: everything that was moving gets moved again
  for (const id of await jobs.activeJobIds()) await enqueue(id);

  // approvals past their time: the Job continues and the model hears the action did not run
  const expiry = setInterval(() => {
    void jobs
      .expireApprovals(new Date())
      .then((ids) => Promise.all(ids.map(enqueue)))
      .catch((err: unknown) => console.error("Jarvis approval expiry failed:", err));
    // PC commands: lost leases go back to pending, unclaimed ones expire, silent running ones become uncertain
    void commands
      .sweep(new Date())
      .then((ids) => Promise.all(ids.map(enqueue)))
      .catch((err: unknown) => console.error("Jarvis device command sweep failed:", err));
    // control sessions past their 5 minutes, or approved and never started
    void inputSessions
      .sweep()
      .then((ids) => Promise.all(ids.map(enqueue)))
      .catch((err: unknown) => console.error("Jarvis input session sweep failed:", err));
  }, 15_000);
  expiry.unref();

  // M4: owners who switched dreaming on, with new chat messages; capped per owner per day inside Dreaming
  const dreaming = new Dreaming({ store: new DrizzleDreamStore(dbClient.db), memories: memoryStore, memory, gateway, modelLog, audit: (e) => jobs.audit(e) });
  const dreamTick = setInterval(() => {
    void dreaming.dreamDue().catch((err: unknown) => console.error("Jarvis dreaming tick failed:", err));
    void desktopStore.pruneScreenshots(new Date(Date.now() - SCREENSHOT_DAYS * 86_400_000)).catch(() => {});
  }, 60 * 60_000);
  dreamTick.unref();

  const shutdown = async (): Promise<void> => {
    clearInterval(expiry);
    clearInterval(dreamTick);
    await worker.close(); // waits for the running step to finish
    await desktopWorker?.close(true); // a desktop task can run for minutes: do not wait for it
    await registry.close();
    await publisher.quit();
    await connection.quit();
    await dbClient.close();
  };
  process.on("SIGINT", () => void shutdown().finally(() => process.exit(0)));
  process.on("SIGTERM", () => void shutdown().finally(() => process.exit(0)));
  console.log("jarvis-worker ready");
}

main().catch((err) => {
  console.error("Failed to start jarvis-worker:", err);
  process.exit(1);
});
