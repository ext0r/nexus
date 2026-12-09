import type { AppConfig } from "../../config/env.js";
import { MAX_CALL_MS, type PlacedCalls } from "./call.js";

/** The owner's phones, first choice first: the only numbers Nexus ever calls. */
export const ownerPhones = (config: AppConfig): string[] => [config.OWNER_PHONE_NUMBER, config.OWNER_PHONE_NUMBER_2].map((n) => n.trim()).filter(Boolean);

export function phoneCallsConfigured(config: AppConfig): boolean {
  return Boolean(config.DIAL_API_KEY && config.DIAL_FROM_NUMBER && config.DIAL_AUDIO_SECRET && ownerPhones(config).length);
}

export class PhoneCallError extends Error {}

/**
 * Has Dial phone the owner; Jarvis opens with the greeting. Only the owner's phones are ever dialled: the first, then
 * the second when Dial refuses the first (a region it can't call, say). Dial connects only once the owner answers,
 * which takes seconds, long after the id is stored.
 */
export async function placeOwnerCall(config: AppConfig, placed: PlacedCalls, greeting: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  if (!phoneCallsConfigured(config)) throw new PhoneCallError("Phone calls are not set up on this server.");
  const refusals: string[] = [];
  for (const [i, to] of ownerPhones(config).entries()) {
    const res = await fetchImpl("https://api.getdial.ai/api/v1/calls", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.DIAL_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ to, fromNumber: config.DIAL_FROM_NUMBER, outboundInstruction: "Jarvis calling its owner.", maxCallDurationSeconds: MAX_CALL_MS / 1000 }),
      signal: AbortSignal.timeout(15_000)
    });
    const answer = (await res.json().catch(() => ({}))) as { call?: { id?: string }; code?: string; error?: { code?: string } | string };
    if (res.ok && answer.call?.id) {
      await placed.put(answer.call.id, greeting);
      return answer.call.id;
    }
    const code = typeof answer.error === "object" ? answer.error?.code : answer.code;
    refusals.push(`phone ${i + 1}: ${res.status}${code ? `, ${code}` : ""}`);
  }
  throw new PhoneCallError(`Dial refused the call (${refusals.join("; ")}).`);
}
