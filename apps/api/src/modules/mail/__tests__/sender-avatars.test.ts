import { describe, expect, it } from "vitest";
import { SenderAvatarCache } from "../sender-avatars.js";

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);

describe("SenderAvatarCache", () => {
  it("returns pictures only for senders who have one and asks Gravatar once per sender", async () => {
    const asked: string[] = [];
    const cache = new SenderAvatarCache(async (url) => {
      asked.push(url);
      const has = url.includes(SenderAvatarCache.hash("has@pic.com"));
      const html = url.includes(SenderAvatarCache.hash("html@x.com"));
      return { status: has || html ? 200 : 404, arrayBuffer: async () => new Uint8Array(html ? Buffer.from("<html>") : png).buffer };
    });

    const first = await cache.lookup(["Has@Pic.com", "none@x.com", "html@x.com", "not an email"]);
    expect(Object.keys(first.avatars)).toEqual(["has@pic.com"]);
    expect(first.avatars["has@pic.com"]!.mime).toBe("image/png");
    expect(first.pending).toEqual([]);
    expect(asked).toHaveLength(3);
    expect(asked.every((u) => u.includes("d=404") && !u.includes("@"))).toBe(true);

    await cache.lookup(["has@pic.com", "none@x.com"]);
    expect(asked).toHaveLength(3); // both answers, picture and "none", were cached
  });

  it("does not cache a network failure", async () => {
    let calls = 0;
    const cache = new SenderAvatarCache(async () => { calls++; throw new Error("offline"); });
    expect((await cache.lookup(["a@b.com"])).pending).toEqual(["a@b.com"]);
    await cache.lookup(["a@b.com"]);
    expect(calls).toBe(2);
  });

  it("reports senders over the per-call budget as pending", async () => {
    const cache = new SenderAvatarCache(async () => ({ status: 404, arrayBuffer: async () => new ArrayBuffer(0) }));
    const r = await cache.lookup(["a@x.com", "b@x.com", "c@x.com"], 2);
    expect(r.pending).toEqual(["c@x.com"]);
  });
});
