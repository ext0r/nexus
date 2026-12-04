import { describe, expect, it, vi } from "vitest";
import type {
  AuthTokensResponse,
  NotificationItem,
  PackageDetail,
  PackageSummary
} from "@nexus/shared-types";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryMailRepository } from "../../../test/in-memory-mail-repository.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { InMemoryPackageRepository } from "../../../test/in-memory-package-repository.js";
import type { MailProviderAdapter } from "../../mail/providers/types.js";
import { MailSyncService } from "../../mail/sync.service.js";
import { NotificationDispatcher } from "../../notifications/dispatcher.js";
import { RealtimeHub } from "../../realtime/hub.js";
import { AmazonLogisticsAdapter } from "../carriers/amazon.adapter.js";
import { DhlCarrierAdapter } from "../carriers/dhl.adapter.js";
import { UpsCarrierAdapter } from "../carriers/ups.adapter.js";
import { detectCarrier, extractPackagesFromEmail } from "../detector.js";
import { PackageTrackingService } from "../tracking.service.js";

function createTestConfig(overrides: Record<string, string> = {}) {
  return loadConfig({
    NODE_ENV: "test",
    API_HOST: "127.0.0.1",
    API_PORT: "3001",
    LOG_LEVEL: "silent",
    DATABASE_URL: "postgresql://nexus:test@127.0.0.1:5432/nexus",
    REDIS_URL: "redis://127.0.0.1:6379",
    JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long",
    JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
    NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    ...overrides
  });
}

describe("Carrier auto-detection and email extraction", () => {
  it("identifies USPS, UPS, FedEx, DHL, Amazon Logistics, and fallback carriers", () => {
    expect(detectCarrier("1Z999AA10123456784").carrierCode).toBe("ups");
    expect(detectCarrier("9400111899223344556677").carrierCode).toBe("usps");
    expect(detectCarrier("784912345678").carrierCode).toBe("fedex");
    expect(detectCarrier("JD014600006753827591").carrierCode).toBe("dhl");
    expect(detectCarrier("TBA314159265358").carrierCode).toBe("amazon_logistics");
    expect(detectCarrier("CUSTOM12345").carrierCode).toBe("other");
  });

  it("extracts Amazon Logistics tracking and delivery milestones from email content", () => {
    const extracted = extractPackagesFromEmail({
      from: "shipment-tracking@amazon.com",
      subject: "Your Amazon package is out for delivery today",
      bodyText: "Track your order with tracking number TBA314159265358.",
      receivedAt: new Date("2026-12-02T14:00:00.000Z")
    });

    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.carrierCode).toBe("amazon_logistics");
    expect(extracted[0]?.trackingNumber).toBe("TBA314159265358");
    expect(extracted[0]?.status).toBe("out_for_delivery");
  });

  it("turns a USPS scan email into a real tracking step with place and expected date", () => {
    const [scan] = extractPackagesFromEmail({
      from: "USPS <auto-reply@usps.com>",
      subject: "USPS® Expected Delivery on Saturday, December 6, 2026 arriving by 9:00pm 9505512285216335799483",
      bodyText: `Tracking Number: 9505512285216335799483
        Expected Delivery on Saturday, December 6, 2026 arriving by 9:00pm
        Latest Update
        Your item arrived at our USPS facility in MIAMI FL DISTRIBUTION CENTER on December 4, 2026 at 3:12 am.
        The item is currently in transit to the destination.`,
      receivedAt: new Date("2026-12-04T08:20:00.000Z")
    });

    expect(scan?.carrierCode).toBe("usps");
    expect(scan?.status).toBe("in_transit");
    expect(scan?.eventDescription).toBe(
      "Your item arrived at our USPS facility in MIAMI FL DISTRIBUTION CENTER on December 4, 2026 at 3:12 am."
    );
    expect(scan?.eventLocation).toBe("MIAMI FL DISTRIBUTION CENTER");
    expect(scan?.estimatedDeliveryAt?.toISOString()).toBe("2026-12-06T12:00:00.000Z");

    const [accepted] = extractPackagesFromEmail({
      from: "auto-reply@usps.com",
      subject: "USPS® Tracking Update",
      bodyText: "Tracking Number: 9505512285216335799483. USPS is now in possession of your item as of 4:05 pm on December 2, 2026 in ORLANDO, FL 32801.",
      receivedAt: new Date("2026-12-02T21:10:00.000Z")
    });
    expect(accepted?.status).toBe("in_transit");
  });
});

