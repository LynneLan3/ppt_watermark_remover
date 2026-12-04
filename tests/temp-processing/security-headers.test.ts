import { describe, expect, it } from "vitest";

import nextConfig, { securityHeaders } from "../../next.config";

describe("security response headers", () => {
  it("applies hardened headers to every path", async () => {
    const rules = await nextConfig.headers?.();
    expect(rules).toBeTruthy();
    expect(rules).toHaveLength(1);
    expect(rules?.[0].source).toBe("/:path*");

    const headers = Object.fromEntries(
      (rules?.[0].headers ?? []).map((header) => [header.key, header.value]),
    );
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["Permissions-Policy"]).toContain("camera=()");
    expect(headers["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(securityHeaders.length).toBeGreaterThanOrEqual(5);
  });
});
