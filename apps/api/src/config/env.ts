import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { parseRoutes } from "../modules/jarvis/gateway.js";

const EnvSchema = Type.Object({
  NODE_ENV: Type.Union([
    Type.Literal("development"),
    Type.Literal("test"),
    Type.Literal("production")
  ]),
  API_HOST: Type.String({ minLength: 1 }),
  API_PORT: Type.Number({ minimum: 1, maximum: 65535 }),
  LOG_LEVEL: Type.Union([
    Type.Literal("fatal"),
    Type.Literal("error"),
    Type.Literal("warn"),
    Type.Literal("info"),
    Type.Literal("debug"),
    Type.Literal("trace"),
    Type.Literal("silent")
  ]),
  DATABASE_URL: Type.String({ minLength: 1 }),
  REDIS_URL: Type.String({ minLength: 1 }),
  JWT_ACCESS_SECRET: Type.String({ minLength: 32 }),
  JWT_REFRESH_SECRET: Type.String({ minLength: 32 }),
  NEXUS_ENCRYPTION_KEY: Type.String({ pattern: "^[0-9a-fA-F]{64}$" }),
  NEXUS_ENCRYPTION_KEY_VERSION: Type.Number({ minimum: 1 }),
  NTFY_ENABLED: Type.Boolean(),
  NTFY_BASE_URL: Type.String(),
  NTFY_TOPIC: Type.String(),
  NTFY_TOKEN: Type.String(),
  WEB_PUSH_VAPID_PUBLIC_KEY: Type.String(),
  WEB_PUSH_VAPID_PRIVATE_KEY: Type.String(),
  WEB_PUSH_SUBJECT: Type.String(),
  APNS_ENABLED: Type.Boolean(),
  API_PUBLIC_URL: Type.String(),
  OPENROUTER_API_KEY: Type.String(),
  OPENROUTER_MODELS: Type.Array(Type.String()),
  JARVIS_MODELS: Type.Array(Type.String()),
  JARVIS_MODEL_ROUTES: Type.Array(Type.Object({ provider: Type.String({ minLength: 1 }), model: Type.String({ minLength: 1 }) }), { minItems: 1 }),
  OPENROUTER_BASE_URL: Type.String({ minLength: 1 }),
  AGENTROUTER_BASE_URL: Type.String({ minLength: 1 }),
  AGENTROUTER_API_KEY: Type.String(),
  GOOGLE_AI_BASE_URL: Type.String({ minLength: 1 }),
  GOOGLE_AI_API_KEY: Type.String(),
  ANTHROPIC_API_KEY: Type.String(),
  JARVIS_ANTHROPIC_RPD: Type.Number({ minimum: 0 }),
  JARVIS_ANTHROPIC_RPM: Type.Number({ minimum: 0 }),
  JARVIS_ANTHROPIC_TPM: Type.Number({ minimum: 0 }),
  JARVIS_COMPANION_ENABLED: Type.Boolean(),
  JARVIS_QUOTA_ROUTE: Type.String(),
  JARVIS_QUOTA_RPD: Type.Number({ minimum: 0 }),
  JARVIS_QUOTA_RPM: Type.Number({ minimum: 0 }),
  JARVIS_QUOTA_TPM: Type.Number({ minimum: 0 }),
  JARVIS_QUOTA_INTERACTIVE_RESERVE: Type.Number({ minimum: 0, maximum: 1 }),
  JARVIS_VISION_ROUTES: Type.Array(Type.Object({ provider: Type.String({ minLength: 1 }), model: Type.String({ minLength: 1 }) })),
  JARVIS_EMBEDDING_MODEL: Type.String(),
  JARVIS_LLM_TIMEOUT_MS: Type.Number({ minimum: 1000 }),
  ELEVENLABS_API_KEY: Type.String(),
  ELEVENLABS_VOICE_ID: Type.String(),
  ELEVENLABS_MODEL: Type.String(),
  ELEVENLABS_STT_MODEL: Type.String(),
  JARVIS_VOICE_SPEED: Type.Number({ minimum: 0.7, maximum: 1.2 }),
  INFOBIP_API_KEY: Type.String(),
  INFOBIP_BASE_URL: Type.String(),
  INFOBIP_SMS_FROM: Type.String(),
  OWNER_PHONE_NUMBER: Type.String(),
  OWNER_PHONE_NUMBER_2: Type.String(),
  SMS_INBOUND_SECRET: Type.String(),
  DIAL_AUDIO_SECRET: Type.String(),
  DIAL_API_KEY: Type.String(),
  DIAL_FROM_NUMBER: Type.String(),
  PHONE_PIN: Type.String(),
  PHONE_AUTO_CALL: Type.Boolean(),
  PHONE_CALL_TIME: Type.String(),
  PHONE_CALL_TZ: Type.String(),
  DESKTOP_AGENT_URL: Type.String(),
  DESKTOP_AGENT_TOKEN: Type.String(),
  DESKTOP_DAILY_CENTS: Type.Integer({ minimum: 0 }),
  DESKTOP_MAX_STEPS: Type.Integer({ minimum: 1, maximum: 200 }),
  CALL_TIMES: Type.Array(Type.String()),
  CALL_TZ: Type.String(),
  BRIEFING_HOUR: Type.Number({ minimum: -1, maximum: 23 }),
  BRIEFING_TZ: Type.String(),
  GMAIL_CLIENT_ID: Type.String(),
  GMAIL_CLIENT_SECRET: Type.String(),
  MSGRAPH_CLIENT_ID: Type.String(),
  MSGRAPH_CLIENT_SECRET: Type.String(),
  MAIL_WEBHOOK_SECRET: Type.String(),
  USPS_CLIENT_ID: Type.String(),
  USPS_CLIENT_SECRET: Type.String(),
  UPS_CLIENT_ID: Type.String(),
  UPS_CLIENT_SECRET: Type.String(),
  FEDEX_CLIENT_ID: Type.String(),
  FEDEX_CLIENT_SECRET: Type.String(),
  DHL_API_KEY: Type.String(),
  CORS_ORIGINS: Type.Array(Type.String())
});