describe("Free-first direct carrier adapters", () => {
  it("tracks DHL Unified API with DHL-API-Key header and handles unconfigured Amazon Logistics", async () => {
    const config = createTestConfig({ DHL_API_KEY: "dhl-free-key" });
    const dhlFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          shipments: [
            {
              status: { statusCode: "transit", description: "In transit to destination" },
              estimatedTimeOfDelivery: "2026-12-05T18:00:00Z",
              events: [
                {
                  timestamp: "2026-12-02T10:00:00Z",
                  statusCode: "transit",
                  description: "Processed at Leipzig Hub",
                  location: { address: { addressLocality: "Leipzig", countryCode: "DE" } }
                }
              ]
            }
          ]
        }),
        { status: 200 }
      );
    });

    const dhl = new DhlCarrierAdapter(config, dhlFetch as unknown as typeof fetch);
    expect(dhl.isConfigured()).toBe(true);
    const result = await dhl.track("JD014600006753827591");
    expect(result.status).toBe("in_transit");
    expect(result.events).toHaveLength(1);
    expect(result.events[0]?.location).toBe("Leipzig, DE");

    const amazon = new AmazonLogisticsAdapter();
    expect(amazon.isConfigured()).toBe(false);
    await expect(amazon.track("TBA314159265358")).rejects.toThrow();
  });

  it("authenticates with UPS OAuth and retrieves package events", async () => {
    const config = createTestConfig({
      UPS_CLIENT_ID: "ups-id",
      UPS_CLIENT_SECRET: "ups-secret"
    });
    const upsFetch = vi.fn(async (input: string | URL) => {
      const url = input.toString();
      if (url.includes("/oauth/token")) {
        return new Response(JSON.stringify({ access_token: "ups-token-1" }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          trackResponse: {
            shipment: [
              {
                package: [
                  {
                    currentStatus: { type: "D", description: "Delivered" },
                    activity: [
                      {
                        date: "20261202",
                        status: { type: "D", description: "Delivered Front Door" },
                        location: { address: { city: "Miami", stateProvince: "FL", countryCode: "US" } }
                      }
                    ]
                  }
                ]
              }
            ]
          }
        }),
        { status: 200 }
      );
    });

    const ups = new UpsCarrierAdapter(config, upsFetch as unknown as typeof fetch);
    const res = await ups.track("1Z999AA10123456784");
    expect(res.status).toBe("delivered");
    expect(res.events[0]?.location).toBe("Miami, FL, US");
  });
});

