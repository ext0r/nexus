import { describe, expect, it } from "vitest";
import { categorizeEmail } from "../categorizer.js";
import { buildPreviewSnippet, sanitizeEmailHtml } from "../sanitizer.js";

describe("sanitizeEmailHtml and buildPreviewSnippet", () => {
  it("strips dangerous tags, event handlers, and javascript URIs while keeping safe content", () => {
    const dirty = `
      <style>body { display: none; }</style>
      <div onclick="alert(1)" onload='steal()'>
        <p>Your invoice is ready.</p>
        <script>fetch('https://evil.test')</script>
        <iframe src="https://evil.test/frame"></iframe>
        <a href="javascript:alert(2)">Bad Link</a>
        <a href="https://stripe.com/receipts/123">View Receipt</a>
      </div>
    `;
    const clean = sanitizeEmailHtml(dirty);
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("<style");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("onload");
    expect(clean).not.toContain("javascript:");
    expect(clean).toContain("Your invoice is ready.");
    expect(clean).toContain('href="https://stripe.com/receipts/123"');
  });

  it("collapses whitespace and truncates snippets cleanly", () => {
    expect(buildPreviewSnippet("  Hello \n\n  world   from   Nexus  ", 50)).toBe(
      "Hello world from Nexus"
    );
    expect(buildPreviewSnippet("A".repeat(200), 20)).toBe(`${"A".repeat(17)}...`);
  });
});

describe("categorizeEmail", () => {
  it("classifies delivery, infrastructure, finance, newsletters, and primary emails", () => {
    expect(
      categorizeEmail({
        from: "auto-confirm@amazon.com",
        subject: "Your package is out for delivery today",
        snippet: "Tracking TBA1234567890"
      })
    ).toBe("delivery");

    expect(
      categorizeEmail({
        from: "alerts@github.com",
        subject: "XCC EC2 SSL certificate expiring soon",
        snippet: "Action required on infrastructure node"
      })
    ).toBe("infrastructure");

    expect(
      categorizeEmail({
        from: "receipts@stripe.com",
        subject: "Your receipt from OpenRouter",
        snippet: "Invoice #9921 paid"
      })
    ).toBe("finance");

    expect(
      categorizeEmail({
        from: "digest@example.com",
        subject: "Weekly Tech Roundup",
        snippet: "Click here to unsubscribe anytime"
      })
    ).toBe("newsletters");

    expect(
      categorizeEmail({
        from: "friend@example.com",
        subject: "Dinner tonight?",
        snippet: "Let me know what time works."
      })
    ).toBe("primary");
  });
});