export type AppConfig = Static<typeof EnvSchema>;

function parseBoolean(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value.trim() === "") {
    return defaultValue;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") {
    return true;
  }
  if (normalized === "false" || normalized === "0") {
    return false;
  }
  throw new Error(`Invalid boolean environment value: ${value}`);
}

function parseNumber(value: string | undefined, defaultValue: number, name: string): number {
  if (value === undefined || value.trim() === "") {
    return defaultValue;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) {
    throw new Error(`Invalid integer environment variable ${name}: ${value}`);
  }
  return parsed;
}

export function loadConfig(envSource: Record<string, string | undefined> = process.env): AppConfig {
  const candidate = {
    NODE_ENV: envSource.NODE_ENV ?? "development",
    API_HOST: envSource.API_HOST ?? "127.0.0.1",
    API_PORT: parseNumber(envSource.API_PORT, 3001, "API_PORT"),
    LOG_LEVEL: envSource.LOG_LEVEL ?? "info",
    DATABASE_URL: envSource.DATABASE_URL ?? "",
    REDIS_URL: envSource.REDIS_URL ?? "",
    JWT_ACCESS_SECRET: envSource.JWT_ACCESS_SECRET ?? "",
    JWT_REFRESH_SECRET: envSource.JWT_REFRESH_SECRET ?? "",
    NEXUS_ENCRYPTION_KEY: envSource.NEXUS_ENCRYPTION_KEY ?? "",
    NEXUS_ENCRYPTION_KEY_VERSION: parseNumber(
      envSource.NEXUS_ENCRYPTION_KEY_VERSION,
      1,
      "NEXUS_ENCRYPTION_KEY_VERSION"
    ),
    NTFY_ENABLED: parseBoolean(envSource.NTFY_ENABLED, false),
    NTFY_BASE_URL: envSource.NTFY_BASE_URL ?? "",
    NTFY_TOPIC: envSource.NTFY_TOPIC ?? "",
    NTFY_TOKEN: envSource.NTFY_TOKEN ?? "",
    WEB_PUSH_VAPID_PUBLIC_KEY: envSource.WEB_PUSH_VAPID_PUBLIC_KEY ?? "",
    WEB_PUSH_VAPID_PRIVATE_KEY: envSource.WEB_PUSH_VAPID_PRIVATE_KEY ?? "",
    WEB_PUSH_SUBJECT: envSource.WEB_PUSH_SUBJECT ?? "",
    APNS_ENABLED: parseBoolean(envSource.APNS_ENABLED, false),
    API_PUBLIC_URL: envSource.API_PUBLIC_URL ?? "http://127.0.0.1:3001",
    OPENROUTER_API_KEY: envSource.OPENROUTER_API_KEY ?? "",
    // first is preferred; OpenRouter falls through the rest if it fails (for example no credit left)
    OPENROUTER_MODELS: (envSource.OPENROUTER_MODELS ?? envSource.OPENROUTER_DEFAULT_MODEL ?? "qwen/qwen4-35b-a3b,nvidia/nemotron-3-ultra-550b-a55b:free")
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean),
    // voice questions go to Claude Haiku 5.5 first; if it fails, these OpenRouter models, then OPENROUTER_MODELS
    JARVIS_MODELS: (envSource.JARVIS_MODELS ?? "").split(",").map((m) => m.trim()).filter(Boolean),
    // Jarvis agent platform (typed chat, Jobs, dreaming): provider:model routes, tried in order. Owner's routing
    // (2026-12-09): Claude Haiku 5.5 is for voice only, so Qwen first, then Gemini (free tier); GPT only via AgentRouter.
    JARVIS_MODEL_ROUTES: parseRoutes(
      envSource.JARVIS_MODEL_ROUTES || "openrouter:qwen/qwen4-35b-a3b,google:gemini-4-hydrogen,agentrouter:gpt-6.2-sol"
    ),
    OPENROUTER_BASE_URL: (envSource.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/+$/, ""),
    AGENTROUTER_BASE_URL: (envSource.AGENTROUTER_BASE_URL || "https://agentrouter.org/v1").replace(/\/+$/, ""),
    AGENTROUTER_API_KEY: envSource.AGENTROUTER_API_KEY ?? "",
    GOOGLE_AI_BASE_URL: (envSource.GOOGLE_AI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai").replace(/\/+$/, ""),
    GOOGLE_AI_API_KEY: envSource.GOOGLE_AI_API_KEY ?? "",
    ANTHROPIC_API_KEY: envSource.ANTHROPIC_API_KEY ?? "",
    // paid Haiku route: requests reserved in Postgres before they are sent, so spend has a ceiling
    // (300/day of a typical Jarvis request is well under $1/day at Haiku 5.5's published prices)
    JARVIS_ANTHROPIC_RPD: parseNumber(envSource.JARVIS_ANTHROPIC_RPD, 300, "JARVIS_ANTHROPIC_RPD"),
    JARVIS_ANTHROPIC_RPM: parseNumber(envSource.JARVIS_ANTHROPIC_RPM, 20, "JARVIS_ANTHROPIC_RPM"),
    JARVIS_ANTHROPIC_TPM: parseNumber(envSource.JARVIS_ANTHROPIC_TPM, 400_000, "JARVIS_ANTHROPIC_TPM"),
    // Gemini free tier. PROVISIONAL caps until the owner reads the real ones in AI Studio (ai.dev/rate-limit):
    // 15/day assumes the reported 20/day applies. Every attempt counts, 503s included.
    // desktop companion routes; off until the owner turns them on (kill switch without a deploy)
    JARVIS_COMPANION_ENABLED: parseBoolean(envSource.JARVIS_COMPANION_ENABLED, false),
    JARVIS_QUOTA_ROUTE: envSource.JARVIS_QUOTA_ROUTE ?? "google:gemini-4-hydrogen",
    JARVIS_QUOTA_RPD: parseNumber(envSource.JARVIS_QUOTA_RPD, 15, "JARVIS_QUOTA_RPD"),
    JARVIS_QUOTA_RPM: parseNumber(envSource.JARVIS_QUOTA_RPM, 5, "JARVIS_QUOTA_RPM"),
    JARVIS_QUOTA_TPM: parseNumber(envSource.JARVIS_QUOTA_TPM, 250_000, "JARVIS_QUOTA_TPM"),
    JARVIS_QUOTA_INTERACTIVE_RESERVE: parseNumber(envSource.JARVIS_QUOTA_INTERACTIVE_RESERVE, 0.2, "JARVIS_QUOTA_INTERACTIVE_RESERVE"),
    // image requests only; free OpenRouter vision models verified live (docs/JARVIS_PROVIDER_DIAGNOSTICS.md)
    JARVIS_VISION_ROUTES: parseRoutes(
      envSource.JARVIS_VISION_ROUTES ||
        "openrouter:nvidia/nemotron-3.5-super-vl:free,openrouter:google/gemma-4-26b-a4b-it:free,openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free,openrouter:openrouter/free"
    ),
    // free on OpenRouter (2048 dims, checked 2026-12-08); empty turns memory embeddings off (keyword + recency only)
    JARVIS_EMBEDDING_MODEL: envSource.JARVIS_EMBEDDING_MODEL ?? "nvidia/nemotron-3.5-embed-1b:free",
    JARVIS_LLM_TIMEOUT_MS: parseNumber(envSource.JARVIS_LLM_TIMEOUT_MS, 60_000, "JARVIS_LLM_TIMEOUT_MS"),
    ELEVENLABS_API_KEY: envSource.ELEVENLABS_API_KEY ?? "",
    ELEVENLABS_VOICE_ID: envSource.ELEVENLABS_VOICE_ID ?? "",
    ELEVENLABS_MODEL: envSource.ELEVENLABS_MODEL ?? "eleven_turbo_v2_5",
    ELEVENLABS_STT_MODEL: envSource.ELEVENLABS_STT_MODEL ?? "scribe_v2",
    // ElevenLabs speaking rate for Jarvis (1 = the voice as recorded); its other saved settings are kept
    JARVIS_VOICE_SPEED: Math.min(1.2, Math.max(0.7, Number(envSource.JARVIS_VOICE_SPEED ?? "1.15") || 1.15)),
    // Jarvis messages the owner only at these local times, and only about deliveries and urgent payments.
    // Urgent alerts always go out as push notifications; with these Infobip settings they are also texted.
    INFOBIP_API_KEY: envSource.INFOBIP_API_KEY ?? "",
    INFOBIP_BASE_URL: envSource.INFOBIP_BASE_URL ?? "",
    INFOBIP_SMS_FROM: envSource.INFOBIP_SMS_FROM ?? "",
    OWNER_PHONE_NUMBER: envSource.OWNER_PHONE_NUMBER ?? "",
    // the owner's second phone: Jarvis calls it when Dial refuses the first, and takes calls from it
    OWNER_PHONE_NUMBER_2: envSource.OWNER_PHONE_NUMBER_2 ?? "",
    // texting Jarvis: Infobip forwards inbound SMS to /api/v1/sms/inbound/<this secret>; empty = off
    SMS_INBOUND_SECRET: envSource.SMS_INBOUND_SECRET ?? "",
    // phoning Jarvis through Dial's audio pipe (wss://<host>/api/v1/phone/dial/<call_id>); empty secret = off
    DIAL_AUDIO_SECRET: envSource.DIAL_AUDIO_SECRET ?? "",
    // Jarvis calling the owner: Dial API key and the Dial number to call from; empty = no outbound calls
    DIAL_API_KEY: envSource.DIAL_API_KEY ?? "",
    DIAL_FROM_NUMBER: envSource.DIAL_FROM_NUMBER ?? "",
    // the digits the owner keys in (then #) when phoning Jarvis; empty = Jarvis refuses calls in
    PHONE_PIN: (envSource.PHONE_PIN ?? "").replace(/\D/g, ""),
    // Jarvis phones the owner once a day, only when something SUPER urgent came in (see urgent-phone-call.ts)
    PHONE_AUTO_CALL: parseBoolean(envSource.PHONE_AUTO_CALL, true),
    PHONE_CALL_TIME: /^([01]\d|2[0-3]):[0-5]\d$/.test(envSource.PHONE_CALL_TIME ?? "") ? envSource.PHONE_CALL_TIME! : "12:00",
    // GMT-4 all year (IANA names it Etc/GMT+4: the sign is inverted)
    PHONE_CALL_TZ: envSource.PHONE_CALL_TZ || "Etc/GMT+4",
    // Claude's desktop (infra/desktop): the agent inside the container; empty = off
    DESKTOP_AGENT_URL: (envSource.DESKTOP_AGENT_URL ?? "").replace(/\/+$/, ""),
    DESKTOP_AGENT_TOKEN: envSource.DESKTOP_AGENT_TOKEN ?? "",
    // what Claude's desktop may spend on Haiku per day (UTC), in US cents; and model turns per task
    DESKTOP_DAILY_CENTS: parseNumber(envSource.DESKTOP_DAILY_CENTS, 100, "DESKTOP_DAILY_CENTS"),
    DESKTOP_MAX_STEPS: parseNumber(envSource.DESKTOP_MAX_STEPS, 40, "DESKTOP_MAX_STEPS"),
    CALL_TIMES: (envSource.CALL_TIMES ?? "12:30,17:00").split(",").map((t) => t.trim()).filter((t) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(t)),
    CALL_TZ: envSource.CALL_TZ ?? envSource.BRIEFING_TZ ?? "UTC",
    // daily assistant summary pushed to the owner; -1 turns it off
    BRIEFING_HOUR: parseNumber(envSource.BRIEFING_HOUR, 8, "BRIEFING_HOUR"),
    BRIEFING_TZ: envSource.BRIEFING_TZ ?? "UTC",
    GMAIL_CLIENT_ID: envSource.GMAIL_CLIENT_ID ?? "",
    GMAIL_CLIENT_SECRET: envSource.GMAIL_CLIENT_SECRET ?? "",
    MSGRAPH_CLIENT_ID: envSource.MSGRAPH_CLIENT_ID ?? "",
    MSGRAPH_CLIENT_SECRET: envSource.MSGRAPH_CLIENT_SECRET ?? "",
    MAIL_WEBHOOK_SECRET: envSource.MAIL_WEBHOOK_SECRET ?? "",
    USPS_CLIENT_ID: envSource.USPS_CLIENT_ID ?? "",
    USPS_CLIENT_SECRET: envSource.USPS_CLIENT_SECRET ?? "",
    UPS_CLIENT_ID: envSource.UPS_CLIENT_ID ?? "",
    UPS_CLIENT_SECRET: envSource.UPS_CLIENT_SECRET ?? "",
    FEDEX_CLIENT_ID: envSource.FEDEX_CLIENT_ID ?? "",
    FEDEX_CLIENT_SECRET: envSource.FEDEX_CLIENT_SECRET ?? "",
    DHL_API_KEY: envSource.DHL_API_KEY ?? "",
    CORS_ORIGINS: (envSource.CORS_ORIGINS ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
  };

  // privacy switch: Google's free tier may use prompts to improve its products; off removes every google route
  if (!parseBoolean(envSource.JARVIS_GOOGLE_FREE_TIER, true)) {
    candidate.JARVIS_MODEL_ROUTES = candidate.JARVIS_MODEL_ROUTES.filter((r) => r.provider !== "google");
    candidate.JARVIS_VISION_ROUTES = candidate.JARVIS_VISION_ROUTES.filter((r) => r.provider !== "google");
    if (candidate.JARVIS_MODEL_ROUTES.length === 0) throw new Error("Invalid Nexus API configuration: JARVIS_GOOGLE_FREE_TIER=false leaves no Jarvis model route.");
  }
  // the owner's rule: GPT models never go through OpenRouter (its key must not be used for them)
  const allRoutes = [...candidate.JARVIS_MODEL_ROUTES, ...candidate.JARVIS_VISION_ROUTES];
  const gptOnOpenRouter = allRoutes.find((r) => r.provider === "openrouter" && /(^|\/)(gpt|o\d)/i.test(r.model));
  if (gptOnOpenRouter) {
    throw new Error(`Invalid Nexus API configuration: a Jarvis route sends ${gptOnOpenRouter.model} through OpenRouter; GPT models go through agentrouter only.`);
  }
  const unknownProvider = allRoutes.find((r) => !["anthropic", "openrouter", "agentrouter", "google"].includes(r.provider));
  if (unknownProvider) {
    throw new Error(`Invalid Nexus API configuration: unknown Jarvis provider "${unknownProvider.provider}" (use anthropic, google, openrouter or agentrouter).`);
  }
  // Haiku 5.5 is the only Anthropic model Jarvis may use: never a silent move to Haiku 4.5 or another Claude model
  const otherClaude = allRoutes.find((r) => r.provider === "anthropic" && r.model !== "claude-haiku-5-5");
  if (otherClaude) {
    throw new Error(`Invalid Nexus API configuration: anthropic route ${otherClaude.model} is not allowed; the only Anthropic model is claude-haiku-5-5.`);
  }
  // AgentRouter is for GPT models only
  const notGpt = allRoutes.find((r) => r.provider === "agentrouter" && !/(^|\/)gpt/i.test(r.model));
  if (notGpt) {
    throw new Error(`Invalid Nexus API configuration: agentrouter route ${notGpt.model} is not a GPT model; AgentRouter carries GPT only.`);
  }

  if (!Value.Check(EnvSchema, candidate)) {
    const errors = [...Value.Errors(EnvSchema, candidate)]
      .map((err) => `${err.path || "/"}: ${err.message}`)
      .join("; ");
    throw new Error(`Invalid Nexus API configuration: ${errors}`);
  }

  return candidate;
}
