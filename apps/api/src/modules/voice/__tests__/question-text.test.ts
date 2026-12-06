import { describe, expect, it } from "vitest";
import { questionText } from "../routes.js";

describe("questionText", () => {
  it("drops noise tags and noise-only transcripts", () => {
    expect(questionText("[background noise]")).toBe("");
    expect(questionText("(music) uh, hmm.")).toBe("");
    expect(questionText("You")).toBe("");
  });
  it("keeps real questions, minus tags", () => {
    expect(questionText("Uh, tell me my PC specs (laughs)")).toBe("Uh, tell me my PC specs");
    expect(questionText("¿Qué hora es?")).toBe("¿Qué hora es?");
  });
});
