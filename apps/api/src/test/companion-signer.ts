import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { requestMessage, wsProofMessage } from "../modules/jarvis/machine-key.js";

/** The PC's machine key, as the tray holds it, for tests. */
export function newMachineKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), privateKey };
}

const keysByMachine = new Map<string, KeyObject>();
const lastStamp = new Map<string, number>();

/** after enrolment: requests from this machine (x-nexus-device-id) get signed with its key, across rotations */
export const bindKey = (machineId: string, privateKey: KeyObject) => void keysByMachine.set(machineId, privateKey);

/** inject options with the body as the exact bytes sent and, for an enrolled PC, its signature over them */
export function signed(method: string, url: string, headers: Record<string, string>, payload?: object, at?: number) {
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  const out: Record<string, string> = { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) };
  const machine = headers["x-nexus-device-id"];
  const key = machine && headers.authorization ? keysByMachine.get(machine) : undefined;
  if (key && machine) {
    // like requests a real PC sends milliseconds apart: two identical ones signed in the same millisecond are one
    // message, and the server rightly refuses the second as a replay (see companion.test.ts). An explicit `at` is kept.
    const stamp = at ?? Math.max(Date.now(), (lastStamp.get(machine) ?? 0) + 1);
    if (at === undefined) lastStamp.set(machine, stamp);
    const ts = String(stamp);
    out["x-nexus-timestamp"] = ts;
    out["x-nexus-signature"] = sign("sha256", Buffer.from(requestMessage(ts, method, url, Buffer.from(body ?? "", "utf8"))), { key, dsaEncoding: "ieee-p1363" }).toString("base64");
  }
  return { method: method as "GET", url, headers: out, ...(body !== undefined ? { payload: body } : {}) };
}

export const wsProof = (privateKey: KeyObject, deviceRowId: string, nonce: string) =>
  sign("sha256", Buffer.from(wsProofMessage(deviceRowId, nonce)), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
