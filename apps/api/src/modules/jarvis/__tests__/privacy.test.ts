/**
 * D5 section 2: the privacy boundary for screenshot-derived text. Real JobRunner and RoutedGateway (its route loop and
 * fallback); the providers and the embedder are fakes that record what they were sent.
 */
import { describe, expect, it } from "vitest";
import { InMemoryJarvisRepository } from "../../../test/in-memory-jarvis-repository.js";
import { InMemoryJobRepository, InMemoryPermissionStore } from "../../../test/in-memory-jarvis-jobs.js";
import { FakeEmbedder, InMemoryMemoryStore } from "../../../test/in-memory-jarvis-memory.js";
import { deviceTools } from "../device-tools.js";
import { AttemptFailure, ModelGatewayError, RoutedGateway, type CompletionRequest, type ProviderAdapter, type ProviderAnswer, type ToolCall } from "../gateway.js";
import { holdsPrivateContext, JobRunner, PRIVATE_CONTEXT_TOOLS, PRIVATE_ROUTE } from "../jobs.js";
import { MemoryService } from "../memory.js";
import { memoryTools } from "../memory-tools.js";
import { PermissionEngine } from "../permissions.js";
import { ToolRegistry } from "../tools.js";

const SECRET = "PAYSLIP-7Q4 account 0042-1138"; // stands for text read off the owner's screen

const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: `c_${name}_${Math.random().toString(36).slice(2, 7)}`, type: "function", function: { name, arguments: JSON.stringify(args) } });

/** A provider that plays back turns, or fails while `down` is set. */
class FakeProvider implements ProviderAdapter {
  readonly configured = true;
  requests: CompletionRequest[] = [];
  down = false;
  constructor(private readonly turns: Array<ToolCall[] | string> = []) {}
  async once(_model: string, req: CompletionRequest): Promise<ProviderAnswer> {
    this.requests.push(structuredClone(req));
    if (this.down) throw new AttemptFailure("HTTP 529 overloaded_error", true, "unavailable", 529);
    const t = this.turns.shift() ?? "Done.";
    return { message: typeof t === "string" ? { content: t } : { content: null, tool_calls: t }, usage: {} };
  }
}

class RecordingEmbedder extends FakeEmbedder {
  texts: string[] = [];
  override async embed(texts: string[]) {
    this.texts.push(...texts);
    return super.embed(texts);
  }
}

function setup(haikuTurns: Array<ToolCall[] | string> = [], geminiTurns: Array<ToolCall[] | string> = []) {
  const haiku = new FakeProvider(haikuTurns);
  const gemini = new FakeProvider(geminiTurns);
  const gateway = new RoutedGateway({
    providers: { anthropic: haiku, google: gemini },
    routes: [{ provider: "anthropic", model: "claude-haiku-5-5" }, { provider: "google", model: "gemini-4-hydrogen" }],
    retries: 0,
    sleep: async () => undefined
  });
  const chats = new InMemoryJarvisRepository();
  const store = new InMemoryMemoryStore(() => chats.messages);
  const embedder = new RecordingEmbedder();
  const memory = new MemoryService({ store, embedder, logAttempt: (u, a) => chats.recordModelCalls(u, null, "embedding", [a]) });
  const jobs = new InMemoryJobRepository();
  const runner = new JobRunner({
    repo: jobs, gateway, tools: new ToolRegistry([...memoryTools(memory), ...deviceTools()]), permissions: new PermissionEngine(new InMemoryPermissionStore()), modelLog: chats
  });
  /** a Job whose PC step already succeeded: its result is in the transcript, as the runner writes it */
  const observedJob = async (tool = "pc_screenshot") => {
    const shot = call(tool);
    const job = await jobs.createJob({
      userId: "u1", objective: "Look at my screen", conversationId: null,
      transcript: [{ role: "user", content: "Look at my screen" }, { role: "assistant", content: null, tool_calls: [shot] }]
    });
    const [step] = await jobs.addSteps(job, [{ seq: 0, toolId: tool, toolCallId: shot.id, input: {}, inputDigest: "d", idempotencyKey: `${job.id}:0`, sideEffect: false }], { state: "EXECUTING" });
    const result = { analysedBy: PRIVATE_ROUTE, observation: { summary: `A payslip is open: ${SECRET}` } };
    await jobs.updateStep(step!.id, { status: "succeeded", result, finishedAt: new Date() });
    await jobs.updateJob(job.id, { state: "OBSERVING", transcript: [...job.transcript, { role: "tool", tool_call_id: shot.id, content: JSON.stringify(result) }] });
    return job.id;
  };
  const plainJob = async () => (await jobs.createJob({ userId: "u1", objective: "Say hi", conversationId: null, transcript: [{ role: "user", content: "Say hi" }] })).id;
  const screenshotJob = () => observedJob();
  return { haiku, gemini, gateway, chats, store, embedder, jobs, runner, screenshotJob, observedJob, plainJob };
}

