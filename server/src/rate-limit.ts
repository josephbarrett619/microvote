import type { NextFunction, Request, Response } from "express";

export interface RateLimitRule {
  /** Requests allowed per window, per key. */
  limit: number;
  windowMs: number;
}

/**
 * Fixed-window, in-memory rate limiter. Good enough for one server process; with several
 * replicas, move the counters to Redis or the load balancer (see README, Phase 1).
 */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private lastSweep = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** True if this hit is allowed. */
  take(bucket: string, key: string, rule: RateLimitRule): boolean {
    const now = this.now();
    this.sweep(now);
    const id = `${bucket}:${key}`;
    const entry = this.hits.get(id);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(id, { count: 1, resetAt: now + rule.windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= rule.limit;
  }

  middleware(bucket: string, rule: RateLimitRule, keyOf: (req: Request, res: Response) => string = (req) => req.ip ?? "unknown") {
    return (req: Request, res: Response, next: NextFunction) => {
      if (this.take(bucket, keyOf(req, res), rule)) {
        next();
        return;
      }
      res.setHeader("Retry-After", String(Math.ceil(rule.windowMs / 1000)));
      res.status(429).json({ error: "rate_limited", message: "too many requests; try again later" });
    };
  }

  private sweep(now: number) {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [id, entry] of this.hits) if (entry.resetAt <= now) this.hits.delete(id);
  }
}

export interface RateLimits {
  auth: RateLimitRule;
  identityStart: RateLimitRule;
  wallet: RateLimitRule;
  relay: RateLimitRule;
  relayPerVoter: RateLimitRule;
}

export const DEFAULT_RATE_LIMITS: RateLimits = {
  auth: { limit: 20, windowMs: 60_000 }, // per IP
  identityStart: { limit: 3, windowMs: 60 * 60_000 }, // per account: each one can cost money at the vendor
  wallet: { limit: 10, windowMs: 60_000 }, // per account
  relay: { limit: 30, windowMs: 60_000 }, // per IP
  relayPerVoter: { limit: 5, windowMs: 60_000 }, // per voter address
};
