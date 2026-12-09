import { describe, expect, it } from "vitest";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";

function createTestConfig() {
  return loadConfig({
    NODE_ENV: "test",
    API_HOST: "127.0.0.1",
    API_PORT: "3001",
    LOG_LEVEL: "silent",
    DATABASE_URL: "postgresql://nexus:test@127.0.0.1:5432/nexus",
    REDIS_URL: "redis://127.0.0.1:6379",
    JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long",
    JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
    NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  });
}

describe("Nexus public web routes and design hygiene", () => {
  it("serves landing, fleet status, and console/login HTML and static assets cleanly with strict CSP and antislop compliance", async () => {
    const app = await buildApp({
      config: createTestConfig(),
      authRepo: new InMemoryAuthRepository(),
      notificationRepo: new InMemoryNotificationRepository(),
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
      const htmlPages = [
        { path: "/", title: "Nexus | Personal Command Center", expectedText: "/login" },
        { path: "/status", title: "System Status | Nexus", expectedText: "/api/v1/status/public" },
        { path: "/login", title: "Console & Sign In | Nexus", expectedText: "First-time setup" },
        { path: "/dashboard", title: "Console & Sign In | Nexus", expectedText: "Connected Accounts" }
      ];

      for (const page of htmlPages) {
        const res = await app.inject({ method: "GET", url: page.path });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toContain("text/html");
        expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
        expect(res.headers["content-security-policy"]).toContain("wss:");

        const html = res.body;
        expect(html).toContain("<!DOCTYPE html>");
        expect(html).toContain('<html lang="en">');
        expect(html).toContain(`<title>${page.title}</title>`);
        expect(html).toContain('<main id="main"');
        expect(html).toContain("</h1>");
        expect(html).toContain(page.expectedText);
        // Zero em dashes, zero inline script execution, zero inline styles
        expect(html).not.toContain("\u2014");
        expect(html).not.toMatch(/style="/);
        expect(html).not.toMatch(/<script(?![^>]*src=)/);
      }

      const cssRes = await app.inject({ method: "GET", url: "/assets/nexus.css" });
      expect(cssRes.statusCode).toBe(200);
      expect(cssRes.headers["content-type"]).toContain("text/css");
      expect(cssRes.body).toContain("prefers-reduced-motion");
      expect(cssRes.body).toContain("min-height: 44px");

      const noscriptRes = await app.inject({ method: "GET", url: "/assets/landing-noscript.css" });
      expect(noscriptRes.statusCode).toBe(200);
      expect(noscriptRes.headers["content-type"]).toContain("text/css");

      for (const font of ["/assets/fonts/plus-jakarta-sans-latin.woff2", "/assets/fonts/libre-caslon-display-latin.woff2"]) {
        const fontRes = await app.inject({ method: "GET", url: font });
        expect(fontRes.statusCode).toBe(200);
        expect(fontRes.headers["content-type"]).toContain("font/woff2");
        expect(fontRes.rawPayload.subarray(0, 4).toString("latin1")).toBe("wOF2");
      }
      const faviconSvg = await app.inject({ method: "GET", url: "/favicon.svg" });
      expect(faviconSvg.statusCode).toBe(200);
      expect(faviconSvg.headers["content-type"]).toContain("image/svg+xml");
      expect(faviconSvg.body).toContain("#8F7BFE");
      expect(faviconSvg.body).toContain("linearGradient");
      const faviconIco = await app.inject({ method: "GET", url: "/favicon.ico" });
      expect(faviconIco.statusCode).toBe(200);
      expect(faviconIco.rawPayload.subarray(0, 4).toString("hex")).toBe("00000100");
      const wordmark = await app.inject({ method: "GET", url: "/assets/brand/nexus-wordmark.png" });
      expect(wordmark.statusCode).toBe(200);
      expect(wordmark.rawPayload.subarray(1, 4).toString()).toBe("PNG");
      for (const url of ["/assets/brand/app-icon-192.png", "/assets/brand/app-icon-512.png", "/apple-touch-icon.png"]) {
        const icon = await app.inject({ method: "GET", url });
        expect(icon.statusCode).toBe(200);
        expect(icon.rawPayload.subarray(1, 4).toString()).toBe("PNG");
      }
      expect((await app.inject({ method: "GET", url: "/assets/brand/__proto__" })).statusCode).toBe(404);
      const manifest = await app.inject({ method: "GET", url: "/manifest.webmanifest" });
      expect(manifest.json<{ start_url: string; display: string }>()).toMatchObject({ start_url: "/dashboard", display: "standalone" });

      const missingFont = await app.inject({ method: "GET", url: "/assets/fonts/__proto__" });
      expect(missingFont.statusCode).toBe(404);

      for (const asset of ["/assets/landing.js", "/assets/status.js", "/assets/login.js"]) {
        const jsRes = await app.inject({ method: "GET", url: asset });
        expect(jsRes.statusCode).toBe(200);
        expect(jsRes.headers["content-type"]).toContain("application/javascript");
        expect(jsRes.body).not.toContain("\u2014");
      }

      // M6: the Jarvis workspace ships with the console: its view, its rail entry and its script
      const consolePage = await app.inject({ method: "GET", url: "/login" });
      expect(consolePage.body).toContain('id="view-jarvis"');
      expect(consolePage.body).toContain('data-view="jarvis"');
      const consoleJs = (await app.inject({ method: "GET", url: "/assets/login.js" })).body;
      expect(consoleJs).toContain("async function loadJarvisData()");
      expect(consoleJs).not.toContain("innerHTML ="); // server data goes in as text only
      expect((await app.inject({ method: "GET", url: "/assets/nexus.css" })).body).toContain(".jv-tabs");

      // email frame: styles and https images allowed, scripts never, only framable by the console itself
      const frame = await app.inject({ method: "GET", url: "/mail-frame" });
      expect(frame.statusCode).toBe(200);
      const frameCsp = String(frame.headers["content-security-policy"]);
      expect(frameCsp).toContain("script-src 'none'");
      expect(frameCsp).toContain("frame-ancestors 'self'");
      expect(frame.body).not.toContain("<script");
    } finally {
      await app.close();
    }
  });
});
