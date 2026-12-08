import { describe, expect, it } from "vitest";
import { clientIp, createLoginGuard, RateLimiter, withRateLimit } from "@/lib/rate-limit";

function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("RateLimiter", () => {
  it("allows up to the limit per window, then reports when to retry", () => {
    const c = clock();
    const rl = new RateLimiter(3, 60_000, c.now);
    expect([1, 2, 3].map(() => rl.hit("a").ok)).toEqual([true, true, true]);
    const over = rl.hit("a");
    expect(over).toEqual({ ok: false, remaining: 0, retryAfterS: 60 });
    expect(rl.hit("b").ok).toBe(true); // keys are independent
    c.advance(30_000);
    expect(rl.peek("a").retryAfterS).toBe(30);
    c.advance(30_000);
    expect(rl.hit("a").ok).toBe(true); // new window
  });

  it("peek never counts and reset clears a key", () => {
    const rl = new RateLimiter(1, 1000, clock().now);
    expect(rl.peek("a").ok).toBe(true);
    expect(rl.peek("a").ok).toBe(true);
    rl.hit("a");
    rl.hit("a");
    expect(rl.peek("a").ok).toBe(false);
    rl.reset("a");
    expect(rl.peek("a").ok).toBe(true);
  });

  it("stays bounded with many keys", () => {
    const rl = new RateLimiter(1, 60_000, clock().now);
    for (let i = 0; i < 12_000; i++) rl.hit(`k${i}`);
    expect((rl as unknown as { buckets: Map<string, unknown> }).buckets.size).toBeLessThanOrEqual(10_000);
  });
});

describe("clientIp", () => {
  it("takes the rightmost X-Forwarded-For entry (the one Traefik appended)", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "1.1.1.1, 203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientIp(new Headers({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientIp(new Headers())).toBe("unknown");
  });
});

describe("withRateLimit", () => {
  it("answers 429 in Spanish with Retry-After once over the limit", async () => {
    const rl = new RateLimiter(1, 60_000, clock().now);
    const handler = withRateLimit(rl, async () => new Response("ok"), "test");
    const req = () => new Request("https://vencia.test/x", { headers: { "x-forwarded-for": "203.0.113.9" } });
    expect((await handler(req())).status).toBe(200);
    const res = await handler(req());
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect((await res.json()).error).toMatch(/^Demasiadas solicitudes/);
  });
});

describe("login guard", () => {
  it("locks an IP after 10 failures for 15 minutes, whatever account it tries", () => {
    const c = clock();
    const guard = createLoginGuard(new RateLimiter(10, 15 * 60_000, c.now), new RateLimiter(50, 15 * 60_000, c.now));
    for (let i = 0; i < 10; i++) {
      expect(guard.locked("203.0.113.9", "owner")).toBe(false);
      guard.fail("203.0.113.9", "owner");
    }
    expect(guard.locked("203.0.113.9", "owner")).toBe(true);
    expect(guard.locked("203.0.113.9", "judge")).toBe(true);
    expect(guard.locked("198.51.100.2", "judge")).toBe(false);
    c.advance(15 * 60_000);
    expect(guard.locked("203.0.113.9", "owner")).toBe(false);
  });

  it("locks an account after 50 failures spread over many IPs", () => {
    const guard = createLoginGuard(new RateLimiter(10, 60_000, clock().now), new RateLimiter(50, 60_000, clock().now));
    for (let i = 0; i < 50; i++) guard.fail(`10.0.0.${i}`, "owner");
    expect(guard.locked("10.0.1.1", "owner")).toBe(true);
    expect(guard.locked("10.0.1.1", "judge")).toBe(false);
  });
});
