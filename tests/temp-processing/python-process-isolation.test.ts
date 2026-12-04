import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}));

import { runPythonCommand } from "@/lib/server/python-runner/process";

type FakeChild = {
  stdout: { on: (event: string, cb: (chunk: Buffer) => void) => void };
  stderr: { on: (event: string, cb: (chunk: Buffer) => void) => void };
  on: (event: string, cb: (arg?: unknown) => void) => void;
  kill: ReturnType<typeof vi.fn>;
  pid: number;
};

function installFakeChild(): {
  handlers: Record<string, (arg?: unknown) => void>;
} {
  const handlers: Record<string, (arg?: unknown) => void> = {};
  const child: FakeChild = {
    stdout: { on: (_event, cb) => void cb(Buffer.from("")) },
    stderr: { on: () => {} },
    on: (event, cb) => {
      handlers[event] = cb;
    },
    kill: vi.fn(),
    pid: 4242,
  };
  spawnMock.mockReturnValueOnce(child);
  return { handlers };
}

describe("python subprocess isolation", () => {
  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    delete process.env.PDF_SECRET_TOKEN;
    vi.useRealTimers();
  });

  it("spawns python with a minimal env, pinned cwd and killSignal", async () => {
    process.env.PDF_SECRET_TOKEN = "super-secret";
    const { handlers } = installFakeChild();

    const promise = runPythonCommand({
      commandName: "analyze",
      args: ["--input", "source.pdf"],
      options: { cwd: "/tmp/job-uuid", timeoutMs: 5_000 },
    });
    handlers.close(0);
    const result = await promise;

    expect(result.ok).toBe(true);
    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawnMock.mock.calls[0] as [
      string,
      string[],
      {
        cwd: string;
        env: NodeJS.ProcessEnv;
        killSignal: string;
        stdio: string[];
      },
    ];
    expect(command).toBe("python3");
    expect(args).toEqual(["--input", "source.pdf"]);
    expect(options.cwd).toBe("/tmp/job-uuid");
    expect(options.killSignal).toBe("SIGTERM");
    expect(options.stdio).toEqual(["ignore", "pipe", "pipe"]);
    expect(options.env.HOME).toBe("/tmp/job-uuid");
    expect(options.env.PATH).toBeTruthy();
    expect(options.env.PYTHONUNBUFFERED).toBe("1");
    expect(options.env.PDF_SECRET_TOKEN).toBeUndefined();
    expect(options.env.NODE_OPTIONS).toBeUndefined();
  });

  it("sends SIGTERM then SIGKILL on timeout", async () => {
    vi.useFakeTimers();
    const { handlers } = installFakeChild();

    const promise = runPythonCommand({
      commandName: "analyze",
      args: [],
      options: { cwd: "/tmp/job-uuid", timeoutMs: 1_000 },
    });

    vi.advanceTimersByTime(1_000);
    vi.advanceTimersByTime(1_000);
    handlers.close(null);
    const result = await promise;

    const child = spawnMock.mock.results[0]?.value as FakeChild;
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    expect(result.timedOut).toBe(true);
    expect(result.ok).toBe(false);
  });
});
