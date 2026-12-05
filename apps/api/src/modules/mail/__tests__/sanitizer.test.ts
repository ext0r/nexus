import { describe, expect, it } from "vitest";
import { buildPreviewSnippet, htmlToText } from "../sanitizer.js";

describe("htmlToText", () => {
  it("drops style blocks, comments and preheader padding, keeps the words", () => {
    const html =
      '<html><head><style>u + .body .blend-wrapper { background-color: #161616 !important; }</style></head>' +
      "<body><!-- tracking --><div>May&reg; and other&nbsp;videos</div>&#847;&zwnj;&#8203;<p>Watch &amp; enjoy</p></body></html>";
    const text = htmlToText(html);
    expect(text).not.toContain("blend-wrapper");
    expect(text).not.toContain("tracking");
    expect(buildPreviewSnippet(text)).toBe("May® and other videos Watch & enjoy");
  });
});
