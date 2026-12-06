import { describe, expect, it } from "vitest";
import { spokenReply } from "../assistant.js";

describe("spokenReply", () => {
  it("strips markdown, lists, brackets and links", () => {
    const out = spokenReply(
      "**Urgent:**\n\n1. **Vercel** payment failed (receipt #2640-9306) — see [billing](https://vercel.com/billing).\n- Discord [details] changed."
    );
    expect(out).toBe("Urgent: Vercel payment failed — see billing. Discord changed.");
  });

  it("drops cents from money but keeps other decimals", () => {
    expect(spokenReply("You paid $90.00 and 20.5 dollars, on version 2.5.")).toBe("You paid $90 and 20 dollars, on version 2.5.");
  });

  it("caps long replies at a sentence end", () => {
    const long = "This is one sentence about mail. ".repeat(20);
    const out = spokenReply(long);
    expect(out.length).toBeLessThanOrEqual(300);
    expect(out.endsWith(".")).toBe(true);
  });
});
