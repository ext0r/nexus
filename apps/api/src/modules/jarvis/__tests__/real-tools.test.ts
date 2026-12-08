import { describe, expect, it } from "vitest";
import { loadConfig } from "../../../config/env.js";
import { InMemoryMailRepository } from "../../../test/in-memory-mail-repository.js";
import { InMemoryPackageRepository } from "../../../test/in-memory-package-repository.js";
import { InMemoryReminderRepository } from "../../../test/in-memory-reminder-repository.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { Assistant, ASSISTANT_TOOLS } from "../../assistant/assistant.js";
import { NotificationDispatcher } from "../../notifications/dispatcher.js";
import { AmazonLogisticsAdapter } from "../../packages/carriers/amazon.adapter.js";
import { PackageTrackingService } from "../../packages/tracking.service.js";
import { RealtimeHub } from "../../realtime/hub.js";
import { assistantTools, ToolRegistry } from "../tools.js";
import { PermissionEngine } from "../permissions.js";
import { InMemoryPermissionStore } from "../../../test/in-memory-jarvis-jobs.js";

const config = loadConfig({
  NODE_ENV: "test", DATABASE_URL: "postgres://x", REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "a".repeat(32), JWT_REFRESH_SECRET: "b".repeat(32), NEXUS_ENCRYPTION_KEY: "c".repeat(64)
});

async function realTools() {
  const mailRepo = new InMemoryMailRepository();
  const packageRepo = new InMemoryPackageRepository();
  const reminderRepo = new InMemoryReminderRepository();
  const hub = new RealtimeHub();
  const trackingService = new PackageTrackingService({
    packageRepo, adapters: [new AmazonLogisticsAdapter()], notificationDispatcher: new NotificationDispatcher(new InMemoryNotificationRepository(), hub, []), realtimeHub: hub
  });
  const account = await mailRepo.createOrUpdateAccount({ userId: "u1", provider: "gmail", emailAddress: "me@example.com", displayName: "Me", credentialsEnc: "x", notifyMode: "all" });
  const { threadId } = await mailRepo.upsertSyncedMessage({
    accountId: account.id, providerThreadId: "t1", providerMessageId: "m1", fromAddr: "shop@example.com", toAddrs: ["me@example.com"], ccAddrs: [],
    subject: "Deals", snippet: "Deals", bodyText: "Deals", bodyHtmlSanitized: null, receivedAt: new Date(), isRead: false, isStarred: false, isArchived: false,
    category: "newsletters", attachments: []
  });
  const assistant = new Assistant({ config, mailRepo, packageRepo, trackingService, reminderRepo });
  return { registry: new ToolRegistry(assistantTools({ assistant, mailRepo, packageRepo, reminderRepo })), threadId };
}

describe("Jarvis tools over the real assistant", () => {
  it("uses the assistant's own schemas and keeps PC control out", async () => {
    const { registry } = await realTools();
    for (const t of registry.list()) expect(t.parameters).toBe(ASSISTANT_TOOLS.find((a) => a.function.name === t.id)!.function.parameters);
    expect(registry.list().map((t) => t.id)).not.toEqual(expect.arrayContaining(["power"]));
    expect(registry.list().filter((t) => t.sideEffect).map((t) => t.id)).toEqual(["update_email", "track_package", "add_reminder"]);
  });

  it("each change really happens and its read-back confirms it", async () => {
    const { registry, threadId } = await realTools();
    const cases: Array<[string, Record<string, unknown>]> = [
      ["update_email", { thread_id: threadId, read: true, archived: true, starred: true }],
      ["track_package", { tracking_number: " tba 123456789012 ", label: "Keyboard" }],
      ["add_reminder", { title: "  Call the bank ", dueAt: new Date(Date.now() + 3_600_000).toISOString() }]
    ];
    for (const [id, args] of cases) {
      const tool = registry.get(id)!;
      const result = await tool.run("u1", args);
      expect(result, id).not.toHaveProperty("error");
      expect(await tool.verify!("u1", args, result), id).toMatchObject({ ok: true });
    }
  });

  it("the read-back says no when nothing changed", async () => {
    const { registry, threadId } = await realTools();
    expect(await registry.get("update_email")!.verify!("u1", { thread_id: threadId, archived: true }, {})).toMatchObject({ ok: false });
    expect(await registry.get("add_reminder")!.verify!("u1", { title: "x", dueAt: new Date().toISOString() }, {})).toMatchObject({ ok: false });
    expect(await registry.get("update_email")!.verify!("intruder", { thread_id: threadId, archived: false }, {})).toMatchObject({ ok: false });
  });

  it("revoking pc:read blocks overview, which would otherwise return PC data", async () => {
    const { registry } = await realTools();
    const store = new InMemoryPermissionStore();
    const engine = new PermissionEngine(store);
    const overview = registry.get("overview")!;
    expect(await engine.decide("u1", overview)).toEqual({ kind: "allow" });
    await store.setLevel("u1", "pc:read", 0);
    expect(await engine.decide("u1", overview)).toEqual({ kind: "deny", reason: "The owner revoked pc:read, and this tool returns pc:read data." });
    expect(await engine.decide("u1", registry.get("search_mail")!)).toEqual({ kind: "allow" });
  });
});
