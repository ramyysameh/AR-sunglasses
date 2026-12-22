import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

// Static text check on the JSX source. JSX wraps lines and writes curly
// apostrophes as &rsquo;, so normalise both before comparing.
const source = readFileSync(
  new URL("../app/routes/privacy.jsx", import.meta.url),
  "utf8",
);
const text = source.replace(/&rsquo;/g, "'").replace(/\s+/g, " ");

describe("privacy page", () => {
  it("discloses anonymous daily try-on page visit counts", () => {
    expect(text).toContain(
      "Daily counts of how many times each store's try-on page was opened, grouped by where the visit came from (for example an AI assistant or the store's own product page). These counts contain no information about any individual shopper.",
    );
  });

  it("limits shopper data to those anonymous counts", () => {
    expect(text).toContain("beyond these anonymous daily counts");
    expect(text).not.toContain("We store no data about shoppers. ");
  });

  it("mentions the public shopper try-on page", () => {
    expect(text).toContain("ar-sunglasses-tryon.vercel.app");
  });

  it("carries the release date", () => {
    expect(text).toContain('const UPDATED = "23 December 2026"');
  });
});
