import { describe, expect, it } from "vitest";
import {
  findSection,
  isVersion,
  lint,
  nextVersion,
  rollUnreleased,
  unreleasedBody,
} from "../scripts/lib/changelog.mjs";

const REPO = "https://github.com/o/r";

const SKELETON = `# Changelog

## [Unreleased]

## [0.2.0] - 2026-11-28

- Releases are automated: stable releases from v* tags.
- Roadmap-feature and build-feature playbooks added.

## [0.1.0] - 2026-11-27

### Included

- Profiles

[Unreleased]: ${REPO}/compare/v0.2.0...HEAD
[0.2.0]: ${REPO}/compare/v0.1.0...v0.2.0
[0.1.0]: ${REPO}/releases/tag/v0.1.0
`;

const withEntries = SKELETON.replace("## [Unreleased]\n", "## [Unreleased]\n\n- x\n- y\n");
const crlf = (text) => text.replace(/\n/g, "\r\n");
const code = (expected) => expect.objectContaining({ code: expected });

describe("findSection", () => {
  it("reports 0 matches", () => {
    expect(() => findSection(SKELETON, "1.0.0")).toThrow(code("NO_SECTION"));
  });

  it("returns the single match", () => {
    const section = findSection(SKELETON, "0.2.0");
    expect(section.body.startsWith("- Releases are automated")).toBe(true);
    expect(section.body).toContain("playbooks");
    expect(section.heading).toBe("## [0.2.0] - 2026-11-28");
    expect(SKELETON.split("\n")[section.end]).toBe("## [0.1.0] - 2026-11-27");
  });

  it("rejects duplicates", () => {
    const text = "## [0.2.0] - 2026-01-01\n\n- a\n\n## [0.2.0] - 2026-01-02\n\n- b\n";
    expect(() => findSection(text, "0.2.0")).toThrow(code("DUPLICATE_SECTION"));
  });

  it("does not match a longer version", () => {
    const text = "## [0.2.0-x]\n\n- a\n";
    expect(() => findSection(text, "0.2.0")).toThrow(code("NO_SECTION"));
  });

  it("treats a section with only subheadings as empty", () => {
    const text = "## [1.0.0]\n\n### Added\n\n## [0.9.0]\n\n- a\n";
    expect(() => findSection(text, "1.0.0")).toThrow(code("EMPTY_SECTION"));
  });

  it("rejects a bad version", () => {
    expect(() => findSection(SKELETON, "v0.2.0")).toThrow(code("BAD_VERSION"));
  });

  it("reads CRLF like LF", () => {
    expect(findSection(crlf(SKELETON), "0.2.0").body).toBe(findSection(SKELETON, "0.2.0").body);
  });

  it("stops the last section at the footer", () => {
    expect(findSection(SKELETON, "0.1.0").body).not.toContain("[Unreleased]:");
  });

  it("keeps bullets after an inline link definition", () => {
    const text = `## [1.0.0] - 2026-01-01\n\n- a\n[x]: https://e\n- b\n\n[Unreleased]: ${REPO}\n`;
    expect(findSection(text, "1.0.0").body).toBe("- a\n[x]: https://e\n- b");
  });
});

describe("unreleasedBody", () => {
  it("is empty on the skeleton", () => {
    expect(unreleasedBody(SKELETON)).toBe("");
  });

  it("returns the entries", () => {
    expect(unreleasedBody(withEntries)).toBe("- x\n- y");
  });

  it("requires exactly one heading", () => {
    expect(() => unreleasedBody("# Changelog\n")).toThrow(code("NO_SECTION"));
    expect(() => unreleasedBody("## [Unreleased]\n\n## [Unreleased]\n")).toThrow(
      code("DUPLICATE_SECTION"),
    );
  });
});

describe("lint", () => {
  it("passes the skeleton", () => {
    expect(lint(SKELETON)).toEqual([]);
  });

  it("reports two Unreleased headings", () => {
    const problems = lint(SKELETON.replace("## [Unreleased]\n", "## [Unreleased]\n\n## [Unreleased]\n"));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("found 2");
  });

  it("reports a duplicate link definition, ignoring case", () => {
    expect(lint(`${SKELETON}[0.2.0]: ${REPO}\n`)).toEqual(['duplicate link definition "[0.2.0]"']);
    expect(lint(`${SKELETON}[unreleased]: ${REPO}\n`)).toHaveLength(1);
  });

  it("reports a duplicate section", () => {
    const text = `${SKELETON}\n## [0.2.0] - 2026-11-29\n\n- again\n`;
    expect(lint(text)).toEqual(['duplicate section "## [0.2.0]"']);
  });

  it("reports a heading without a date", () => {
    expect(lint(SKELETON.replace("## [0.1.0] - 2026-11-27", "## [0.1.0]"))).toEqual([
      'heading "## [0.1.0]" is not "## [x.y.z] - YYYY-MM-DD"',
    ]);
  });
});

