// The real `io` for release-commands.mjs: child processes, files and the lock.
import { execFileSync } from "node:child_process";
import { closeSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Failure } from "./failure.mjs";

export function createRunner(cwd) {
  return (cmd, args, { timeoutMs } = {}) => {
    try {
      const stdout = execFileSync(cmd, args, {
        cwd,
        encoding: "utf8",
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" },
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: timeoutMs,
      });
      return { code: 0, stdout, stderr: "", timedOut: false, enoent: false };
    } catch (error) {
      return {
        code: error.status ?? 1,
        stdout: error.stdout ?? "",
        stderr: error.stderr ?? "",
        timedOut: error.code === "ETIMEDOUT" || error.signal === "SIGTERM",
        enoent: error.code === "ENOENT",
      };
    }
  };
}

function lockOwner(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8")) ?? {};
  } catch {
    return {};
  }
}

/** Creates the lock file exclusively and returns the function that removes it. */
export function acquireLock(path) {
  let file;
  try {
    file = openSync(path, "wx");
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const { pid = "unknown", started = "unknown" } = lockOwner(path);
    throw new Failure(
      `another release run holds ${path} (pid ${pid}, started ${started}). If no run is active, delete that file and retry.`,
      5,
    );
  }
  try {
    writeFileSync(file, JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
  } finally {
    closeSync(file);
  }
  return () => rmSync(path, { force: true });
}

export function createIo(root) {
  const run = createRunner(root);

  // A signal only sets a flag. The command stops at its next checkpoint, so it can report what it
  // already did, and its `finally` removes the lock.
  let interrupted = null;
  const watchSignals = () => {
    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.on(signal, () => {
        interrupted = signal;
      });
    }
  };

  return {
    run,
    readFile: (name) => readFileSync(resolve(root, name), "utf8"),
    writeFile: (name, text) => writeFileSync(resolve(root, name), text),
    lock() {
      const result = run("git", ["rev-parse", "--git-common-dir"], { timeoutMs: 15_000 });
      if (result.code !== 0) throw new Failure(`not a git repository: ${root}`);
      watchSignals();
      // Shared by every worktree of this clone.
      return acquireLock(resolve(root, result.stdout.trim(), "paseo-release.lock"));
    },
    async checkpoint() {
      // Yield long enough for a pending signal to reach its handler.
      await new Promise((done) => setTimeout(done, 20));
      if (interrupted) throw new Failure(`interrupted by ${interrupted}`);
    },
    today: () => new Date().toISOString().slice(0, 10),
    async http(url) {
      try {
        const response = await fetch(url, {
          method: "HEAD",
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        });
        return { status: response.status, contentType: response.headers.get("content-type") ?? "" };
      } catch (error) {
        return { error: error.name === "TimeoutError" ? "timeout" : error.message };
      }
    },
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  };
}
