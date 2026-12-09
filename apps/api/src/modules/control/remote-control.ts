import { randomUUID } from "node:crypto";

export type ControlKind =
  | "screenshot"
  | "kill_app"
  | "shutdown"
  | "restart"
  | "sleep"
  | "lock"
  | "cancel_shutdown"
  | "open_app"
  | "media"
  | "open_url";

/** Media keys the desktop app can press (they reach Spotify or whatever is playing). */
// discord_*: Discord's default global hotkeys (Ctrl+Shift+D deafen, Ctrl+Shift+M mute); needs a tray from 0.6.0b
export const MEDIA_ACTIONS = ["play_pause", "next", "previous", "volume_up", "volume_down", "mute", "discord_deafen", "discord_mute"] as const;
export const BROWSERS = ["default", "chrome", "brave", "edge", "firefox"] as const;
export type ControlStatus = "awaiting_confirm" | "queued" | "sent" | "done" | "failed" | "cancelled" | "expired";

/** Kinds that change or end something on the machine: they never run without the owner pressing Confirm. */
export const NEEDS_CONFIRM: ReadonlySet<ControlKind> = new Set(["shutdown", "restart", "sleep"]); // closing an app is the owner's everyday request: no Confirm

export interface ScreenInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  primary: boolean;
}

export interface ControlDevice {
  deviceId: string;
  name: string;
  screens: ScreenInfo[];
  lastSeenAt: Date;
}

export interface ControlCommand {
  id: string;
  userId: string;
  deviceId: string;
  deviceName: string;
  kind: ControlKind;
  args: { screen?: number | "all"; name?: string; action?: string; url?: string; browser?: string };
  summary: string;
  status: ControlStatus;
  createdAt: Date;
  message: string | null;
  image: Buffer | null;
}

const ONLINE_MS = 30_000;
const KEEP_MS = 30 * 60_000;
const CONFIRM_MS = 10 * 60_000;

/**
 * Commands for the user's own machines, picked up by the Nexus desktop app (it polls every few seconds).
 * shortcut: kept in API memory, so a restart drops pending commands and screenshots; move to Redis if the API ever runs as several instances.
 */
export class RemoteControl {
  private readonly devices = new Map<string, Map<string, ControlDevice>>();
  private readonly commands = new Map<string, ControlCommand>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  /** The desktop app checks in: refreshes the device and takes every queued command. */
  poll(userId: string, device: Omit<ControlDevice, "lastSeenAt">): ControlCommand[] {
    this.prune();
    const mine = this.devices.get(userId) ?? new Map<string, ControlDevice>();
    mine.set(device.deviceId, { ...device, lastSeenAt: this.now() });
    this.devices.set(userId, mine);
    const due = [...this.commands.values()].filter(
      (c) => c.userId === userId && c.deviceId === device.deviceId && c.status === "queued"
    );
    for (const c of due) c.status = "sent";
    return due;
  }

