import { timingSafeEqual } from "node:crypto";
import { frameLevel, mulawToWav, speakable } from "./audio.js";

/**
 * One phone call with Jarvis over Dial's audio pipe (μ-law 8 kHz, JSON frames). The phone is chat only: no Jobs,
 * no PC tools and no approvals, because a voice on a phone line can be faked. Calls in must key the owner's PIN
 * first; calls out are ones Nexus placed to the owner's own number. Neither audio nor words are logged.
 */

export const FRAME_MS = 20;
export const SPEECH_LEVEL = 900; // RMS of 16-bit samples; line noise sits well below
const START_FRAMES = 3; // 60 ms of speech opens an utterance
const BARGE_IN_FRAMES = 10; // 200 ms while Jarvis talks, so its own echo does not interrupt it
const END_SILENCE_FRAMES = 35; // 700 ms of quiet closes it
const MIN_VOICED_FRAMES = 12; // under 240 ms of speech is a cough or a click
const MAX_UTTERANCE_FRAMES = 750; // 15 s
const PREROLL_FRAMES = 10;
export const MAX_TURNS = 30;
// shortcut: Dial free accounts cap calls at 5 minutes; raise both with a paid Dial plan
export const MAX_CALL_MS = 5 * 60_000;
export const PIN_TIMEOUT_MS = 20_000;
export const MAX_SPOKEN_CHARS = 700;
export const MIN_PIN_DIGITS = 6;
export const MAX_WRONG_PINS = 5; // in an hour, then calls in are refused until the hour has passed
const WRONG_PIN_WINDOW_MS = 60 * 60_000;
const CHUNK_BYTES = 3200; // 400 ms of μ-law per media frame

export type Outbound = { type: "media"; payload: string } | { type: "mark"; name: string } | { type: "clear" } | { type: "end_call" } | { type: "ping_pong"; timestamp: unknown };

export interface CallDeps {
  /** the owner's phones: the only numbers Jarvis calls or answers */
  ownerNumbers: string[];
  pin: string;
  ownerUserId: () => Promise<string | null>;
  /** one Jarvis chat turn on the phone channel; the reply text */
  chat: (userId: string, conversationId: string | undefined, message: string) => Promise<{ conversationId: string; reply: string } | null>;
  stt: (wav: Buffer) => Promise<string>;
  /** speech as μ-law 8 kHz */
  tts: (text: string) => Promise<Buffer>;
  log: (event: string, fields?: Record<string, unknown>) => void;
}

interface Connected {
  call_id?: unknown;
  direction?: unknown;
  from?: unknown;
  to?: unknown;
  reconnect?: unknown;
  formats?: { inbound?: unknown; outbound?: unknown };
}

const digits = (v: unknown) => (typeof v === "string" ? v.replace(/\D/g, "") : "");

/** Calls Nexus placed, shared between the worker that dials and the API that answers: what Jarvis says first. */
export interface PlacedCalls {
  put(callId: string, greeting: string): Promise<void>;
  /** the greeting, once: a call id can be answered only one time */
  take(callId: string): Promise<string | null>;
}

export const PLACED_TTL_S = 10 * 60;

/** One process only (tests, development): the worker and the API share nothing here. */
export class MemoryPlacedCalls implements PlacedCalls {
  private readonly map = new Map<string, { greeting: string; at: number }>();
  async put(callId: string, greeting: string) {
    for (const [id, p] of this.map) if (Date.now() - p.at > PLACED_TTL_S * 1000) this.map.delete(id);
    this.map.set(callId, { greeting, at: Date.now() });
  }
  async take(callId: string) {
    const p = this.map.get(callId);
    this.map.delete(callId);
    return p && Date.now() - p.at <= PLACED_TTL_S * 1000 ? p.greeting : null;
  }
}

/** Redis, so a call the worker placed is known to the API when Dial connects. */
export class RedisPlacedCalls implements PlacedCalls {
  constructor(private readonly redis: { set(k: string, v: string, mode: "EX", s: number): Promise<unknown>; getdel(k: string): Promise<string | null> }) {}
  async put(callId: string, greeting: string) {
    await this.redis.set(`nexus:phone:placed:${callId}`, greeting, "EX", PLACED_TTL_S);
  }
  take(callId: string) {
    return this.redis.getdel(`nexus:phone:placed:${callId}`);
  }
}

/** Every call this server knows about; at most one is live. Survives a Dial reconnect, which reuses the call id. */
export class PhoneLine {
  readonly calls = new Map<string, PhoneCall>();
  /** call ids between call_connected and the placed-call lookup: they count as live */
  private readonly opening = new Set<string>();
  /** when wrong PINs were keyed: a faked caller id can redial, so guesses are limited across calls */
  readonly wrongPins: number[] = [];

