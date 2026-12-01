import { describe, expect, it } from "vitest";
import { checkManifest } from "../scripts/lib/manifest-check.mjs";

const MANIFEST = {
  id: "paseo-multi-profile",
  icon: "assets/icon.png",
  media: [
    "assets/screenshots/sidebar-tree.png",
    "assets/screenshots/workspace-menu.png",
    "assets/screenshots/profiles-screen.png",
  ],
  requirements: { paseo: ">=0.17.4" },
};
const FILES = ["paseo-plugin.json", "OVERVIEW.*.md", "assets/"];
const GOOD = { exists: true, isFile: true, isSymlink: false, realInside: true };
const good = () => GOOD;

const withMedia = (media) => ({ ...MANIFEST, media });
const check = (manifest, fsInfo = good) => checkManifest(manifest, FILES, fsInfo);
const without = (key) => {
  const { [key]: _removed, ...rest } = MANIFEST;
  return rest;
};

describe("checkManifest", () => {
  it("accepts the manifest", () => {
    expect(check(MANIFEST)).toEqual([]);
  });

  it("accepts an https URL without looking for a file", () => {
    const fsInfo = (path) => ({ ...GOOD, exists: !path.startsWith("https") });
    expect(check(withMedia(["https://example.com/x.png"]), fsInfo)).toEqual([]);
  });

  const notRelative = "media[0] is not a relative path inside the package";

  it.each([
    ["a parent path", withMedia(["../x.png"]), notRelative],
    ["an absolute path", withMedia(["/abs.png"]), notRelative],
    ["a backslash", withMedia(["a\\b.png"]), notRelative],
    ["another scheme", withMedia(["file:x.png"]), notRelative],
    ["http", withMedia(["http://x/y.png"]), "media[0] must use https"],
    ["a broken URL", withMedia(["https://"]), "media[0] is not a valid URL"],
    ["a path outside files", withMedia(["docs/x.png"]), "media[0] is not shipped (not under package.json files)"],
    ["a glob entry", withMedia(["OVERVIEW.de.md"]), "media[0] is not shipped (not under package.json files)"],
    ["a number", withMedia([5]), "media[0] must be a string"],
    ["media as a string", withMedia("x"), "media must be an array"],
    ["no media", without("media"), "media must be an array"],
    ["no icon", without("icon"), "icon is required"],
    ["an svg icon", { ...MANIFEST, icon: "assets/icon.svg" }, "icon must be a .png"],
    ["an icon outside the package", { ...MANIFEST, icon: "../icon.png" }, "icon is not a relative path inside the package"],
    ["no id", { ...MANIFEST, id: "" }, "id is required"],
    ["no requirement", { ...MANIFEST, requirements: {} }, "requirements.paseo is required"],
  ])("reports %s", (_name, manifest, expected) => {
    expect(check(manifest)).toEqual([expected]);
  });

  it.each([
    [{ exists: false }, "media[0] not found: assets/missing.png"],
    [{ isSymlink: true }, "media[0] must not be a symlink"],
    [{ realInside: false }, "media[0] resolves outside the package"],
    [{ isFile: false }, "media[0] is not a file"],
  ])("reports file facts %j", (facts, expected) => {
    const fsInfo = (path) => (path === "assets/missing.png" ? { ...GOOD, ...facts } : GOOD);
    expect(check(withMedia(["assets/missing.png"]), fsInfo)).toEqual([expected]);
  });

  it("lists every problem together", () => {
    expect(check(null)).toEqual([
      "id is required",
      "requirements.paseo is required",
      "icon is required",
      "media must be an array",
    ]);
  });
});
