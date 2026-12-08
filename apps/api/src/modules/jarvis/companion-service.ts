import { AppHttpError } from "../../errors/http-error.js";
import { PICKUP_MS, type CommandRecord, type DeviceCommandStore } from "./device-commands.js";
import { resolveUncertain, TERMINAL_STATES, type JobRepository } from "./jobs.js";
import type { ToolRegistry } from "./tools.js";

export type Outcome = { ok: boolean; result?: unknown; error?: string };
export type JournalState = "none" | "received" | "refused" | "started" | "finished";
export type CommandView = ReturnType<typeof view>;

const view = (c: CommandRecord) => ({
  id: c.id, jobId: c.jobId, key: c.key, kind: c.kind, input: c.input, state: c.state, attempt: c.attempts, leaseExpiresAt: c.leaseExpiresAt?.toISOString() ?? null
});
const conflict = (cmd: CommandRecord, attempt?: number) =>
  attempt !== undefined && cmd.attempts !== attempt
    ? new AppHttpError(409, "COMMAND_STALE_DELIVERY", `This delivery (attempt ${attempt}) was superseded by attempt ${cmd.attempts}.`)
    : new AppHttpError(409, "COMMAND_STATE", `The command is ${cmd.state}.`);

/**
 * The PC's side of the D2 command state machine, shared by HTTPS polling and the WebSocket: one queue, one set of
 * conditional transitions, whichever transport carries the call. It only moves the command row and enqueues the Job;
 * the runner writes the step. Cancel and emergency stop refuse to start; they do not interrupt.
 */
export class CompanionCommandService {
  constructor(
    private readonly deps: {
      commands: DeviceCommandStore;
      jobs: JobRepository;
      tools: ToolRegistry;
      enqueue: (jobId: string) => Promise<void>;
      /** rechecked right before an action may start: throws when the PC may no longer act */
      gate?: (deviceId: string) => Promise<void>;
    }
  ) {}

  private async own(deviceId: string, id: string): Promise<CommandRecord> {
    const cmd = await this.deps.commands.get(id, deviceId);
    if (!cmd) throw new AppHttpError(404, "COMMAND_NOT_FOUND", "No such command for this PC.");
    return cmd;
  }

  async poll(deviceId: string) {
    return (await this.deps.commands.lease(deviceId, new Date(), 5)).map(view);
  }

  async ack(deviceId: string, id: string, attempt: number) {
    const cmd = await this.own(deviceId, id);
    const done = await this.deps.commands.transition(cmd.id, ["leased"], { state: "acknowledged" }, new Date(), attempt);
    if (done || (cmd.state === "acknowledged" && cmd.attempts === attempt)) return view(done ?? cmd);
    throw conflict(cmd, attempt);
  }

  async start(deviceId: string, id: string, attempt: number) {
    const { commands, jobs, enqueue, tools } = this.deps;
    const cmd = await this.own(deviceId, id);
    if (cmd.attempts !== attempt) throw conflict(cmd, attempt);
    const job = await jobs.getJob(cmd.jobId);
    // checked before the repeat case too: a start whose reply was lost must not go ahead after a stop.
    // The row stays executing; the PC's journal says "received", so its reconcile settles it as never started.
    const stopped = !job || job.cancelRequested || TERMINAL_STATES.has(job.state);
    if (cmd.state === "executing") {
      if (stopped) throw new AppHttpError(409, "COMMAND_CANCELLED", "The Job was cancelled; do not start.");
      if (this.deps.gate) await this.deps.gate(deviceId);
      return view(cmd); // a repeated start of this delivery: the PC's journal keeps it to one run
    }
    if (stopped) {
      await commands.transition(cmd.id, ["leased", "acknowledged"], { state: "cancelled", error: "Cancelled by the owner before it started." });
      await enqueue(cmd.jobId);
      throw new AppHttpError(409, "COMMAND_CANCELLED", "The Job was cancelled; do not start.");
    }
    if (this.deps.gate) await this.deps.gate(deviceId); // revoked, expired or switched off since the request was authenticated
    const timeout = tools.get(cmd.kind)?.timeoutMs ?? 15_000;
    const now = new Date();
    const done = await commands.transition(cmd.id, ["acknowledged"], { state: "executing", leaseExpiresAt: new Date(now.getTime() + timeout + 30_000) }, now, attempt);
    if (!done) throw conflict((await commands.get(cmd.id, cmd.deviceId))!, attempt);
    return view(done);
  }

  /** Cancels the owner's Jobs: nothing new starts. A running action is not interrupted; its outcome is still recorded. */
  async emergencyStop(userId: string): Promise<number> {
    const ids = await this.deps.jobs.requestCancel(userId);
    await this.deps.jobs.audit({ userId, event: "emergency_stop", detail: { jobs: ids.length, from: "companion" } });
    for (const id of ids) await this.deps.enqueue(id);
    return ids.length;
  }

  /** The PC is still working on it: extends that delivery's lease, so a long action is not taken for lost. */
  async progress(deviceId: string, id: string, attempt: number) {
    const cmd = await this.own(deviceId, id);
    const now = new Date();
    const done = await this.deps.commands.transition(cmd.id, ["executing"], { leaseExpiresAt: new Date(now.getTime() + 45_000) }, now, attempt);
    if (!done) throw conflict(cmd, attempt);
    return view(done);
  }

