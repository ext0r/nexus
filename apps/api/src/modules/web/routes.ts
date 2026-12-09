import { JARVIS_CSS, JARVIS_JS } from "./jarvis.js";
import { CALENDAR_CSS, CALENDAR_JS } from "./calendar.js";
import { DESKTOP_CSS, DESKTOP_JS } from "./desktop.js";
import { TWOFACTOR_CSS, TWOFACTOR_JS } from "./twofactor.js";
import type { FastifyInstance } from "fastify";
import { LANDING_JS, LOGIN_JS, STATUS_JS } from "./scripts.js";
import { NEXUS_APP_ICON_180, NEXUS_APP_ICON_192, NEXUS_APP_ICON_512, NEXUS_ICO, NEXUS_MARK_SVG, NEXUS_WORDMARK_PNG } from "./brand.js";

const APP_ICONS = new Map<string, Buffer>([
  ["app-icon-180.png", NEXUS_APP_ICON_180],
  ["app-icon-192.png", NEXUS_APP_ICON_192],
  ["app-icon-512.png", NEXUS_APP_ICON_512]
]);

// home-screen install: opens the console full screen on the site's own ink
const WEB_MANIFEST = JSON.stringify({
  name: "Nexus",
  short_name: "Nexus",
  description: "Private command center: mail, packages, the PC and the VPS.",
  start_url: "/dashboard",
  scope: "/",
  display: "standalone",
  background_color: "#09070B",
  theme_color: "#09070B",
  icons: [
    { src: "/assets/brand/app-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
    { src: "/assets/brand/app-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" }
  ]
});
import { FONT_FILES } from "./fonts.js";
import { LANDING_NOSCRIPT_CSS, NEXUS_CSS } from "./styles.js";
import { renderLandingPage, renderLoginPage, renderStatusPage } from "./templates.js";

const WEB_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self' wss: ws:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

const MAIL_FRAME_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline' https:; img-src https: data: cid:; font-src https: data:; frame-ancestors 'self'; form-action 'none'";

export function registerWebRoutes(app: FastifyInstance): void {
  const sendHtml = (reply: import("fastify").FastifyReply, html: string) => {
    return reply
      .header("Content-Security-Policy", WEB_CSP)
      .header("Cache-Control", "no-store")
      .type("text/html; charset=utf-8")
      .send(html);
  };

  // Empty, script-free document that the console writes one email's sanitized HTML into.
  // Its own policy lets email styles and https images render; the console page itself stays strict.
  app.get("/mail-frame", async (_request, reply) => {
    return reply
      .header("Content-Security-Policy", MAIL_FRAME_CSP)
      .header("Cache-Control", "public, max-age=3600")
      .type("text/html; charset=utf-8")
      .send('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
  });

  app.get("/", async (_request, reply) => {
    return sendHtml(reply, renderLandingPage());
  });

  app.get("/status", async (_request, reply) => {
    return sendHtml(reply, renderStatusPage());
  });

  app.get("/login", async (_request, reply) => {
    return sendHtml(reply, renderLoginPage());
  });

  app.get("/dashboard", async (_request, reply) => {
    return sendHtml(reply, renderLoginPage());
  });

  app.get("/assets/nexus.css", async (_request, reply) => {
    return reply
      .header("Cache-Control", "public, max-age=300")
      .type("text/css; charset=utf-8")
      .send(NEXUS_CSS + JARVIS_CSS + CALENDAR_CSS + DESKTOP_CSS + TWOFACTOR_CSS);
  });

  app.get("/favicon.svg", async (_request, reply) => {
    return reply.header("Cache-Control", "public, max-age=86400").type("image/svg+xml").send(NEXUS_MARK_SVG);
  });

  app.get("/favicon.ico", async (_request, reply) => {
    return reply.header("Cache-Control", "public, max-age=86400").type("image/x-icon").send(NEXUS_ICO);
  });

  app.get("/assets/brand/nexus-wordmark.png", async (_request, reply) => {
    return reply.header("Cache-Control", "public, max-age=86400").type("image/png").send(NEXUS_WORDMARK_PNG);
  });

  app.get<{ Params: { file: string } }>("/assets/brand/:file", async (request, reply) => {
    const icon = APP_ICONS.get(request.params.file);
    if (!icon) return reply.code(404).send();
    return reply.header("Cache-Control", "public, max-age=86400").type("image/png").send(icon);
  });

  app.get("/apple-touch-icon.png", async (_request, reply) => {
    return reply.header("Cache-Control", "public, max-age=86400").type("image/png").send(NEXUS_APP_ICON_180);
  });

  app.get("/manifest.webmanifest", async (_request, reply) => {
    return reply.header("Cache-Control", "public, max-age=3600").type("application/manifest+json").send(WEB_MANIFEST);
  });

  app.get("/assets/landing-noscript.css", async (_request, reply) => {
    return reply
      .header("Cache-Control", "public, max-age=300")
      .type("text/css; charset=utf-8")
      .send(LANDING_NOSCRIPT_CSS);
  });

  app.get<{ Params: { file: string } }>("/assets/fonts/:file", async (request, reply) => {
    const font = FONT_FILES.get(request.params.file);
    if (!font) {
      return reply.code(404).send({ error: "Not found" });
    }
    return reply
      .header("Cache-Control", "public, max-age=31536000, immutable")
      .type("font/woff2")
      .send(font);
  });

  app.get("/assets/landing.js", async (_request, reply) => {
    return reply
      .header("Cache-Control", "public, max-age=300")
      .type("application/javascript; charset=utf-8")
      .send(LANDING_JS);
  });

  app.get("/assets/status.js", async (_request, reply) => {
    return reply
      .header("Cache-Control", "public, max-age=300")
      .type("application/javascript; charset=utf-8")
      .send(STATUS_JS);
  });

  app.get("/assets/login.js", async (_request, reply) => {
    return reply
      .header("Cache-Control", "public, max-age=300")
      .type("application/javascript; charset=utf-8")
      .send(LOGIN_JS + JARVIS_JS + CALENDAR_JS + DESKTOP_JS + TWOFACTOR_JS);
  });
}
