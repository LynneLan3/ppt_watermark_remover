import { afterEach, describe, expect, it } from "vitest";

import {
  __resetRateLimitStateForTests,
  __setRateLimitConfigForTests,
  acquireConcurrency,
  createConcurrencyLimiter,
  createRateLimiter,
  enforceRateLimit,
} from "@/lib/server/api/rate-limit";
import { POST as uploadPost } from "@/app/api/temp-jobs/upload/route";

function uploadRequest(ip: string): Request {
  const form = new FormData();
  form.append(
    "file",
    new File([Buffer.from("nope")], "note.txt", { type: "text/plain" }),
  );
  return new Request("http://localhost/api/temp-jobs/upload", {
    method: "POST",
    body: form,
    headers: { "x-forwarded-for": ip },
  });
}

describe("rate limiting and concurrency caps", () => {
  afterEach(() => {
    __resetRateLimitStateForTests();
  });

  it("counts per key within a window and resets afterwards", () => {
    let now = 1_000;
    const limiter = createRateLimiter({
      limit: 2,
      windowMs: 1_000,
      now: () => now,
    });

    expect(limiter.check("a")).toEqual({ ok: true });
    expect(limiter.check("a")).toEqual({ ok: true });
    const blocked = limiter.check("a");
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    }
    expect(limiter.check("b")).toEqual({ ok: true });

    now += 1_001;
    expect(limiter.check("a")).toEqual({ ok: true });
  });

  it("caps concurrent work and releases slots", () => {
    const limiter = createConcurrencyLimiter(1);
    const first = limiter.acquire();
    expect(first.ok).toBe(true);
    expect(limiter.acquire().ok).toBe(false);
    if (first.ok) {
      first.release();
      first.release();
    }
    expect(limiter.acquire().ok).toBe(true);
    expect(limiter.active).toBe(1);
  });

  it("enforces a per-IP route bucket", () => {
    const request = new Request("http://localhost/x", {
      headers: { "x-forwarded-for": "203.0.113.9" },
    });
    __setRateLimitConfigForTests("upload", { limit: 1, windowMs: 60_000 });
    expect(enforceRateLimit(request, "upload")).toEqual({ ok: true });
    expect(enforceRateLimit(request, "upload").ok).toBe(false);
  });

  it("returns 429 after a burst on the upload route", async () => {
    __setRateLimitConfigForTests("upload", { limit: 2, windowMs: 60_000 });

    const first = await uploadPost(uploadRequest("203.0.113.10"));
    const second = await uploadPost(uploadRequest("203.0.113.10"));
    const third = await uploadPost(uploadRequest("203.0.113.10"));

    expect(first.status).toBe(400);
    expect(second.status).toBe(400);
    expect(third.status).toBe(429);
    const body = (await third.json()) as { errorCode?: string };
    expect(body.errorCode).toBe("rate_limited");
    expect(third.headers.get("retry-after")).toBeTruthy();
  });

  it("does not throw when the concurrency limiter is available", () => {
    __resetRateLimitStateForTests();
    const slot = acquireConcurrency("analyze");
    expect(slot.ok).toBe(true);
    if (slot.ok) {
      slot.release();
    }
  });
});