  constructor(
    readonly deps: CallDeps,
    readonly placed: PlacedCalls = new MemoryPlacedCalls()
  ) {}

  /** A newly opened socket for a call id; the frames it receives go to the returned handler. */
  attach(callId: string, send: (m: Outbound) => void): (frame: unknown) => void {
    const existing = this.calls.get(callId);
    if (existing) existing.send = send;
    return (frame) => {
      const call = this.calls.get(callId);
      if (call) return call.receive(frame);
      if (isType(frame, "ping_pong")) return send({ type: "ping_pong", timestamp: (frame as { timestamp?: unknown }).timestamp });
      if (isType(frame, "call_connected") && !this.opening.has(callId)) void this.open(callId, frame as Connected, send);
    };
  }

  private async open(callId: string, c: Connected, send: (m: Outbound) => void) {
    const refuse = (why: string) => {
      this.deps.log("phone_refused", { callId, why });
      send({ type: "end_call" });
    };
    if (c.call_id !== callId) return refuse("call id differs from the URL");
    if (c.formats?.inbound !== "mulaw_8000" || c.formats?.outbound !== "mulaw_8000") return refuse("audio format is not mulaw_8000");
    const owners = new Set(this.deps.ownerNumbers.map(digits).filter(Boolean));
    const outbound = c.direction === "outbound";
    if (!owners.has(digits(outbound ? c.to : c.from)) || (!outbound && c.direction !== "inbound")) return refuse("not the owner's number");
    if (!outbound && this.deps.pin.length < MIN_PIN_DIGITS) return refuse("no PIN of 6 or more digits is set, so calls in are off");
    while (this.wrongPins.length && Date.now() - this.wrongPins[0]! > WRONG_PIN_WINDOW_MS) this.wrongPins.shift();
    if (!outbound && this.wrongPins.length >= MAX_WRONG_PINS) return refuse("too many wrong PINs this hour");
    if (this.opening.size > 0 || [...this.calls.values()].some((x) => !x.ended)) return refuse("another call is live");
    this.opening.add(callId);
    let greeting: string | null = null;
    try {
      greeting = outbound ? await this.placed.take(callId) : null;
    } catch {
      greeting = null;
    } finally {
      this.opening.delete(callId);
    }
    if (outbound && greeting === null) return refuse("Nexus did not place this call");
    const call = new PhoneCall(this, callId, send, outbound);
    this.calls.set(callId, call);
    this.deps.log("phone_connected", { callId, direction: outbound ? "outbound" : "inbound" });
    call.start(greeting ?? undefined);
  }
}

const isType = (f: unknown, t: string) => typeof f === "object" && f !== null && (f as { type?: unknown }).type === t;

export class PhoneCall {
  ended = false;
  private authenticated: boolean;
  private pinDigits = "";
  private conversationId: string | undefined;
  private turns = 0;
  private marks = 0;
  private speakingMark: string | null = null;
  private hangupMark: string | null = null;
  private work: Promise<void> = Promise.resolve();
  private preroll: Buffer[] = [];
  private captured: Buffer[] | null = null;
  private speechRun = 0;
  private silentRun = 0;
  private voiced = 0;
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly startedAt = Date.now();

  constructor(
    private readonly line: PhoneLine,
    readonly id: string,
    public send: (m: Outbound) => void,
    outbound: boolean
  ) {
    this.authenticated = outbound;
  }

  private get deps() {
    return this.line.deps;
  }

  start(greeting?: string) {
    this.timers.push(setTimeout(() => this.goodbye("That's our time for this call. Goodbye."), MAX_CALL_MS - 20_000)); // before Dial cuts the line
    if (this.authenticated) this.say(greeting ?? "Hello, it's Jarvis.");
    else {
      this.say("Jarvis here. Please key in your PIN, then the hash key.");
      this.timers.push(setTimeout(() => !this.authenticated && this.goodbye("I didn't get a PIN. Goodbye."), PIN_TIMEOUT_MS));
    }
  }

  /** Never waits: a ping is answered at once even while Jarvis is thinking. */
  receive(frame: unknown) {
    if (typeof frame !== "object" || frame === null) return;
    const f = frame as Record<string, unknown>;
    switch (f.type) {
      case "ping_pong":
        return this.send({ type: "ping_pong", timestamp: f.timestamp });
      case "call_connected":
        return this.deps.log("phone_reconnected", { callId: this.id });
      case "media":
        if (typeof f.payload === "string" && this.authenticated && !this.ended && !this.hangupMark) this.hear(Buffer.from(f.payload, "base64"));
        return;
      case "dtmf":
        if (!this.authenticated && typeof f.digit === "string") this.key(f.digit);
        return;
      case "mark":
        if (f.name === this.speakingMark) this.speakingMark = null;
        if (f.name === this.hangupMark) this.hangUp();
        return;
      case "call_ended":
        return this.close(typeof f.reason === "string" ? f.reason : "ended");
    }
  }

