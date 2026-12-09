import { ModelGatewayError } from "../../jarvis/gateway.js";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../../config/env.js";
import { Assistant } from "../../assistant/assistant.js";
import { resetVoiceSettingsCache, synthesizeJarvis } from "../routes.js";

const base = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://x",
  REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "a".repeat(32),
  JWT_REFRESH_SECRET: "b".repeat(32),
  NEXUS_ENCRYPTION_KEY: "c".repeat(64),
  OPENROUTER_API_KEY: "test-key",
  OPENROUTER_MODELS: "qwen/test,free/fallback"
};

describe("Jarvis model routing", () => {
  it("sends voice questions to the Jarvis model first, typed ones to Qwen", async () => {
    const config = loadConfig({ ...base, JARVIS_MODELS: "openai/gpt-6.2-sol" });
    const sent: Array<{ models: string[] }> = [];
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ model: "x", choices: [{ message: { content: "Done, sir." } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const assistant = new Assistant({ config, fetchImpl });

    await assistant.run("u1", [{ role: "user", content: "hi" }], { channel: "voice" });
    await assistant.run("u1", [{ role: "user", content: "hi" }]);

    expect(sent[0]!.models).toEqual(["openai/gpt-6.2-sol", "qwen/test", "free/fallback"]);
    expect(sent[1]!.models).toEqual(["qwen/test", "free/fallback"]);
  });

  it("sends voice questions to Claude Haiku at medium effort, typed ones never; OpenRouter answers when Haiku fails", async () => {
    const config = loadConfig(base);
    const toHaiku: Array<{ effort: string | undefined; tools: number }> = [];
    let haikuUp = true;
    const voiceGateway = {
      configured: true,
      complete: async (req: { effort?: "low" | "medium"; tools?: unknown[] }) => {
        toHaiku.push({ effort: req.effort, tools: req.tools?.length ?? 0 });
        if (!haikuUp) throw new ModelGatewayError("No model answered (anthropic: 529).", []);
        return { model: "anthropic:claude-haiku-5-5", message: { content: "Done, sir." }, attempts: [] };
      }
    };
    const toOpenRouter: string[][] = [];
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      toOpenRouter.push((JSON.parse(String(init.body)) as { models: string[] }).models);
      return new Response(JSON.stringify({ model: "qwen/test", choices: [{ message: { content: "Done." } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const assistant = new Assistant({ config, fetchImpl, voiceGateway });

    expect((await assistant.run("u1", [{ role: "user", content: "hi" }], { channel: "voice" })).model).toBe("anthropic:claude-haiku-5-5");
    expect(toHaiku).toEqual([{ effort: "medium", tools: expect.any(Number) }]);
    expect(toHaiku[0]!.tools).toBeGreaterThan(0);
    await assistant.run("u1", [{ role: "user", content: "hi" }]); // typed: Qwen only
    expect(toHaiku).toHaveLength(1);
    expect(toOpenRouter).toEqual([["qwen/test", "free/fallback"]]);
    haikuUp = false;
    expect((await assistant.run("u1", [{ role: "user", content: "hi" }], { channel: "voice" })).model).toBe("qwen/test");
  });

  it("keeps at most three models and no duplicates", () => {
    const config = loadConfig({ ...base, JARVIS_MODELS: "a,qwen/test", OPENROUTER_MODELS: "qwen/test,b,c" });
    expect(new Assistant({ config }).modelsFor("voice")).toEqual(["a", "qwen/test", "b"]);
  });
});

describe("Jarvis voice (ElevenLabs)", () => {
  it("asks ElevenLabs for the configured voice and returns the audio", async () => {
    const config = loadConfig({ ...base, ELEVENLABS_API_KEY: "el-key", ELEVENLABS_VOICE_ID: "voice123" });
    let url = "";
    let headers: Record<string, string> = {};
    let body: { text?: string; model_id?: string } = {};
    let settingsReads = 0;
    const fetchImpl = (async (u: string, init: RequestInit) => {
      if (u.endsWith("/v1/voices/voice123/settings")) {
        settingsReads++;
        return new Response(JSON.stringify({ stability: 0.4, similarity_boost: 0.8, style: 0.1, use_speaker_boost: true, speed: 1 }), { status: 200 });
      }
      url = u;
      headers = init.headers as Record<string, string>;
      body = JSON.parse(String(init.body));
      return new Response(new Uint8Array([0x49, 0x44, 0x33, 1, 2]), { status: 200 });
    }) as unknown as typeof fetch;

    resetVoiceSettingsCache();
    const audio = await synthesizeJarvis(config, "Good evening, sir.", fetchImpl);
    await synthesizeJarvis(config, "Again.", fetchImpl);

    expect(url).toContain("/v1/text-to-speech/voice123");
    expect(headers["xi-api-key"]).toBe("el-key");
    // the voice keeps its own saved settings; only the speaking rate is Jarvis's
    expect(body).toEqual({ text: "Again.", model_id: "eleven_turbo_v2_5", voice_settings: { stability: 0.4, similarity_boost: 0.8, style: 0.1, use_speaker_boost: true, speed: 1.15 } });
    expect(settingsReads).toBe(1);
    expect(audio.subarray(0, 3).toString("latin1")).toBe("ID3");
  });

  it("reports a used-up quota clearly", async () => {
    const config = loadConfig({ ...base, ELEVENLABS_API_KEY: "k", ELEVENLABS_VOICE_ID: "v" });
    const fetchImpl = (async () => new Response('{"detail":{"status":"quota_exceeded"}}', { status: 401 })) as unknown as typeof fetch;
    await expect(synthesizeJarvis(config, "hi", fetchImpl)).rejects.toThrow(/quota/);
  });
});

describe("question transcription (ElevenLabs Scribe)", () => {
  it("sends the audio and model, with no forced language, and returns the text", async () => {
    const { transcribeQuestion } = await import("../routes.js");
    const config = loadConfig({ ...base, ELEVENLABS_API_KEY: "el" });
    let form: FormData | undefined;
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      form = init.body as FormData;
      return new Response(JSON.stringify({ text: " Where are my packages? " }), { status: 200 });
    }) as unknown as typeof fetch;

    const text = await transcribeQuestion(config, Buffer.from("RIFF0000WAVE"), "audio/wav", fetchImpl);

    expect(text).toBe("Where are my packages?");
    expect(form!.get("model_id")).toBe("scribe_v2");
    expect(form!.has("language_code")).toBe(false);
    expect((form!.get("file") as File).name).toBe("question.wav");
  });
});
