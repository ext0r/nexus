import { AppHttpError } from "../../errors/http-error.js";
import { isInputKind, PICKUP_MS, type CommandRecord, type DeviceCommandStore } from "./device-commands.js";
import { capabilityFor, PC_END_REASONS, type EndReason, type InputSessions } from "./input-sessions.js";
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
      /** D6 keyboard and mouse sessions */
      sessions?: InputSessions;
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
    const ended = await this.inputRefusal(cmd);
    if (ended) {
      await commands.transition(cmd.id, ["leased", "acknowledged"], { state: "cancelled", error: ended });
      await enqueue(cmd.jobId);
      throw new AppHttpError(409, "COMMAND_CANCELLED", ended);
    }
    const timeout = tools.get(cmd.kind)?.timeoutMs ?? 15_000;
    const now = new Date();
    const done = await commands.transition(cmd.id, ["acknowledged"], { state: "executing", leaseExpiresAt: new Date(now.getTime() + timeout + 30_000) }, now, attempt);
    if (!done) throw conflict((await commands.get(cmd.id, cmd.deviceId))!, attempt);
    return view(done);
  }

  /** D6: may this input command start now? The session has to be the one it was queued for, active and in time. */
  private async inputRefusal(cmd: CommandRecord): Promise<string | null> {
    if (!isInputKind(cmd.kind)) return null;
    const sessions = this.deps.sessions;
    const id = typeof cmd.input.session === "string" ? cmd.input.session : null;
    if (!sessions || !id) return "No control session.";
    if (cmd.kind === "pc_control_session") {
      const s = await sessions.store.get(id);
      return s?.state === "approved" && s.deviceId === cmd.deviceId ? null : "The control session was ended before it started.";
    }
    return sessions.refusal(id, cmd.deviceId, capabilityFor(String(cmd.input.action)));
  }

  /** The PC ended a session (owner input, Ctrl+Alt+End, lock, secure desktop, window change, ...). */
  async endSession(deviceId: string, sessionId: string, reason: string, detail: { error?: string } = {}) {
    const sessions = this.deps.sessions;
    const s = sessions ? await sessions.store.get(sessionId) : null;
    if (!sessions || !s || s.deviceId !== deviceId) throw new AppHttpError(404, "SESSION_NOT_FOUND", "No such control session for this PC.");
    if (!PC_END_REASONS.has(reason as EndReason)) throw new AppHttpError(400, "SESSION_END_REASON", "Unknown end reason.");
    const done = await sessions.end(s, reason as EndReason, { by: "pc", ...(detail.error ? { error: detail.error.slice(0, 300) } : {}) });
    if (done) await this.deps.enqueue(s.jobId);
    const now = done ?? (await sessions.store.get(sessionId))!;
    return { sessionId, state: now.state, endReason: now.endReason };
  }

  /** Cancels the owner's Jobs: nothing new starts. A running action is not interrupted; its outcome is still recorded. */
  async emergencyStop(userId: string): Promise<number> {
    await this.deps.sessions?.endAll(userId, "emergency_stop");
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
    if ((cmd.state === "leased" || cmd.state === "acknowledged") && isInputKind(cmd.kind)) {
      // input is never delivered again after a reconnect: it would be old input
      done = await commands.transition(cmd.id, ["leased", "acknowledged"], { state: "expired", error: "The PC reconnected before starting this input; it is never sent again." }, undefined, body.attempt);
    } else if (cmd.state === "leased" || cmd.state === "acknowledged") {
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
    await this.settleInput(done, body);
    await this.deps.enqueue(cmd.jobId);
    return view(done);
  }

  /** D6: a started session becomes active from now; a refused start ends it; every action is counted. */
  private async settleInput(cmd: CommandRecord, body: Outcome) {
    const sessions = this.deps.sessions;
    const id = typeof cmd.input.session === "string" ? cmd.input.session : null;
    if (!sessions || !id || !isInputKind(cmd.kind)) return;
    if (cmd.kind === "pc_input") return sessions.store.countAction(id, body.ok);
    const s = await sessions.store.get(id);
    if (!s) return;
    const started = body.ok && (body.result as { started?: unknown } | null)?.started === true;
    if (!started) {
      await sessions.end(s, "start_refused", { error: (body.error ?? "The PC did not start it.").slice(0, 300) });
      return;
    }
    const now = new Date();
    const active = await sessions.store.activate(id, now, new Date(now.getTime() + s.minutes * 60_000));
    if (active) await this.deps.jobs.audit({ userId: s.userId, jobId: s.jobId, stepId: s.stepId, toolId: "pc_control_session", event: "input_session_started", detail: { sessionId: id, deviceId: s.deviceId, expiresAt: active.expiresAt!.toISOString() } });
    else await this.deps.jobs.audit({ userId: s.userId, jobId: s.jobId, stepId: s.stepId, toolId: "pc_control_session", event: "input_session_start_after_end", detail: { sessionId: id } });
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