describe("Package Tracking HTTP API and MailSync integration", () => {
  it("supports manual package CRUD, custom labels, email-parsed Amazon tracking, and notifications", async () => {
    const config = createTestConfig();
    const authRepo = new InMemoryAuthRepository();
    const notificationRepo = new InMemoryNotificationRepository();
    const mailRepo = new InMemoryMailRepository();
    const packageRepo = new InMemoryPackageRepository();
    const realtimeHub = new RealtimeHub();
    const dispatcher = new NotificationDispatcher(notificationRepo, realtimeHub, []);

    const trackingService = new PackageTrackingService({
      packageRepo,
      adapters: [new AmazonLogisticsAdapter()],
      notificationDispatcher: dispatcher,
      realtimeHub
    });

    const fakeAdapter: MailProviderAdapter = {
      provider: "imap",
      async sync() {
        return {
          messages: [
            {
              providerThreadId: "amz-th-1",
              providerMessageId: "amz-msg-1",
              fromAddr: "shipment-tracking@amazon.com",
              toAddrs: ["xtor@example.com"],
              ccAddrs: [],
              subject: "Delivered: Mechanical Keyboard",
              bodyText: "Your package TBA987654321012 was delivered today.",
              bodyHtml: null,
              receivedAt: new Date("2026-12-02T19:00:00.000Z"),
              isRead: false,
              isStarred: false,
              isArchived: false,
              attachments: []
            }
          ],
          nextCursor: "1:1"
        };
      },
      async updateFlags() {
        return null;
      },
      async downloadAttachment() {
        return { data: Buffer.alloc(0) };
      }
    };

    const mailSyncService = new MailSyncService({
      config,
      mailRepo,
      adapters: [fakeAdapter],
      notificationDispatcher: dispatcher,
      realtimeHub,
      async onNewMessages(items) {
        for (const item of items) {
          await trackingService.ingestFromSyncedEmail(item);
        }
      }
    });

    const app = await buildApp({
      config,
      authRepo,
      notificationRepo,
      realtimeHub,
      mailRepo,
      mailSyncService,
      packageRepo,
      packageTrackingService: trackingService,
      healthChecker: {
        async checkDatabase() {
          return "ok";
        },
        async checkRedis() {
          return "ok";
        }
      }
    });

    try {
      await app.inject({
        method: "POST",
        url: "/api/v1/auth/bootstrap",
        payload: {
          username: "xtor",
          displayName: "XTor",
          password: "StrongNexusPassword!2026"
        }
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "xtor", password: "StrongNexusPassword!2026" }
      });
      const token = login.json<AuthTokensResponse>().accessToken;
      const authHeader = { authorization: `Bearer ${token}` };

      // 1. Add manual UPS tracking entry (unconfigured direct API falls back cleanly)
      const createRes = await app.inject({
        method: "POST",
        url: "/api/v1/packages",
        headers: authHeader,
        payload: {
          trackingNumber: "1Z999AA10123456784",
          customLabel: "RTX 4070 Cable"
        }
      });
      expect(createRes.statusCode).toBe(201);
      const createdPkg = createRes.json<{ package: PackageSummary }>().package;
      expect(createdPkg.carrierCode).toBe("ups");
      expect(createdPkg.trackingSource).toBe("email_parsed");

      // 2. Connect IMAP account & sync email containing Amazon TBA delivery
      const imapConnect = await app.inject({
        method: "POST",
        url: "/api/v1/mail/accounts/imap",
        headers: authHeader,
        payload: {
          emailAddress: "xtor@example.com",
          displayName: "Personal IMAP",
          host: "imap.example.com",
          port: 993,
          secure: true,
          username: "xtor@example.com",
          password: "imap-password"
        }
      });
      const accountId = imapConnect.json<{ account: { id: string } }>().account.id;
      await app.inject({
        method: "POST",
        url: `/api/v1/mail/accounts/${accountId}/sync`,
        headers: authHeader
      });

      const listRes = await app.inject({
        method: "GET",
        url: "/api/v1/packages",
        headers: authHeader
      });
      expect(listRes.statusCode).toBe(200);
      const list = listRes.json<{ packages: PackageSummary[] }>().packages;
      expect(list).toHaveLength(2);
      const amzPkg = list.find((p) => p.trackingNumber === "TBA987654321012");
      expect(amzPkg).toBeDefined();
      expect(amzPkg?.status).toBe("delivered");
      expect(amzPkg?.trackingSource).toBe("email_parsed");

      const detailRes = await app.inject({
        method: "GET",
        url: `/api/v1/packages/${amzPkg!.id}`,
        headers: authHeader
      });
      expect(detailRes.statusCode).toBe(200);
      expect(detailRes.json<PackageDetail>().events).toHaveLength(1);

      const patchRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/packages/${amzPkg!.id}`,
        headers: authHeader,
        payload: { customLabel: "Keychron Keyboard", isArchived: true }
      });
      expect(patchRes.statusCode).toBe(200);
      expect(patchRes.json<{ package: PackageSummary }>().package.isArchived).toBe(true);

      const notifRes = await app.inject({
        method: "GET",
        url: "/api/v1/notifications",
        headers: authHeader
      });
      const categories = notifRes
        .json<{ notifications: NotificationItem[] }>()
        .notifications.map((n) => n.category);
      expect(categories).toContain("package_delivered");
    } finally {
      await app.close();
    }
  });
});
