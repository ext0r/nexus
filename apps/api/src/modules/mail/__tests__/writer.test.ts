import { describe, expect, it } from "vitest";
import { parseDeadlines } from "../writer.js";

describe("parseDeadlines", () => {
  const now = new Date("2026-12-05T12:00:00Z");
  it("keeps valid future dates and drops past, broken or far-off ones", () => {
    const text = 'Sure! ```json\n{"deadlines":[' +
      '{"title":"Pay invoice","dueAt":"2026-12-10T09:00:00-05:00","evidence":"due by Dec 10"},' +
      '{"title":"Old","dueAt":"2026-11-01T09:00:00Z"},' +
      '{"title":"Broken","dueAt":"next week"},' +
      '{"title":"Far","dueAt":"2029-01-01T00:00:00Z"}]}\n```';
    expect(parseDeadlines(text, now)).toEqual([{ title: "Pay invoice", dueAt: "2026-12-10T14:00:00.000Z", evidence: "due by Dec 10" }]);
  });
  it("returns nothing for non-JSON", () => {
    expect(parseDeadlines("No deadlines here.", now)).toEqual([]);
  });
});
