import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkRequestSignature, requestMessage, verifySignature, wsProofMessage } from "../machine-key.js";

// signed by the Windows tray (CompanionTransportTests.Cross_language_vector) with a throwaway key; verified here by Node
const vector = JSON.parse(readFileSync(new URL("./machine-key-vector.json", import.meta.url), "utf8")) as Record<string, string>;
const PATH = "/api/v1/jarvis/companion/commands/0b0c6a4e-3a0f-4d55-9a57-2f5e2b4f9d11/ack";

describe("Machine key, across C# and Node", () => {
  it("builds the same canonical messages as the tray", () => {
    expect(requestMessage("1765200000000", "post", PATH, Buffer.from(vector.body!, "utf8"))).toBe(vector.request);
    expect(wsProofMessage("0b0c6a4e-3a0f-4d55-9a57-2f5e2b4f9d11", "n0nce")).toBe(vector.proof);
  });

  it("verifies .NET's P1363 signatures, and nothing changed or swapped", () => {
    expect(verifySignature(vector.publicKey!, vector.request!, vector.requestSignature!)).toBe(true);
    expect(verifySignature(vector.publicKey!, vector.proof!, vector.proofSignature!)).toBe(true);
    expect(verifySignature(vector.publicKey!, vector.request!.replace("POST", "GET"), vector.requestSignature!)).toBe(false);
    // a socket proof never passes as a request signature, or the other way round
    expect(verifySignature(vector.publicKey!, vector.request!, vector.proofSignature!)).toBe(false);
    expect(verifySignature(vector.publicKey!, vector.proof!, vector.requestSignature!)).toBe(false);
  });

  it("checks a whole request the way the auth plugin does", () => {
    const request = {
      method: "POST", url: PATH, rawBody: Buffer.from(vector.body!, "utf8"),
      headers: { "x-nexus-timestamp": "1765200000000", "x-nexus-signature": vector.requestSignature! }
    };
    expect(() => checkRequestSignature(vector.publicKey, request, 1765200000000 + 60_000)).not.toThrow();
    expect(() => checkRequestSignature(vector.publicKey, request, 1765200000000 + 60_000)).toThrow(/already used/);
    // the malleated twin (r, n - s) also verifies, and is still refused as the same request
    const sig = Buffer.from(vector.requestSignature!, "base64");
    const n = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
    const s = BigInt("0x" + sig.subarray(32).toString("hex"));
    const twin = Buffer.concat([sig.subarray(0, 32), Buffer.from((n - s).toString(16).padStart(64, "0"), "hex")]).toString("base64");
    expect(verifySignature(vector.publicKey!, vector.request!, twin)).toBe(true);
    expect(() => checkRequestSignature(vector.publicKey, { ...request, headers: { ...request.headers, "x-nexus-signature": twin } }, 1765200000000 + 60_000)).toThrow(/already used/);
    expect(() => checkRequestSignature(vector.publicKey, request, 1765200000000 + 6 * 60_000)).toThrow(/clock/);
    expect(() => checkRequestSignature(null, request)).toThrow(/no machine key/);
  });
});
