import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryJarvisRepository } from "../../../test/in-memory-jarvis-repository.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import type { CompletionRequest, CompletionResult, ModelGateway } from "../../jarvis/gateway.js";
import { linearToMulaw, mulawToLinear, roboticMulaw, roboticWav, speakable, verifyDialSignature } from "../audio.js";
import { type CallDeps, type Outbound, PhoneLine } from "../call.js";

const OWNER = "+15550001111";
const SECRET = "dial-test-secret";
const loud = Buffer.alloc(160, linearToMulaw(8000));
const quiet = Buffer.alloc(160, linearToMulaw(0));
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};
const sign = (callId: string, t: number, secret = SECRET) => `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${callId}`).digest("hex")}`;
const connected = (o: Record<string, unknown> = {}) => ({
  type: "call_connected", call_id: "call_1", direction: "inbound", from: OWNER, to: "+15559990000",
  formats: { inbound: "mulaw_8000", outbound: "mulaw_8000" }, ...o
});

function setup(over: Partial<CallDeps> = {}, callId = "call_1") {
  const sent: Outbound[] = [];
  const logs: Array<Record<string, unknown>> = [];
  const chats: Array<{ conversationId: string | undefined; message: string }> = [];
  const spoken: string[] = [];
  const line = new PhoneLine({
    ownerNumbers: [OWNER, "+15554443333"],
    pin: "432100",
    ownerUserId: async () => "u1",
    chat: async (_u, conversationId, message) => {
      chats.push({ conversationId, message });
      return { conversationId: "conv-1", reply: "**Sure.** It is _sunny_ in [Valencia](https://x.example)." };
    },
    stt: async () => "what's the weather in Valencia",
    tts: async (text) => {
      spoken.push(text);
      return Buffer.alloc(4000, 0xff);
    },
    log: (event, fields) => logs.push({ event, ...fields }),
    ...over
  });
  const handle = line.attach(callId, (m) => sent.push(m));
  const talk = (frames: number, frame = loud) => {
    for (let i = 0; i < frames; i++) handle({ type: "media", payload: frame.toString("base64"), seq: i });
  };
  const lastMark = () => (sent.filter((m) => m.type === "mark").at(-1) as { name: string } | undefined)?.name;
  const pin = async (digits: string) => {
    for (const d of digits) handle({ type: "dtmf", digit: d });
    await flush();
  };
  return { line, handle, sent, logs, chats, spoken, talk, lastMark, pin };
}

describe("μ-law, signatures and speakable text", () => {
  it("round-trips μ-law within G.711's quantisation", () => {
    for (const v of [0, 100, -100, 1000, -5000, 20000, -32000]) expect(Math.abs(mulawToLinear(linearToMulaw(v)) - v)).toBeLessThanOrEqual(Math.max(8, Math.abs(v) / 16));
  });

  it("accepts only a fresh signature over <t>.<call_id> made with the secret", () => {
    const t = 1_800_000_000;
    expect(verifyDialSignature(SECRET, sign("call_1", t), "call_1", t + 10)).toBe(true);
    expect(verifyDialSignature(SECRET, sign("call_1", t), "call_2", t)).toBe(false);
    expect(verifyDialSignature(SECRET, sign("call_1", t, "other"), "call_1", t)).toBe(false);
    expect(verifyDialSignature(SECRET, sign("call_1", t), "call_1", t + 301)).toBe(false);
    expect(verifyDialSignature("", sign("call_1", t, ""), "call_1", t)).toBe(false); // no secret: nothing is accepted
    expect(verifyDialSignature(SECRET, undefined, "call_1", t)).toBe(false);
    expect(verifyDialSignature(SECRET, "t=abc,v1=zz", "call_1", t)).toBe(false);
  });

  it("the robotic colour keeps the voice's length and level, changes the sound, and leaves silence silent", () => {
    const tone = Buffer.from(Array.from({ length: 800 }, (_, i) => linearToMulaw(Math.round(8000 * Math.sin((2 * Math.PI * 220 * i) / 8000)))));
    const out = roboticMulaw(tone);
    expect(out.length).toBe(tone.length);
    expect(out.equals(tone)).toBe(false);
    const peak = (b: Buffer) => Math.max(...[...b].map((u) => Math.abs(mulawToLinear(u))));
    expect(peak(out)).toBeLessThanOrEqual(32767);
    expect(peak(out)).toBeGreaterThan(peak(tone) * 0.5);
    expect(roboticMulaw(Buffer.alloc(160, linearToMulaw(0))).every((u) => Math.abs(mulawToLinear(u)) <= 8)).toBe(true);
  });

  it("the app's voice comes back as a WAV at ElevenLabs' rate, with the colour applied", () => {
    const pcm = Buffer.alloc(4410 * 2);
    for (let i = 0; i < 4410; i++) pcm.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * 200 * i) / 22050)), i * 2);
    const wav = roboticWav(pcm, 22050);
    expect(wav.subarray(0, 4).toString("latin1")).toBe("RIFF");
    expect(wav.readUInt32LE(24)).toBe(22050);
    expect(wav.readUInt32LE(40)).toBe(pcm.length);
    expect(wav.subarray(44).equals(pcm)).toBe(false);
  });

  it("reads markdown as plain speech", () => {
    expect(speakable("**Sure.** It is _sunny_ in [Valencia](https://x.example).\n- one\n- two")).toBe("Sure. It is sunny in Valencia. one two");
  });
});

describe("a phone call", () => {
  it("refuses anyone but the owner, other formats, a mismatched id, a call Nexus did not place, and a second call", async () => {
    for (const frame of [connected({ from: "+15552223333" }), connected({ formats: { inbound: "l16_8000", outbound: "mulaw_8000" } }), connected({ call_id: "call_9" }), connected({ direction: "outbound", from: "+15559990000", to: OWNER })]) {
      const t = setup();
      t.handle(frame);
      await flush();
      expect(t.sent).toEqual([{ type: "end_call" }]);
      expect(t.line.calls.size).toBe(0);
    }
    const otherPhone = setup();
    otherPhone.handle(connected({ from: "+1 (555) 444-3333" }));
    await flush();
    expect(otherPhone.sent.some((m) => m.type === "end_call")).toBe(false); // the owner's second phone may call in too
    const noPin = setup({ pin: "" });
    noPin.handle(connected());
    expect(noPin.sent).toEqual([{ type: "end_call" }]);

    const first = setup();
    first.handle(connected());
    await flush();
    const second: Outbound[] = [];
    first.line.attach("call_2", (m) => second.push(m))(connected({ call_id: "call_2" }));
    await flush();
    expect(second).toEqual([{ type: "end_call" }]);

    // a placed call id answers once: Dial connecting twice to it gets nothing the second time
    const placed = setup({}, "call_p");
    await placed.line.placed.put("call_p", "Hello.");
    placed.handle(connected({ call_id: "call_p", direction: "outbound", from: "+15559990000", to: OWNER }));
    await flush();
    expect(await placed.line.placed.take("call_p")).toBeNull();
    placed.handle({ type: "call_ended", reason: "caller_hangup" });
    first.handle({ type: "call_ended", reason: "caller_hangup" });
  });

  it("asks for the PIN, ignores speech until it is right, and hangs up after a wrong one once the goodbye has played", async () => {
    const t = setup();
    t.handle(connected());
    await flush();
    expect(t.spoken).toEqual(["Jarvis here. Please key in your PIN, then the hash key."]);
    t.talk(20);
    t.talk(40, quiet);
    await flush();
    expect(t.chats).toHaveLength(0); // not heard, not transcribed

    await t.pin("1111#");
    expect(t.spoken.at(-1)).toBe("That PIN isn't right. Goodbye.");
    expect(t.sent.at(-1)?.type).toBe("mark");
    expect(t.sent.some((m) => m.type === "end_call")).toBe(false);
    t.handle({ type: "mark", name: t.lastMark() });
    expect(t.sent.at(-1)).toEqual({ type: "end_call" });
    expect(t.line.calls.size).toBe(0);
  });

  it("needs a PIN of 6 or more digits, and refuses calls in for an hour after 5 wrong ones", async () => {
    const short = setup({ pin: "4321" });
    short.handle(connected());
    expect(short.sent).toEqual([{ type: "end_call" }]);

    const t = setup();
    for (let i = 0; i < 5; i++) {
      const sent: Outbound[] = [];
      const handle = t.line.attach(`call_w${i}`, (m) => sent.push(m));
      handle(connected({ call_id: `call_w${i}` }));
      for (const d of "999999#") handle({ type: "dtmf", digit: d });
      await flush();
      handle({ type: "call_ended", reason: "caller_hangup" });
    }
    t.handle(connected());
    expect(t.sent).toEqual([{ type: "end_call" }]);
    expect(t.logs.at(-1)).toMatchObject({ event: "phone_refused", why: "too many wrong PINs this hour" });
  });

  it("after the right PIN, one spoken question becomes one low-cost chat turn read back as μ-law, without logging the words", async () => {
    const t = setup();
    t.handle(connected());
    await t.pin("432100#");
    expect(t.spoken.at(-1)).toBe("Thank you. Go ahead.");
    t.handle({ type: "mark", name: t.lastMark() });

    const before = t.sent.length;
    t.talk(30);
    t.talk(40, quiet);
    await flush();
    expect(t.chats).toEqual([{ conversationId: undefined, message: "what's the weather in Valencia" }]);
    expect(t.spoken.at(-1)).toBe("Sure. It is sunny in Valencia.");
    const reply = t.sent.slice(before);
    expect(reply.filter((m) => m.type === "media")).toHaveLength(2); // 4000 bytes in 3200-byte frames
    expect(reply.at(-1)?.type).toBe("mark");

    // the next turn stays in the same conversation
    t.handle({ type: "mark", name: t.lastMark() });
    t.talk(30);
    t.talk(40, quiet);
    await flush();
    expect(t.chats[1]!.conversationId).toBe("conv-1");

    t.handle({ type: "call_ended", reason: "caller_hangup" });
    expect(t.line.calls.size).toBe(0);
    expect(JSON.stringify(t.logs)).not.toMatch(/weather|sunny|432100/);
    expect(t.logs.at(-1)).toMatchObject({ event: "phone_ended", reason: "caller_hangup", turns: 2 });
  });

  it("answers pings at once while Jarvis is still thinking", async () => {
    let release: () => void = () => undefined;
    const t = setup({ chat: () => new Promise((r) => (release = () => r({ conversationId: "c", reply: "Done." }))) });
    t.handle(connected());
    await t.pin("432100#");
    t.handle({ type: "mark", name: t.lastMark() });
    t.talk(30);
    t.talk(40, quiet);
    await flush();
    t.handle({ type: "ping_pong", timestamp: 1234 });
    expect(t.sent.at(-1)).toEqual({ type: "ping_pong", timestamp: 1234 });
    release();
    await flush();
    expect(t.spoken.at(-1)).toBe("Done.");
    t.handle({ type: "call_ended", reason: "caller_hangup" });
  });

  it("stops talking when the caller talks over it (barge-in), but not for a short blip", async () => {
    const t = setup();
    t.handle(connected());
    await t.pin("432100#"); // "Go ahead" is playing: no mark echoed yet
    t.talk(5);
    t.talk(3, quiet);
    expect(t.sent.some((m) => m.type === "clear")).toBe(false);
    t.talk(10);
    expect(t.sent.at(-1)).toEqual({ type: "clear" });
    t.handle({ type: "call_ended", reason: "caller_hangup" });
  });

  it("a call Nexus placed to the owner starts with its message and needs no PIN", async () => {
    const t = setup();
    await t.line.placed.put("call_1", "Hello, it's Jarvis. Your parcel is out for delivery.");
    t.handle(connected({ direction: "outbound", from: "+15559990000", to: OWNER }));
    await flush();
    expect(t.spoken).toEqual(["Hello, it's Jarvis. Your parcel is out for delivery."]);
    t.handle({ type: "call_ended", reason: "caller_hangup" });
  });

  it("a speech or model failure is said, and the call goes on", async () => {
    const t = setup({ stt: async () => { throw new Error("ElevenLabs answered 500."); } });
    t.handle(connected());
    await t.pin("432100#");
    t.talk(30);
    t.talk(40, quiet);
    await flush();
    expect(t.spoken.at(-1)).toBe("Sorry, I couldn't manage that just now.");
    expect(t.line.calls.size).toBe(1);
    t.handle({ type: "call_ended", reason: "caller_hangup" });
  });
});

describe("phone routes", () => {
  class Echo implements ModelGateway {
    configured = true;
    requests: CompletionRequest[] = [];
    async complete(req: CompletionRequest): Promise<CompletionResult> {
      this.requests.push(req);
      return { model: "anthropic:claude-haiku-5-5", message: { content: "It is sunny." }, attempts: [] };
    }
  }

  async function app(env: Record<string, string> = {}) {
    const config = loadConfig({
      NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x",
      JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long", JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
      NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", API_PUBLIC_URL: "https://nexus.example.com",
      DIAL_AUDIO_SECRET: SECRET, OWNER_PHONE_NUMBER: OWNER, PHONE_PIN: "432100", DIAL_API_KEY: "sk_test_dial", DIAL_FROM_NUMBER: "+15559990000",
      ELEVENLABS_API_KEY: "el-test", ELEVENLABS_VOICE_ID: "voice", ...env
    });
    const calls: Array<{ url: string; body: string }> = [];
    const phoneFetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: typeof init?.body === "string" ? init.body : "" });
      if (String(url).startsWith("https://api.getdial.ai/")) return new Response(JSON.stringify({ call: { id: "call_out_1" } }), { status: 201 });
      if (String(url).includes("speech-to-text")) return new Response(JSON.stringify({ text: "what's the weather" }), { status: 200 });
      return new Response(new Uint8Array(1600).fill(0xff), { status: 200 });
    }) as typeof fetch;
    const gateway = new Echo();
    const authRepo = new InMemoryAuthRepository();
    const a = await buildApp({
      config, authRepo, notificationRepo: new InMemoryNotificationRepository(), jarvisRepo: new InMemoryJarvisRepository(), voiceGateway: gateway, phoneFetch,
      healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
    });
    return { a, calls, gateway };
  }

  it("refuses an unsigned, wrongly signed or stale connection before the upgrade", async () => {
    const { a } = await app();
    const now = Math.floor(Date.now() / 1000);
    for (const header of [undefined, sign("call_1", now, "wrong"), sign("call_1", now - 3600), sign("call_2", now)]) {
      const res = await a.inject({ method: "GET", url: "/api/v1/phone/dial/call_1", headers: header ? { "x-dial-signature": header } : {} });
      expect(res.statusCode).toBe(401);
    }
    await a.close();
  });

  it("a signed call from the owner gets through the real socket: PIN, a question, a spoken answer from the voice assistant (Haiku, medium effort, look-only tools)", async () => {
    const { a, calls, gateway } = await app();
    await a.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "owner", displayName: "Owner", password: "StrongNexusPassword!2026" } });
    const address = await a.listen({ port: 0, host: "127.0.0.1" });
    const ws = new WebSocket(`${address.replace("http", "ws")}/api/v1/phone/dial/call_1`, { headers: { "x-dial-signature": sign("call_1", Math.floor(Date.now() / 1000)) } } as unknown as string[]);
    const got: Array<Record<string, unknown>> = [];
    ws.onmessage = (e) => got.push(JSON.parse(String(e.data)) as Record<string, unknown>);
    await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
    const send = (m: unknown) => ws.send(JSON.stringify(m));
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
      expect(ok()).toBe(true);
    };
    send(connected());
    await until(() => got.some((m) => m.type === "mark"));
    send({ type: "ping_pong", timestamp: 7 });
    await until(() => got.some((m) => m.type === "ping_pong" && m.timestamp === 7));
    for (const d of "432100#") send({ type: "dtmf", digit: d });
    await until(() => got.filter((m) => m.type === "mark").length === 2);
    send({ type: "mark", name: got.filter((m) => m.type === "mark").at(-1)!.name });
    for (let i = 0; i < 30; i++) send({ type: "media", payload: loud.toString("base64"), seq: i });
    for (let i = 0; i < 40; i++) send({ type: "media", payload: quiet.toString("base64"), seq: 30 + i });
    await until(() => got.filter((m) => m.type === "mark").length === 3);
    expect(gateway.requests).toHaveLength(1);
    expect(gateway.requests[0]).toMatchObject({ effort: "medium", maxTokens: 400 });
    const tools = gateway.requests[0]!.tools!.map((t) => t.function.name);
    expect(tools).toContain("overview"); // it can check status
    for (const act of ["media", "power", "open_app", "close_app", "screenshot", "open_url"]) expect(tools).not.toContain(act); // a call can look, never act
    expect(String(gateway.requests[0]!.messages[0]!.content)).toContain("read aloud");
    const tts = calls.filter((c) => c.url.includes("text-to-speech"));
    expect(tts.every((c) => c.url.includes("output_format=ulaw_8000"))).toBe(true);
    expect(JSON.parse(tts.at(-1)!.body).text).toBe("It is sunny.");
    send({ type: "call_ended", reason: "caller_hangup" });
    ws.close();
    await a.close();
  });

  it("Jarvis calls the owner's number only, whatever the request asks", async () => {
    const { a, calls } = await app();
    expect((await a.inject({ method: "POST", url: "/api/v1/phone/call", payload: {} })).statusCode).toBe(401);
    await a.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "owner", displayName: "Owner", password: "StrongNexusPassword!2026" } });
    const login = await a.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "owner", password: "StrongNexusPassword!2026" } });
    const auth = { authorization: `Bearer ${login.json().accessToken as string}` };
    const res = await a.inject({ method: "POST", url: "/api/v1/phone/call", headers: auth, payload: { message: "Your parcel is here.", to: "+15557778888" } });
    expect(res.json()).toEqual({ callId: "call_out_1" });
    const dial = calls.find((c) => c.url === "https://api.getdial.ai/api/v1/calls")!;
    expect(JSON.parse(dial.body)).toMatchObject({ to: OWNER, fromNumber: "+15559990000" }); // a "to" in the request is dropped
    expect(calls.filter((c) => c.url.startsWith("https://api.getdial.ai/"))).toHaveLength(1);
    await a.close();
  });

  it("without Dial set up, calling out is refused and nothing is sent", async () => {
    const { a, calls } = await app({ DIAL_API_KEY: "" });
    await a.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "owner", displayName: "Owner", password: "StrongNexusPassword!2026" } });
    const login = await a.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "owner", password: "StrongNexusPassword!2026" } });
    const res = await a.inject({ method: "POST", url: "/api/v1/phone/call", headers: { authorization: `Bearer ${login.json().accessToken as string}` }, payload: {} });
    expect(res.statusCode).toBe(503);
    expect(calls).toHaveLength(0);
    await a.close();
  });
});
