// The environment the playbook script harness runs in, built from an ALLOWLIST: a variable the
// caller happens to have set (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE from a hook or wrapper,
// PLAYBOOK_*, GH_*, GITHUB_*, tokens ...) must never reach scripts that run git reset --hard,
// branch deletes and git clean.
const allowedNames = new Set([
  "PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LANGUAGE", "TERM", "TZ", "USER", "LOGNAME", "SHELL",
  // What node needs to start from a version manager or a proxy-less shell.
  "NODE_PATH", "NODE_OPTIONS", "NVM_BIN", "NVM_DIR", "VOLTA_HOME", "FNM_DIR",
  // A tool in a non-standard library directory (a jq or git from a prefix) passes the probe and must run inside too.
  "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH",
]);
const allowed = (name) => allowedNames.has(name) || name.startsWith("LC_");

export const cleanEnv = (base, extra = {}) => ({
  ...Object.fromEntries(Object.entries(base).filter(([name]) => allowed(name))),
  ...extra,
});