  private key(digit: string) {
    if (digit !== "#") {
      if (this.pinDigits.length < 32) this.pinDigits += digit;
      return;
    }
    const given = Buffer.from(this.pinDigits);
    const pin = Buffer.from(this.deps.pin);
    this.pinDigits = "";
    if (given.length === pin.length && timingSafeEqual(given, pin)) {
      this.authenticated = true;
      this.deps.log("phone_pin_ok", { callId: this.id });
      this.say("Thank you. Go ahead.");
    } else {
      this.line.wrongPins.push(Date.now());
      this.deps.log("phone_pin_wrong", { callId: this.id });
      this.goodbye("That PIN isn't right. Goodbye.");
    }
  }

  private hear(frame: Buffer) {
    const speech = frameLevel(frame) > SPEECH_LEVEL;
    if (this.captured) {
      this.captured.push(frame);
      if (speech) {
        this.voiced++;
        this.silentRun = 0;
      } else this.silentRun++;
      if (this.silentRun >= END_SILENCE_FRAMES || this.captured.length >= MAX_UTTERANCE_FRAMES) this.finishUtterance();
      return;
    }
    this.preroll.push(frame);
    if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();
    this.speechRun = speech ? this.speechRun + 1 : 0;
    if (this.speechRun < (this.speakingMark ? BARGE_IN_FRAMES : START_FRAMES)) return;
    if (this.speakingMark) {
      // the caller talks over Jarvis: stop playback, and listen
      this.send({ type: "clear" });
      this.speakingMark = null;
    }
    this.captured = [...this.preroll];
    this.voiced = this.speechRun;
    this.silentRun = 0;
    this.preroll = [];
    this.speechRun = 0;
  }

  private finishUtterance() {
    const audio = Buffer.concat(this.captured ?? []);
    const voiced = this.voiced;
    this.captured = null;
    this.voiced = 0;
    if (voiced < MIN_VOICED_FRAMES) return;
    if (++this.turns > MAX_TURNS) return this.goodbye("That's as much as I can take on one call. Goodbye.");
    this.queue(async () => {
      const userId = await this.deps.ownerUserId();
      if (!userId) return this.goodbye("Nexus has no owner account. Goodbye.");
      const text = await this.deps.stt(mulawToWav(audio));
      if (!text || this.ended) return;
      const answer = await this.deps.chat(userId, this.conversationId, text);
      if (!answer || this.ended) return;
      this.conversationId = answer.conversationId;
      this.deps.log("phone_turn", { callId: this.id, turn: this.turns });
      await this.speak(speakable(answer.reply) || "I have nothing to add.");
    });
  }

  /** Runs one turn after the last; a failure is said, not thrown. */
  private queue(job: () => Promise<void>) {
    this.work = this.work.then(job).catch(async (err: unknown) => {
      this.deps.log("phone_error", { callId: this.id, error: err instanceof Error ? err.message : String(err) });
      if (!this.ended) await this.speak("Sorry, I couldn't manage that just now.").catch(() => undefined);
    });
  }

  private say(text: string) {
    this.queue(() => this.speak(text));
  }

  private async speak(text: string, hangUpAfter = false) {
    if (this.ended) return;
    const audio = await this.deps.tts(text.slice(0, MAX_SPOKEN_CHARS));
    if (this.ended) return;
    for (let i = 0; i < audio.length; i += CHUNK_BYTES) this.send({ type: "media", payload: audio.subarray(i, i + CHUNK_BYTES).toString("base64") });
    const name = `jarvis-${++this.marks}`;
    this.send({ type: "mark", name });
    if (hangUpAfter) this.hangupMark = name;
    else this.speakingMark = name;
  }

  private goodbye(text: string) {
    if (this.ended || this.hangupMark) return;
    this.hangupMark = "pending"; // from now on the caller is not listened to
    this.timers.push(setTimeout(() => this.hangUp(), 30_000)); // the goodbye's mark may never come back
    this.queue(async () => {
      try {
        await this.speak(text, true);
      } catch {
        this.hangUp();
      }
    });
  }

  private hangUp() {
    if (this.ended) return;
    this.send({ type: "end_call" });
    this.close("jarvis_hung_up");
  }

  close(reason: string) {
    if (this.ended) return;
    this.ended = true;
    for (const t of this.timers) clearTimeout(t);
    this.line.calls.delete(this.id);
    this.deps.log("phone_ended", { callId: this.id, reason, turns: this.turns, seconds: Math.round((Date.now() - this.startedAt) / 1000) });
  }
}
