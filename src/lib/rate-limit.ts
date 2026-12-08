/**
 * In-memory fixed-window rate limiting. VencIA runs as one Node process (one container), so a
 * per-process map is enough; it resets on restart, which is acceptable for abuse control.
 *
 * Client IP: behind Traefik, X-Forwarded-For is rewritten by the proxy (untrusted incoming values
 * are not kept by default), so the rightmost entry is the address Traefik saw.
 */

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  /** Seconds until the window resets (≥ 1). */
  retryAfterS: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const MAX_KEYS = 10_000;

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    readonly limit: number,
    readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts one hit for `key`. */
  hit(key: string): RateLimitResult {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b || b.resetAt <= t) {
      if (!b && this.buckets.size >= MAX_KEYS) this.sweep(t);
      b = { count: 0, resetAt: t + this.windowMs };
      this.buckets.set(key, b);
    }
    b.count += 1;
    return this.result(b, t);
  }

  /** State for `key` without counting a hit. */
  peek(key: string): RateLimitResult {
    const t = this.now();
    const b = this.buckets.get(key);
    if (!b || b.resetAt <= t) return { ok: true, remaining: this.limit, retryAfterS: 1 };
    return this.result(b, t);
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  private result(b: Bucket, t: number): RateLimitResult {
    return {
      ok: b.count <= this.limit,
      remaining: Math.max(0, this.limit - b.count),
      retryAfterS: Math.max(1, Math.ceil((b.resetAt - t) / 1000)),
    };
  }

  private sweep(t: number) {
    for (const [k, b] of this.buckets) if (b.resetAt <= t) this.buckets.delete(k);
    // Still full of live keys: drop the oldest insertions rather than grow without bound.
    for (const k of this.buckets.keys()) {
      if (this.buckets.size < MAX_KEYS) break;
      this.buckets.delete(k);
    }
  }
}

export function clientIp(headers: Headers): string {
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return headers.get("x-real-ip")?.trim() || "unknown";
}

export function tooManyRequests(retryAfterS: number, extraHeaders: Record<string, string> = {}): Response {
  return Response.json(
    { error: "Demasiadas solicitudes. Espera un momento e intenta de nuevo." },
    { status: 429, headers: { "Retry-After": String(retryAfterS), "Cache-Control": "no-store", ...extraHeaders } },
  );
}

/** Wraps a route handler: one hit per request, keyed by client IP; 429 once over the limit. */
export function withRateLimit<A extends unknown[]>(
  limiter: RateLimiter,
  handler: (req: Request, ...rest: A) => Promise<Response> | Response,
  name: string,
): (req: Request, ...rest: A) => Promise<Response> {
  return async (req, ...rest) => {
    const r = limiter.hit(clientIp(req.headers));
    if (!r.ok) {
      console.warn(`rate limit: ${name} over ${limiter.limit}/${limiter.windowMs / 1000}s`);
      return tooManyRequests(r.retryAfterS);
    }
    return handler(req, ...rest);
  };
}

// ---------- the app's limits ----------

const MINUTE = 60_000;

/** Per IP. Shared by every OAuth endpoint (register, token, revoke). */
export const oauthLimiter = new RateLimiter(120, MINUTE);
/** Assistants call from their providers' servers: many people can share one IP. */
export const mcpLimiter = new RateLimiter(600, MINUTE);
/** Webhooks: only requests with a bad signature count (see the webhook route). */
export const webhookBadSignatures = new RateLimiter(30, MINUTE);
/** Public job polling: one tab polls 20 times a minute; leave room for many phones behind one NAT. */
export const publicJobLimiter = new RateLimiter(600, MINUTE);
/**
 * Failed logins per IP, and per account (owner / judge / unknown) across all IPs: a backstop
 * against distributed guessing that can also lock the account out for 15 minutes.
 * A successful login never resets them: the judge password is public, so a reset would let
 * anyone keep guessing the owner's.
 */
export const loginFailuresByIp = new RateLimiter(10, 15 * MINUTE);
export const loginFailuresByAccount = new RateLimiter(50, 15 * MINUTE);

export function createLoginGuard(byIp: RateLimiter, byAccount: RateLimiter) {
  return {
    /** true while either the IP or the account is over its failure limit. */
    locked: (ip: string, account: string) => byIp.peek(ip).remaining === 0 || byAccount.peek(`account:${account}`).remaining === 0,
    fail: (ip: string, account: string) => {
      byIp.hit(ip);
      byAccount.hit(`account:${account}`);
    },
  };
}

export const loginGuard = createLoginGuard(loginFailuresByIp, loginFailuresByAccount);