describe("rollUnreleased", () => {
  const roll = (text, version = "0.3.0") => rollUnreleased(text, version, "2026-12-01", REPO);

  it("moves the entries under the new version", () => {
    const result = roll(withEntries);
    expect(result).toContain("## [Unreleased]\n\n## [0.3.0] - 2026-12-01\n\n- x\n- y\n\n## [0.2.0]");
    expect(result).toContain(
      `[Unreleased]: ${REPO}/compare/v0.3.0...HEAD\n[0.3.0]: ${REPO}/compare/v0.2.0...v0.3.0\n[0.2.0]:`,
    );
    expect(result.endsWith("/releases/tag/v0.1.0\n")).toBe(true);
    expect(lint(result)).toEqual([]);
    expect(unreleasedBody(result)).toBe("");
  });

  it("adds links when there is no previous version or footer", () => {
    expect(roll("# Changelog\n\n## [Unreleased]\n\n- first\n", "0.1.0")).toBe(
      "# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-12-01\n\n- first\n\n" +
        `[Unreleased]: ${REPO}/compare/v0.1.0...HEAD\n[0.1.0]: ${REPO}/releases/tag/v0.1.0\n`,
    );
  });

  it.each([
    ["empty Unreleased", SKELETON],
    ["existing version", `${withEntries}\n## [0.3.0] - 2026-11-30\n\n- z\n`],
    ["two Unreleased", `${withEntries}\n## [Unreleased]\n\n- z\n`],
    ["duplicate link definition", `${withEntries}[0.2.0]: ${REPO}\n`],
    ["link already defined for the new version", `${withEntries}[0.3.0]: ${REPO}\n`],
  ])("refuses: %s", (_name, text) => {
    expect(() => roll(text)).toThrow(code("ROLL_PRECONDITION"));
  });

  it("refuses a bad date", () => {
    expect(() => rollUnreleased(withEntries, "0.3.0", "1 Dec", REPO)).toThrow(
      code("ROLL_PRECONDITION"),
    );
  });

  it("preserves CRLF", () => {
    const result = roll(crlf(withEntries));
    expect(result).toBe(crlf(roll(withEntries)));
    expect(result.replace(/\r\n/g, "")).not.toContain("\n");
  });
});

describe("nextVersion", () => {
  it.each([
    ["0.2.0", "patch", "0.2.1"],
    ["0.2.3", "minor", "0.3.0"],
    ["0.2.3", "major", "1.0.0"],
    ["0.2.0", "0.2.1", "0.2.1"],
    ["0.9.0", "0.10.0", "0.10.0"],
  ])("%s + %s = %s", (current, arg, expected) => {
    expect(nextVersion(current, arg)).toBe(expected);
  });

  it.each([
    ["0.2.0", "0.2.0", "NOT_GREATER"],
    ["0.2.0", "0.1.9", "NOT_GREATER"],
    ["0.2.0", "v0.3.0", "BAD_BUMP"],
    ["0.2.0", "0.3.0-rc.1", "BAD_BUMP"],
    ["0.2.0", "prepatch", "BAD_BUMP"],
    ["0.2.0", undefined, "BAD_BUMP"],
    ["0.2", "patch", "BAD_VERSION"],
  ])("rejects %s + %s", (current, arg, expected) => {
    expect(() => nextVersion(current, arg)).toThrow(code(expected));
  });

  it("rejects leading zeros", () => {
    expect(isVersion("01.2.3")).toBe(false);
  });
});

describe("code fences", () => {
  const FENCED = [
    "## [Unreleased]",
    "",
    "## [1.0.0] - 2026-01-01",
    "",
    "- Example",
    "```md",
    "## Details",
    "## [9.9.9] - 2026-02-02",
    "[x]: https://example.test",
    "```",
    "- Important fix",
    "",
    `[Unreleased]: ${REPO}/compare/v1.0.0...HEAD`,
    "",
  ].join("\n");

  it("keeps the whole section when an example inside a fence has a heading", () => {
    const { body } = findSection(FENCED, "1.0.0");
    expect(body).toContain("## Details");
    expect(body.endsWith("- Important fix")).toBe(true);
  });

  it("does not see versions or link definitions inside a fence", () => {
    expect(() => findSection(FENCED, "9.9.9")).toThrow(code("NO_SECTION"));
    expect(lint(FENCED)).toEqual([]);
  });

  it("handles longer fences and tildes", () => {
    const text = FENCED.replace("```md", "````md").replace("```\n- Important", "````\n- Important");
    expect(findSection(text, "1.0.0").body).toContain("- Important fix");
    const tilde = FENCED.replace("```md", "~~~md").replace("```\n- Important", "~~~\n- Important");
    expect(findSection(tilde, "1.0.0").body).toContain("- Important fix");
  });

  it("reports a fence that is never closed", () => {
    expect(lint(`${SKELETON}\n\`\`\`\n`)).toContain("unclosed code fence");
  });

  it("rolls a section that contains a fenced heading", () => {
    const text = FENCED.replace("## [Unreleased]\n", "## [Unreleased]\n\n- fresh\n");
    const rolled = rollUnreleased(text, "1.1.0", "2026-03-03", REPO);
    expect(lint(rolled)).toEqual([]);
    expect(findSection(rolled, "1.0.0").body).toContain("- Important fix");
  });
});

