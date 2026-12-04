import type { FastifyInstance } from "fastify";
import { LANDING_JS, LOGIN_JS, STATUS_JS } from "./scripts.js";
import { NEXUS_ICO, NEXUS_MARK_SVG, NEXUS_WORDMARK_PNG } from "./brand.js";
import { FONT_FILES } from "./fonts.js";
import { LANDING_NOSCRIPT_CSS, NEXUS_CSS } from "./styles.js";
import { renderLandingPage, renderLoginPage, renderStatusPage } from "./templates.js";

const WEB_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' wss: ws:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

export function registerWebRoutes(app: FastifyInstance): void {
  const sendHtml = (reply: import("fastify").FastifyReply, html: string) => {
    return reply
      .header("Content-Security-Policy", WEB_CSP)
      .header("Cache-Control", "no-store")
      .type("text/html; charset=utf-8")
      .send(html);
  };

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
      .send(NEXUS_CSS);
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
      .send(LOGIN_JS);
  });
}
