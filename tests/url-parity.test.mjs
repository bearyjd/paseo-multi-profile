import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseRepo } from "../scripts/lib/release-core.mjs";

const lib = fileURLToPath(new URL("../playbooks/scripts/lib.sh", import.meta.url));

function shellParse(url) {
  const result = spawnSync("bash", ["-c", '. "$1"; _url_repo "$2"', "_", lib, url], { encoding: "utf8" });
  return result.status === 0 ? result.stdout : null;
}

// The shell parser of the playbooks and the JavaScript one of the release tool must accept the same URLs.
const URLS = [
  "https://github.com/o/r",
  "https://github.com/o/r.git",
  "https://github.com/o/r/",
  "https://github.com/o/r.git/",
  "https://github.com:443/o/r",
  "https://GitHub.com/O/R",
  "https://user:token@github.com/o/r.git",
  "ssh://git@github.com/o/r",
  "ssh://git@GitHub.com/O/R.git",
  "ssh://git@github.com:22/o/r",
  "ssh://github.com/o/r",
  "git@github.com:o/r.git",
  "  https://github.com/o/r  ",
  "https://github.com/o",
  "https://github.com/o/r/extra",
  "https://github.com.evil.example/o/r",
  "https://github.com?x@github.com/o/r",
  "https://example.com/o/r",
  "http://github.com/o/r",
  "git@gitlab.com:o/r",
  "https://github.com/o/r.git.git",
  "https://GitHub.com/O/R.GIT",
  "https://github.com/o/R.Git",
  "https://github.com/o/r.git/",
  "https://github.com/o/R.GIT/",
  "https://github.com/o/.GIT",
  "https://github.com/o/.git",
  "https://github.com/o/x.GIT.git",
  "ssh://git@github.com/o/r.Git",
  "git@github.com:o/r.GIT",
];

describe("repository URL parsers", () => {
  it.each(URLS)("agree on %s", (url) => {
    const js = parseRepo(url);
    expect(shellParse(url)).toBe(js ? `${js.owner}/${js.repo}` : null);
  });
});