describe("D5 privacy boundary: screenshot-derived text stays with Claude Haiku 5.5", () => {
  it("1: after a screenshot the Job is planned by Haiku only, and is marked private", async () => {
    const t = setup(["You have a payslip open."]);
    const id = await t.screenshotJob();
    await t.runner.advance(id);
    expect((await t.jobs.getJob(id))!).toMatchObject({ state: "COMPLETED", model: PRIVATE_ROUTE });
    expect(t.haiku.requests).toHaveLength(1);
    expect(t.haiku.requests[0]!.onlyRoutes).toEqual([PRIVATE_ROUTE]);
    expect(t.gemini.requests).toHaveLength(0);
  });

  it("2: when Haiku fails the Job pauses and says why; no other model is asked; resuming tries Haiku again", async () => {
    const t = setup(["Back: you have a payslip open."], ["Gemini would answer"]);
    t.haiku.down = true;
    const id = await t.screenshotJob();
    await t.runner.advance(id);
    const paused = (await t.jobs.getJob(id))!;
    expect(paused).toMatchObject({ state: "PAUSED", pauseRequested: true });
    expect(paused.outcome).toContain("Nothing was sent to another model");
    expect(t.gemini.requests).toHaveLength(0);
    expect(t.chats.modelCalls.map((m) => m.model)).toEqual([PRIVATE_ROUTE]);
    expect(t.jobs.auditLog.some((a) => a.event === "job_paused")).toBe(true);
    // the owner resumes once Haiku is back
    t.haiku.down = false;
    await t.jobs.requestPause("u1", id, false);
    await t.runner.advance(id);
    expect((await t.jobs.getJob(id))!.state).toBe("COMPLETED");
    expect(t.gemini.requests).toHaveLength(0);
  });

  it("a refusal still ends the Job (pausing would only ask the same model again)", async () => {
    const t = setup();
    const refusing = new FakeProvider();
    refusing.once = async () => { throw new AttemptFailure("refused: cyber", false, "refused", 200); };
    const gateway = new RoutedGateway({ providers: { anthropic: refusing, google: t.gemini }, routes: [{ provider: "anthropic", model: "claude-haiku-5-5" }, { provider: "google", model: "gemini-4-hydrogen" }], retries: 0 });
    const runner = new JobRunner({ repo: t.jobs, gateway, tools: new ToolRegistry(deviceTools()), permissions: new PermissionEngine(new InMemoryPermissionStore()), modelLog: t.chats });
    const id = await t.screenshotJob();
    await runner.advance(id);
    expect((await t.jobs.getJob(id))!.state).toBe("FAILED");
    expect(t.gemini.requests).toHaveLength(0);
  });

  it("3, 4: memory tools are off: not offered, refused if called; nothing reaches the embedder or permanent memory", async () => {
    const t = setup([[call("remember", { content: `Owner's account: ${SECRET}`, category: "fact", confidence: 0.9 }), call("recall_memory", { query: SECRET })], "Done."]);
    const id = await t.screenshotJob();
    await t.runner.advance(id);
    const offered = (t.haiku.requests[0]!.tools ?? []).map((s) => s.function.name);
    expect(offered).toContain("pc_screenshot");
    for (const name of ["remember", "recall_memory", "correct_memory", "search_history"]) expect(offered).not.toContain(name);
    const steps = await t.jobs.listSteps(id);
    for (const name of ["remember", "recall_memory"]) expect(steps.find((s) => s.toolId === name)).toMatchObject({ status: "failed", error: expect.stringContaining("Memory is off") });
    expect(t.embedder.texts.join(" ")).not.toContain("PAYSLIP");
    expect(t.embedder.calls).toBe(0);
    expect(JSON.stringify(t.store)).not.toContain("PAYSLIP");
    expect((await t.jobs.getJob(id))!.state).toBe("COMPLETED");
  });

  it("5: a Job without a screenshot keeps its fallback and its memory", async () => {
    const t = setup([], [[call("remember", { content: "The owner likes tea", category: "preference", confidence: 0.9 })], "Hi."]);
    t.haiku.down = true;
    const id = await t.plainJob();
    await t.runner.advance(id);
    expect((await t.jobs.getJob(id))!).toMatchObject({ state: "COMPLETED", model: "google:gemini-4-hydrogen" });
    expect(t.gemini.requests[0]!.onlyRoutes).toBeUndefined();
    expect((t.gemini.requests[0]!.tools ?? []).map((s) => s.function.name)).toContain("remember");
    expect((await t.jobs.listSteps(id)).find((s) => s.toolId === "remember")).toMatchObject({ status: "succeeded" });
    expect(t.embedder.texts.join(" ")).toContain("tea");
  });

  it("D5.1: every PC tool is covered, observations and actions alike", () => {
    const listed = ["pc_list_running_apps", "pc_check_app_running", "pc_get_active_window", "pc_list_open_windows", "pc_get_system_info", "pc_get_cpu_usage",
      "pc_get_memory_usage", "pc_get_network_status", "pc_get_uptime", "pc_disk_usage", "pc_get_media_status", "pc_screenshot"];
    for (const id of listed) expect(PRIVATE_CONTEXT_TOOLS.has(id), id).toBe(true);
    expect([...PRIVATE_CONTEXT_TOOLS].sort()).toEqual(deviceTools().map((t) => t.id).sort());
    expect(holdsPrivateContext([{ toolId: "pc_get_memory_usage", status: "failed" }])).toBe(true); // a failure the PC reported carries its words
    expect(holdsPrivateContext([{ toolId: "pc_get_memory_usage", status: "denied" }])).toBe(false); // never reached the PC
    expect(holdsPrivateContext([{ toolId: "recall_memory", status: "succeeded" }])).toBe(false);
  });

  for (const tool of ["pc_list_open_windows", "pc_get_memory_usage", "pc_get_media_status"]) {
    it(`D5.1: after ${tool} the Job stays on Haiku, pauses instead of falling back, and has no memory`, async () => {
      const t = setup([], ["Gemini would answer"]);
      t.haiku.down = true;
      const id = await t.observedJob(tool);
      await t.runner.advance(id);
      expect((await t.jobs.getJob(id))!).toMatchObject({ state: "PAUSED", outcome: expect.stringContaining("information from the owner's PC") });
      expect(t.gemini.requests).toHaveLength(0);
      expect(t.haiku.requests[0]!.onlyRoutes).toEqual([PRIVATE_ROUTE]);
      expect((t.haiku.requests[0]!.tools ?? []).map((s) => s.function.name)).not.toContain("remember");
      expect(t.embedder.calls).toBe(0);
    });
  }

  it("the gateway itself refuses to send a private request anywhere else, even with no private route configured", async () => {
    const t = setup();
    const gw = new RoutedGateway({ providers: { google: t.gemini }, routes: [{ provider: "google", model: "gemini-4-hydrogen" }] });
    const err = await gw.complete({ messages: [{ role: "user", content: SECRET }], maxTokens: 10, onlyRoutes: [PRIVATE_ROUTE] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelGatewayError);
    expect((err as ModelGatewayError).kind).toBe("private_unavailable");
    expect(t.gemini.requests).toHaveLength(0);
  });
});
