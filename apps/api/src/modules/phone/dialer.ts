import type { AppConfig } from "../../config/env.js";
import { MAX_CALL_MS, type PlacedCalls } from "./call.js";

export function phoneCallsConfigured(config: AppConfig): boolean {
  return Boolean(config.DIAL_API_KEY && config.DIAL_FROM_NUMBER && config.DIAL_AUDIO_SECRET && config.OWNER_PHONE_NUMBER);
}

export class PhoneCallError extends Error {}

/**
 * Has Dial phone the owner; Jarvis opens with the greeting. The destination is always OWNER_PHONE_NUMBER: Nexus can
 * phone no one else. Dial connects only once the owner answers, which takes seconds, long after the id is stored.
 */
export async function placeOwnerCall(config: AppConfig, placed: PlacedCalls, greeting: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  if (!phoneCallsConfigured(config)) throw new PhoneCallError("Phone calls are not set up on this server.");
  const res = await fetchImpl("https://api.getdial.ai/api/v1/calls", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.DIAL_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ to: config.OWNER_PHONE_NUMBER, fromNumber: config.DIAL_FROM_NUMBER, outboundInstruction: "Jarvis calling its owner.", maxCallDurationSeconds: MAX_CALL_MS / 1000 }),
    signal: AbortSignal.timeout(15_000)
  });
  const answer = (await res.json().catch(() => ({}))) as { call?: { id?: string }; error?: { code?: string } };
  if (!res.ok || !answer.call?.id) throw new PhoneCallError(`Dial refused the call (${res.status}${answer.error?.code ? `, ${answer.error.code}` : ""}).`);
  await placed.put(answer.call.id, greeting);
  return answer.call.id;
}
