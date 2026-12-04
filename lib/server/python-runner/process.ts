import "server-only";

import { spawn } from "node:child_process";

import type {
  PythonCommandName,
  PythonRunnerOptions,
  PythonRunnerResult,
} from "@/lib/server/python-runner/types";

const DEFAULT_TIMEOUT_MS = 60_000;
const FORCE_KILL_GRACE_MS = 1_000;
const MAX_CAPTURED_OUTPUT_BYTES = 1024 * 1024;

/**
 * Environment variables that are safe to forward to the PDF parser. Everything
 * else (cloud credentials, tokens, database URLs, NODE_OPTIONS, ...) is dropped
 * so a malicious PDF cannot read ambient secrets from the process environment.
 */
const ENV_ALLOWLIST = ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TMPDIR"] as const;

export function buildSandboxedEnv(homeDir: string): NodeJS.ProcessEnv {
  const env = {} as NodeJS.ProcessEnv;
  for (const key of ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value) {
      env[key] = value;
    }
  }
  env.PATH = env.PATH ?? "/usr/local/bin:/usr/bin:/bin";
  env.HOME = homeDir;
  env.TMPDIR = homeDir;
  env.PYTHONUNBUFFERED = "1";
  env.PYTHONDONTWRITEBYTECODE = "1";
  env.PYTHONNOUSERSITE = "1";
  return env;
}

type CappedAppend = { value: string; truncated: boolean };

function appendCapped(current: string, chunk: Buffer): CappedAppend {
  if (current.length >= MAX_CAPTURED_OUTPUT_BYTES) {
    return { value: current, truncated: true };
  }
  const remaining = MAX_CAPTURED_OUTPUT_BYTES - current.length;
  const next = chunk.toString("utf-8");
  if (next.length <= remaining) {
    return { value: current + next, truncated: false };
  }
  return { value: current + next.slice(0, remaining), truncated: true };
}

export async function runPythonCommand(params: {
  commandName: PythonCommandName;
  args: string[];
  options?: PythonRunnerOptions;
}): Promise<PythonRunnerResult> {
  const startedAt = Date.now();
  const timeoutMs = params.options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cwd = params.options?.cwd ?? process.cwd();
  const env =
    params.options?.env ??
    buildSandboxedEnv(params.options?.homeDir ?? cwd);

  return new Promise<PythonRunnerResult>((resolve) => {
    const child = spawn("python3", params.args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      killSignal: "SIGTERM",
      windowsHide: true,
      detached: false,
    });

    let stdout = "";
    let stderr = "";
    let outputTruncated = false;
    let timedOut = false;
    let settled = false;
    let forcedKillTimer: ReturnType<typeof setTimeout> | null = null;

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      forcedKillTimer = setTimeout(() => {
        child.kill("SIGKILL");
      }, FORCE_KILL_GRACE_MS);
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      const next = appendCapped(stdout, chunk);
      stdout = next.value;
      outputTruncated = outputTruncated || next.truncated;
    });

    child.stderr.on("data", (chunk: Buffer) => {
      const next = appendCapped(stderr, chunk);
      stderr = next.value;
      outputTruncated = outputTruncated || next.truncated;
    });

    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      if (forcedKillTimer) {
        clearTimeout(forcedKillTimer);
      }
      resolve({
        ok: false,
        command: params.commandName,
        args: params.args,
        exitCode: null,
        stdout,
        stderr: `${stderr}\n${error.message}`.trim(),
        durationMs: Date.now() - startedAt,
        timedOut,
        outputTruncated,
      });
    });

    child.on("close", (exitCode) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      if (forcedKillTimer) {
        clearTimeout(forcedKillTimer);
      }
      resolve({
        ok: exitCode === 0 && !timedOut,
        command: params.commandName,
        args: params.args,
        exitCode,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
        timedOut,
        outputTruncated,
      });
    });
  });
}