describe("version limits", () => {
  it.each(["9007199254740991.0.0", "0.0.9007199254740992", "1.9007199254740993.0"])(
    "rejects %s when a component is too large to count exactly",
    (v) => {
      expect(isVersion(v)).toBe(v.includes("9007199254740991.0.0"));
    },
  );

  it("refuses to bump a version it cannot increment", () => {
    expect(() => nextVersion("0.0.9007199254740992", "patch")).toThrow(code("BAD_VERSION"));
  });
});

describe("second review fixes: fences and versions", () => {
  const REAL = [
    "## [Unreleased]",
    "",
    "- fresh",
    "",
    "## [1.0.0] - 2026-01-01",
    "",
    "- shipped",
    "",
    "```md",
    "## [1.0.9] - 2026-01-02",
    "[Unreleased]: https://example.test/compare/v1.0.9...HEAD",
    "```",
    "",
    "[Unreleased]: https://github.com/o/r/compare/v1.0.0...HEAD",
    "[1.0.0]: https://github.com/o/r/releases/tag/v1.0.0",
    "",
  ].join("\n");

  it("rewrites the real footer, not an example inside a fence", () => {
    const rolled = rollUnreleased(REAL, "1.1.0", "2026-03-03", "https://github.com/o/r");
    expect(rolled).toContain("```md\n## [1.0.9] - 2026-01-02\n[Unreleased]: https://example.test/compare/v1.0.9...HEAD\n```");
    expect(rolled).toContain("[Unreleased]: https://github.com/o/r/compare/v1.1.0...HEAD");
    expect(rolled).toContain("[1.1.0]: https://github.com/o/r/compare/v1.0.0...v1.1.0");
    expect(rolled).not.toContain("v1.0.9...v1.1.0");
    expect(lint(rolled)).toEqual([]);
  });

  it("does not let a non-breaking space close a fence", () => {
    const text = REAL.replace("```md", "```md").replace("\n```\n\n[Unreleased]: https://github.com", "\n```\u00a0\n## [2.0.0] - 2026-04-04\n```\n\n[Unreleased]: https://github.com");
    expect(findSection(text, "1.0.0").body).toContain("## [2.0.0]");
    expect(() => findSection(text, "2.0.0")).toThrow(code("NO_SECTION"));
  });

  it("does not take a line of inline code for a fence", () => {
    const text = `${SKELETON}\n\`\`\`code\`\`\`\n`;
    expect(lint(text)).toEqual([]);
    expect(findSection(`${text}\n## [3.0.0] - 2026-05-05\n\n- real\n`, "3.0.0").body).toBe("- real");
  });

  it.each(["patch", "minor", "major"])("refuses a %s bump whose result cannot be counted exactly", (bump) => {
    const edge = { patch: "0.0.9007199254740991", minor: "0.9007199254740991.0", major: "9007199254740991.0.0" }[bump];
    expect(() => nextVersion(edge, bump)).toThrow(code("BAD_VERSION"));
  });

  it("still bumps right up to the limit", () => {
    expect(nextVersion("0.0.9007199254740990", "patch")).toBe("0.0.9007199254740991");
  });
});

describe("third review fixes: changelog", () => {
  it("rolls a footer whose label is written in lower case", () => {
    const text = SKELETON.replace("[Unreleased]:", "[unreleased]:").replace("## [Unreleased]\n", "## [Unreleased]\n\n- fresh\n");
    const rolled = rollUnreleased(text, "0.3.0", "2026-12-01", REPO);
    expect(lint(rolled)).toEqual([]);
    expect(rolled).toContain(`[Unreleased]: ${REPO}/compare/v0.3.0...HEAD`);
    expect(rolled.match(/\[unreleased\]:/gi)).toHaveLength(1);
  });

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])("reports %s as a bad bump", (arg) => {
    expect(() => nextVersion("0.0.9007199254740991", arg)).toThrow(code("BAD_BUMP"));
    expect(() => nextVersion("1.2.3", arg)).toThrow(code("BAD_BUMP"));
  });
});
