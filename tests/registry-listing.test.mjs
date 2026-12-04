import { describe, expect, it } from "vitest";
import {
  ListingError,
  checkMediaResponse,
  listingMedia,
  registryRecord,
} from "../scripts/lib/registry-listing.mjs";

const SHA = "a".repeat(40);
const WHERE = { owner: "bearyjd", repo: "paseo-multi-profile", sha: SHA };
const MANIFEST = {
  id: "paseo-multi-profile",
  media: [
    "assets/screenshots/sidebar-tree.png",
    "assets/screenshots/workspace-menu.png",
    "assets/screenshots/profiles-screen.png",
  ],
};
const raw = (name) =>
  `https://raw.githubusercontent.com/bearyjd/paseo-multi-profile/${SHA}/assets/screenshots/${name}.png`;

describe("listingMedia", () => {
  it("pins the screenshots to the commit, in order", () => {
    expect(listingMedia(MANIFEST, WHERE)).toEqual([
      raw("sidebar-tree"),
      raw("workspace-menu"),
      raw("profiles-screen"),
    ]);
  });

  it.each([
    ["empty media", { media: [] }],
    ["missing media", {}],
    ["media that is not an array", { media: "x" }],
    ["no manifest", null],
  ])("rejects %s", (_name, manifest) => {
    expect(() => listingMedia(manifest, WHERE)).toThrow(
      new ListingError(`paseo-plugin.json at ${SHA} has no media`),
    );
  });

  it.each(["docs/x.png", "../x.png", "https://e/x.png", 5, "assets/screenshots/x.jpg", "assets/screenshots/a/b.png"])(
    "rejects the entry %j",
    (entry) => {
      expect(() => listingMedia({ media: [entry] }, WHERE)).toThrow(
        "media[0] is not an assets/screenshots/*.png path",
      );
    },
  );
});

describe("listingMedia encoding", () => {
  it.each([
    ["a b.png", "a%20b.png"],
    ["a%20b.png", "a%2520b.png"],
    ["café.png", "caf%C3%A9.png"],
  ])("encodes %s as %s", (name, encoded) => {
    const [url] = listingMedia({ media: [`assets/screenshots/${name}`] }, WHERE);
    expect(url).toBe(`https://raw.githubusercontent.com/bearyjd/paseo-multi-profile/${SHA}/assets/screenshots/${encoded}`);
  });
});

describe("listingMedia bad names", () => {
  it("reports a file name that cannot be encoded instead of throwing", () => {
    expect(() => listingMedia({ media: ["assets/screenshots/\ud800.png"] }, WHERE)).toThrow(
      new ListingError("media[0] is not a valid file name"),
    );
  });
});

describe("checkMediaResponse", () => {
  const url = "https://example.test/x.png";

  it.each(["image/png", "image/png; charset=binary", "IMAGE/PNG"])("accepts %s", (contentType) => {
    expect(checkMediaResponse(url, { status: 200, contentType })).toBeNull();
  });

  it.each([
    [{ status: 404, contentType: "text/plain" }, `${url} returned 404 text/plain`],
    [{ status: 200, contentType: "text/html" }, `${url} returned 200 text/html`],
    [{ status: 200, contentType: "image/jpeg" }, `${url} returned 200 image/jpeg`],
    [{ status: 200 }, `${url} returned 200`],
    [{ error: "timeout" }, `${url} returned timeout`],
  ])("reports %j", (response, expected) => {
    expect(checkMediaResponse(url, response)).toBe(expected);
  });
});

describe("registryRecord", () => {
  it("sets the pins and the listing media for a commit", () => {
    const media = listingMedia(MANIFEST, WHERE);
    expect(registryRecord(MANIFEST, { ...WHERE, media })).toEqual({
      id: "bearyjd/paseo-multi-profile",
      artifact: {
        kind: "git",
        remote: "https://github.com/bearyjd/paseo-multi-profile.git",
        commit: SHA,
      },
      repository: { url: "https://github.com/bearyjd/paseo-multi-profile", commit: SHA },
      listing: { media },
    });
  });

  it("lowercases the owner", () => {
    expect(registryRecord(MANIFEST, { ...WHERE, owner: "BearyJD", media: [] }).id).toBe(
      "bearyjd/paseo-multi-profile",
    );
  });

  it.each(["Not_Valid", "has space", "", undefined])("rejects the manifest id %j", (id) => {
    expect(() => registryRecord({ id }, { ...WHERE, media: [] })).toThrow(/is not a valid registry id/);
  });
});
