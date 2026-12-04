import "server-only";

/**
 * Best-effort, in-memory rate limiting and concurrency caps.
 *
 * This is a per-instance control only: serverless deployments scale horizontally,
 * so a determined client can spread requests across instances. It still stops
 * naive bursts and runaway retry loops within one warm instance. A durable
 * limiter (edge/KV/Upstash) is a documented follow-up, not implemented here.
 */

export type RateLimitConfig = {
  limit: number;
  windowMs: number;
};

export type RateLimitDecision =
  | { ok: true }
  | { ok: false; retryAfterSeconds: number };

export type RateLimitedRoute =
  | "upload"
  | "analyze"
  | "apply"
  | "download"
  | "cleanup";

export function createRateLimiter(options: {
  limit: number;
  windowMs: number;
  now?: () => number;
}) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  const now = options.now ?? (() => Date.now());

  return {
    check(key: string): RateLimitDecision {
      const currentTime = now();
      let bucket = buckets.get(key);
      if (!bucket || currentTime >= bucket.resetAt) {
        bucket = { count: 0, resetAt: currentTime + options.windowMs };
        buckets.set(key, bucket);
      }
      if (bucket.count + 1 > options.limit) {
        return {
          ok: false,
          retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - currentTime) / 1000)),
        };
      }
      bucket.count += 1;
      return { ok: true };
    },
    reset(): void {
      buckets.clear();
    },
  };
}

export function createConcurrencyLimiter(limit: number) {
  let active = 0;
  return {
    acquire():
      | { ok: true; release: () => void }
      | { ok: false } {
      if (active >= limit) {
        return { ok: false };
      }
      active += 1;
      let released = false;
      return {
        ok: true,
        release: () => {
          if (released) {
            return;
          }
          released = true;
          active = Math.max(0, active - 1);
        },
      };
    },
    get active(): number {
      return active;
    },
    reset(): void {
      active = 0;
    },
  };
}

const DEFAULT_CONFIGS: Record<RateLimitedRoute, RateLimitConfig> = {
  upload: { limit: 20, windowMs: 60_000 },
  analyze: { limit: 40, windowMs: 60_000 },
  apply: { limit: 40, windowMs: 60_000 },
  download: { limit: 120, windowMs: 60_000 },
  cleanup: { limit: 20, windowMs: 60_000 },
};

const DEFAULT_CONCURRENCY: Record<RateLimitedRoute, number> = {
  upload: 2,
  analyze: 2,
  apply: 2,
  download: 6,
  cleanup: 2,
};

let configs: Record<RateLimitedRoute, RateLimitConfig> = { ...DEFAULT_CONFIGS };
const rateLimiters = new Map<RateLimitedRoute, ReturnType<typeof createRateLimiter>>();
const concurrencyLimiters = new Map<
  RateLimitedRoute,
  ReturnType<typeof createConcurrencyLimiter>
>();

function getRateLimiter(route: RateLimitedRoute) {
  let limiter = rateLimiters.get(route);
  if (!limiter) {
    limiter = createRateLimiter(configs[route]);
    rateLimiters.set(route, limiter);
  }
  return limiter;
}

function getConcurrencyLimiter(route: RateLimitedRoute) {
  let limiter = concurrencyLimiters.get(route);
  if (!limiter) {
    limiter = createConcurrencyLimiter(DEFAULT_CONCURRENCY[route]);
    concurrencyLimiters.set(route, limiter);
  }
  return limiter;
}

export function getClientKey(request: Request, route: RateLimitedRoute): string {
  const forwarded = request.headers.get("x-forwarded-for");
  const realIp = request.headers.get("x-real-ip");
  const ip = (forwarded?.split(",")[0] ?? realIp ?? "unknown").trim() || "unknown";
  return `${route}:${ip}`;
}

export function enforceRateLimit(
  request: Request,
  route: RateLimitedRoute,
): RateLimitDecision {
  return getRateLimiter(route).check(getClientKey(request, route));
}

export function acquireConcurrency(
  route: RateLimitedRoute,
):
  | { ok: true; release: () => void }
  | { ok: false } {
  return getConcurrencyLimiter(route).acquire();
}

/** Test-only helpers. Safe to call from unit tests; unused in production. */
export function __setRateLimitConfigForTests(
  route: RateLimitedRoute,
  config: RateLimitConfig,
): void {
  configs = { ...configs, [route]: config };
  rateLimiters.delete(route);
}

export function __resetRateLimitStateForTests(): void {
  configs = { ...DEFAULT_CONFIGS };
  rateLimiters.clear();
  concurrencyLimiters.clear();
}