  listDevices(userId: string): Array<ControlDevice & { online: boolean }> {
    const cutoff = this.now().getTime() - ONLINE_MS;
    return [...(this.devices.get(userId)?.values() ?? [])]
      .map((d) => ({ ...d, online: d.lastSeenAt.getTime() >= cutoff }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  }

  /** Finds the machine a request means: by name, or the only online one. Returns an error sentence otherwise. */
  resolveDevice(userId: string, hint?: string): ControlDevice | string {
    const all = this.listDevices(userId);
    const online = all.filter((d) => d.online);
    const wanted = hint?.trim().toLowerCase();
    if (wanted) {
      const match = all.find((d) => d.deviceId === hint || d.name.toLowerCase() === wanted) ??
        all.find((d) => d.name.toLowerCase().includes(wanted));
      if (!match) return `No machine called "${hint}". Known: ${all.map((d) => d.name).join(", ") || "none"}.`;
      if (!match.online) return `${match.name} is offline (the Nexus desktop app is not running there).`;
      return match;
    }
    if (online.length === 1) return online[0]!;
    if (online.length === 0) return "No machine is online. The Nexus desktop app must be running and signed in on it.";
    return `Several machines are online: ${online.map((d) => d.name).join(", ")}. Which one?`;
  }

  create(userId: string, device: ControlDevice, kind: ControlKind, args: ControlCommand["args"], confirmed: boolean): ControlCommand {
    const cmd: ControlCommand = {
      id: randomUUID(),
      userId,
      deviceId: device.deviceId,
      deviceName: device.name,
      kind,
      args,
      summary: describe(kind, args, device),
      status: NEEDS_CONFIRM.has(kind) && !confirmed ? "awaiting_confirm" : "queued",
      createdAt: this.now(),
      message: null,
      image: null
    };
    this.commands.set(cmd.id, cmd);
    return cmd;
  }

  get(userId: string, id: string): ControlCommand | null {
    const c = this.commands.get(id);
    return c && c.userId === userId ? c : null;
  }

  confirm(userId: string, id: string): ControlCommand | null {
    const c = this.get(userId, id);
    if (c?.status === "awaiting_confirm") c.status = "queued";
    return c;
  }

  cancel(userId: string, id: string): ControlCommand | null {
    const c = this.get(userId, id);
    if (c && (c.status === "awaiting_confirm" || c.status === "queued")) c.status = "cancelled";
    return c;
  }

  /** Only the machine the command was sent to can report on it. */
  complete(userId: string, id: string, deviceId: string, ok: boolean, message: string, image: Buffer | null): ControlCommand | null {
    const c = this.get(userId, id);
    if (!c || c.deviceId !== deviceId || c.status !== "sent") return null;
    c.status = ok ? "done" : "failed";
    c.message = message.slice(0, 500);
    c.image = image;
    return c;
  }

  /** Waits for the desktop app to finish a command (used by the assistant for screenshots). */
  async waitFor(userId: string, id: string, timeoutMs: number): Promise<ControlCommand | null> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const c = this.get(userId, id);
      if (!c || ["done", "failed", "cancelled", "expired"].includes(c.status) || Date.now() >= end) return c;
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  private prune(): void {
    const t = this.now().getTime();
    for (const [id, c] of this.commands) {
      const age = t - c.createdAt.getTime();
      if (age > KEEP_MS) this.commands.delete(id);
      else if (c.status === "awaiting_confirm" && age > CONFIRM_MS) c.status = "expired";
      else if (c.status === "queued" && age > CONFIRM_MS) c.status = "expired";
    }
  }
}

function describe(kind: ControlKind, args: ControlCommand["args"], device: ControlDevice): string {
  const on = device.name;
  switch (kind) {
    case "screenshot": {
      const s = typeof args.screen === "number" ? device.screens.find((x) => x.index === args.screen) : undefined;
      return `Screenshot of ${s ? `screen ${s.index + 1}${s.primary ? " (main)" : ""}` : "all screens"} on ${on}`;
    }
    case "kill_app":
      return `Close every "${args.name}" process on ${on}`;
    case "shutdown":
      return `Shut down ${on} (60-second warning)`;
    case "restart":
      return `Restart ${on} (60-second warning)`;
    case "sleep":
      return `Put ${on} to sleep`;
    case "lock":
      return `Lock ${on}`;
    case "cancel_shutdown":
      return `Cancel a pending shutdown or restart on ${on}`;
    case "open_app":
      return `Open ${args.name} on ${on}`;
    case "media":
      return `${(args.action ?? "").replace(/_/g, " ")} on ${on}`;
    case "open_url":
      return `Open ${args.url}${args.browser && args.browser !== "default" ? ` in ${args.browser}` : ""} on ${on}`;
  }
}

export function publicCommand(c: ControlCommand) {
  return {
    id: c.id,
    deviceName: c.deviceName,
    kind: c.kind,
    summary: c.summary,
    status: c.status,
    message: c.message,
    hasImage: c.image !== null,
    createdAt: c.createdAt.toISOString()
  };
}
