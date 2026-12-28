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

  it("discloses anonymous daily failure counts", () => {
    expect(text).toContain("Daily counts of how many times try-on failed in each store, grouped by the kind of problem");
  });

  it("limits shopper data to those counts and the features a store switched on", () => {
    expect(text).toContain(
      "Apart from these anonymous daily counts, and the try-on analytics and photo try-on data described below for stores that use those features, we store no data about shoppers.",
    );
    expect(text).not.toContain("beyond these anonymous daily counts");
    expect(text).toContain("<p>We store:</p>");
    expect(text).not.toContain("We store only the following");
    expect(text).not.toContain("We store no data about shoppers. ");
  });

  it("mentions the public shopper try-on page", () => {
    expect(text).toContain("ar-sunglasses-tryon.vercel.app");
  });

  it("no longer contradicts itself about shopper data", () => {
    expect(text).not.toContain("because none is ever collected");
    expect(text).not.toContain("we hold no shopper data");
    expect(text).not.toContain("only data belonging to the merchant");
  });

  it("has the new service providers sentence", () => {
    expect(text).toContain(
      "The live try-on camera feed is never sent to any provider. Apart from the anonymous daily counts, and the try-on analytics and photo try-on data described above for stores that use them, we hold no data about shoppers.",
    );
    expect(text).not.toContain("No camera data and no data about individual shoppers is sent");
    expect(text).not.toContain("The only shopper-related data we hold");
    expect(text).not.toContain("the only shopper-related records");
  });

  it("describes photo try-on accurately", () => {
    expect(text).toContain("Try on with a photo");
    expect(text).toContain("are sent to OpenAI");
    expect(text).toContain("We do not store the uploaded photo or the result");
    expect(text).toContain("a salted one-way hash of the shopper's IP address");
    expect(text).toContain("deleted after about two days, the next time the feature is used");
    expect(text).not.toContain("for up to two days");
    expect(text).not.toContain("cannot be linked back to a person");
    expect(text).toContain("which we use only to enforce daily limits, and, for stores that use try-on analytics,");
  });

  it("discloses the public listing in AI shopping search", () => {
    expect(text).toContain(
      "The public listing details of try-on products (name, image, price, availability, store name and links) for stores that are listed in AI shopping search, so AI shopping agents can find frames to try on. Merchants can turn this off in the app.",
    );
  });

  it("describes try-on analytics, and no longer says visitors are never counted", () => {
    expect(text).toContain("It is off unless the store switches it on, and it only counts visitors whose choice in the store's cookie settings allows analytics.");
    expect(text).toContain("The records are deleted after 90 days.");
    expect(text).toContain("We do not store the identifier itself");
    expect(text).toContain("how many times try-on was opened on each product");
    expect(text).not.toContain("We do not track individual visitors");
    expect(text).not.toContain("log try-on sessions");
  });

  it("carries the release date", () => {
    expect(text).toContain('const UPDATED = "28 December 2026"');
  });
});
