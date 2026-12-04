import { describe, expect, it } from "vitest";
import { LoginGuard, TotpReplayGuard } from "../login-guard.js";

describe("LoginGuard", () => {
  it("locks a key after repeated failures and unlocks after the lock period", () => {
    let now = 1_000_000;
    const guard = new LoginGuard(3, 60_000, 120_000, () => now);

    guard.recordFailure("login:owner");
    guard.recordFailure("login:owner");
    expect(guard.retryAfterSeconds("login:owner")).toBe(0);

    guard.recordFailure("login:owner");
    expect(guard.retryAfterSeconds("login:owner")).toBe(120);

    now += 119_000;
    expect(guard.retryAfterSeconds("login:owner")).toBe(1);
    now += 1_000;
    expect(guard.retryAfterSeconds("login:owner")).toBe(0);
  });

  it("forgets failures outside the window and on reset", () => {
    let now = 0;
    const guard = new LoginGuard(2, 10_000, 60_000, () => now);

    guard.recordFailure("k");
    now += 11_000;
    guard.recordFailure("k");
    expect(guard.retryAfterSeconds("k")).toBe(0);

    guard.reset("k");
    guard.recordFailure("k");
    expect(guard.retryAfterSeconds("k")).toBe(0);
  });

  it("stays bounded when flooded with unique usernames", () => {
    const guard = new LoginGuard();
    for (let i = 0; i < 6000; i++) guard.recordFailure("login:user" + i);
    // the most recent key is still tracked; size is capped internally
    expect(guard.retryAfterSeconds("login:user5999")).toBe(0);
    expect((guard as unknown as { failures: Map<string, unknown> }).failures.size).toBeLessThanOrEqual(5000);
  });
});

describe("TotpReplayGuard", () => {
  it("accepts each time step once and rejects older steps", () => {
    const guard = new TotpReplayGuard();
    expect(guard.accept("u1", 100)).toBe(true);
    expect(guard.accept("u1", 100)).toBe(false);
    expect(guard.accept("u1", 99)).toBe(false);
    expect(guard.accept("u1", 101)).toBe(true);
    expect(guard.accept("u2", 100)).toBe(true);
  });
});