  /** The running pc_screenshot delivery an upload belongs to, and whether its Job was stopped meanwhile. */
  async screenshotTarget(deviceId: string, id: string, attempt: number) {
    const cmd = await this.own(deviceId, id);
    if (cmd.kind !== "pc_screenshot") throw new AppHttpError(409, "COMMAND_KIND", "This command does not take a screenshot.");
    if (cmd.state !== "executing" || cmd.attempts !== attempt) throw conflict(cmd, attempt);
    const job = await this.deps.jobs.getJob(cmd.jobId);
    return { userId: cmd.userId, conversationId: job?.conversationId ?? null, cancelled: !job || job.cancelRequested || TERMINAL_STATES.has(job.state) };
  }

  async result(deviceId: string, id: string, body: Outcome) {
    return this.settle(await this.own(deviceId, id), body);
  }

  // the PC will not run it: control switched off, an unknown kind, or an app outside its own allowlist
  async decline(deviceId: string, id: string, attempt: number, reason: string) {
    const cmd = await this.own(deviceId, id);
    const done = await this.deps.commands.transition(cmd.id, ["leased", "acknowledged"], { state: "declined", error: reason }, undefined, attempt);
    if (!done) {
      if (cmd.state === "declined") return view(cmd);
      throw conflict(cmd, attempt);
    }
    await this.deps.enqueue(cmd.jobId);
    return view(done);
  }

  /**
   * After a PC restart, for every journal entry it has not finished reporting. The journal is the evidence:
   * finished = that outcome; received or refused = it never started; started without an outcome, or no entry = unknown.
   */
  async reconcile(deviceId: string, id: string, body: Outcome & { journal: JournalState; attempt: number }) {
    const { commands, enqueue } = this.deps;
    const cmd = await this.own(deviceId, id);
    if (body.journal === "finished") return this.settle(cmd, body);
    let done: CommandRecord | null = null;
    if (cmd.state === "leased" || cmd.state === "acknowledged") {
      // the server never said start, so nothing ran: deliver it again, with a fresh pickup window
      // only for the delivery the journal saw; a newer delivery of the same command is left alone
      done = await commands.transition(cmd.id, ["leased", "acknowledged"], { state: "pending", leaseExpiresAt: null, expiresAt: new Date(Date.now() + PICKUP_MS) }, undefined, body.attempt);
    } else if (body.journal === "received" || body.journal === "refused") {
      // told to start, but the journal shows it never did: it did not happen; never delivered again after this
      done = await commands.transition(cmd.id, ["executing", "uncertain"], { state: "failed", error: "The PC's journal shows it never started." });
      if (done && cmd.state === "uncertain") await this.settleUncertainStep(done, { ok: false });
    } else {
      done = await commands.transition(cmd.id, ["executing"], { state: "uncertain", error: "The PC restarted during the action; it may or may not have happened." });
    }
    if (done) await enqueue(cmd.jobId);
    return view(done ?? (await commands.get(cmd.id, cmd.deviceId))!);
  }

  /** A reported outcome: once per key; a repeat of the same outcome is fine, a different one is refused. */
  private async settle(cmd: CommandRecord, body: Outcome) {
    const to = body.ok ? "succeeded" : "failed";
    const done = await this.deps.commands.transition(cmd.id, ["executing", "uncertain"], { state: to, result: body.result ?? null, error: body.ok ? null : (body.error ?? "Failed on the PC.") });
    if (!done) {
      const now = (await this.deps.commands.get(cmd.id, cmd.deviceId))!;
      if (now.state === to) return view(now);
      throw conflict(now);
    }
    if (cmd.state === "uncertain") await this.settleUncertainStep(done, body);
    await this.deps.enqueue(cmd.jobId);
    return view(done);
  }

  // the outcome arrived after the step was marked uncertain: settle it with the PC's evidence, unless the owner already did
  private async settleUncertainStep(cmd: CommandRecord, body: { ok: boolean; result?: unknown }) {
    const { jobs, tools } = this.deps;
    const step = (await jobs.listSteps(cmd.jobId)).find((s) => s.id === cmd.stepId);
    if (step?.status === "dispatched") return; // the runner has not marked it uncertain yet; it reads the command itself
    if (step?.status !== "uncertain") {
      await jobs.audit({ userId: cmd.userId, jobId: cmd.jobId, stepId: cmd.stepId, toolId: cmd.kind, event: "device_result_after_owner", detail: { ok: body.ok, ownerSaid: step?.status ?? null } });
      return;
    }
    const tool = tools.get(cmd.kind);
    const check = body.ok && tool?.verify ? await tool.verify(cmd.userId, step.input, body.result).catch(() => null) : null;
    if (body.ok && !check?.ok) return; // no confirmation: the owner still decides
    await resolveUncertain(jobs, {
      userId: cmd.userId, jobId: cmd.jobId, stepId: cmd.stepId, happened: body.ok, now: new Date(),
      note: body.ok ? `The PC reported afterwards. ${check!.evidence}` : "The PC reported afterwards: it failed.", result: body.result
    });
  }
}
