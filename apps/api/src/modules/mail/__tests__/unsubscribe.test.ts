import { describe, expect, it } from "vitest";
import { parseUnsubscribe } from "../unsubscribe.js";

describe("parseUnsubscribe", () => {
  it("reads both forms from the header", () => {
    expect(parseUnsubscribe("<mailto:u@list.example.com?subject=unsub>, <https://example.com/u?id=1>", null)).toEqual({
      web: "https://example.com/u?id=1",
      mail: "mailto:u@list.example.com?subject=unsub"
    });
  });

  it("ignores plain http and falls back to a body link that says unsubscribe", () => {
    const html = '<p><a href="https://shop.example.com/">Shop</a> <a href="https://shop.example.com/prefs?a=1&amp;b=2"><span>Unsubscribe</span></a></p>';
    expect(parseUnsubscribe("<http://insecure.example.com/u>", html)).toEqual({ web: "https://shop.example.com/prefs?a=1&b=2", mail: null });
  });

  it("returns null when there is nothing", () => {
    expect(parseUnsubscribe(null, '<a href="https://x.example.com">Read more</a>')).toBeNull();
  });
});
