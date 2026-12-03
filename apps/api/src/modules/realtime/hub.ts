import { generateOpaqueToken, hashToken } from "../../crypto/tokens.js";

export interface RealtimeSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface RealtimeEventEnvelope {
  type: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

interface PendingTicket {
  userId: string;
  expiresAtMs: number;
}

const TICKET_TTL_MS = 30_000;
const WS_OPEN_STATE = 1;

export class RealtimeHub {
  private readonly tickets = new Map<string, PendingTicket>();
  private readonly socketsByUser = new Map<string, Set<RealtimeSocket>>();

  issueTicket(userId: string, nowMs = Date.now()): { ticket: string; expiresInSeconds: number } {
    this.pruneExpiredTickets(nowMs);
    const ticket = generateOpaqueToken(24);
    this.tickets.set(hashToken(ticket), {
      userId,
      expiresAtMs: nowMs + TICKET_TTL_MS
    });
    return {
      ticket,
      expiresInSeconds: Math.floor(TICKET_TTL_MS / 1000)
    };
  }

  consumeTicket(rawTicket: string, nowMs = Date.now()): string | null {
    this.pruneExpiredTickets(nowMs);
    if (!rawTicket) {
      return null;
    }
    const key = hashToken(rawTicket);
    const entry = this.tickets.get(key);
    if (!entry) {
      return null;
    }
    this.tickets.delete(key);
    if (entry.expiresAtMs <= nowMs) {
      return null;
    }
    return entry.userId;
  }

  addSocket(userId: string, socket: RealtimeSocket): void {
    let set = this.socketsByUser.get(userId);
    if (!set) {
      set = new Set();
      this.socketsByUser.set(userId, set);
    }
    set.add(socket);
  }

  removeSocket(userId: string, socket: RealtimeSocket): void {
    const set = this.socketsByUser.get(userId);
    if (!set) {
      return;
    }
    set.delete(socket);
    if (set.size === 0) {
      this.socketsByUser.delete(userId);
    }
  }

  publishToUser(userId: string, type: string, payload: Record<string, unknown>): number {
    const set = this.socketsByUser.get(userId);
    if (!set || set.size === 0) {
      return 0;
    }

    const message = JSON.stringify({
      type,
      timestamp: new Date().toISOString(),
      payload
    } satisfies RealtimeEventEnvelope);

    let sent = 0;
    for (const socket of set) {
      if (socket.readyState === WS_OPEN_STATE) {
        socket.send(message);
        sent += 1;
      }
    }
    return sent;
  }

  getConnectionCount(userId?: string): number {
    if (userId) {
      return this.socketsByUser.get(userId)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.socketsByUser.values()) {
      total += set.size;
    }
    return total;
  }

  private pruneExpiredTickets(nowMs: number): void {
    for (const [key, entry] of this.tickets.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.tickets.delete(key);
      }
    }
  }
}
