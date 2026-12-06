import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { RateLimiter } from "../rate-limit.js";
import { redact } from "../app.js";
import { DemoError, type DemoService } from "./service.js";

interface DemoUser {
  username: string;
  voterId?: string;
  publicKey?: string;
  jurisdictions?: string[];
  registrationTx?: string;
}

/** Mock ID check: everyone "lives" in the example district the demo polls target. */
export const DEMO_JURISDICTIONS = ["US", "US-CA", "US-CA-CD50"];

/**
 * Abuse limits for a PUBLIC demo. Every mock verification and every ballot is a real testnet
 * transaction paid by the registrar/relay accounts, so they are capped per IP and globally.
 * All in-memory, per process (one replica is plenty for a demo).
 */
export interface DemoLimits {
  /** Sign-in requests per IP per minute. */
  signinPerIpPerMin: number;
  /** New demo usernames created per IP per hour. */
  newUsersPerIpPerHour: number;
  /** Mock ID checks (= on-ledger voter registrations) per IP per hour. */
  verifyPerIpPerHour: number;
  /** New verified demo voters per hour, across everyone. */
  votersPerHour: number;
  /** Ballots relayed per IP per minute, and per hour. */
  votesPerIpPerMin: number;
  votesPerIpPerHour: number;
  /** Hard cap on stored demo usernames (keeps users.json bounded). */
  maxUsers: number;
  /** Most live session tokens kept in memory (oldest evicted first). */
  maxSessions: number;
}

export const DEFAULT_DEMO_LIMITS: DemoLimits = {
  signinPerIpPerMin: 10,
  newUsersPerIpPerHour: 5,
  verifyPerIpPerHour: 3,
  votersPerHour: 60,
  votesPerIpPerMin: 10,
  votesPerIpPerHour: 60,
  maxUsers: 5_000,
  maxSessions: 20_000,
};

/** Reads DEMO_* overrides, e.g. DEMO_VOTERS_PER_HOUR=100. Invalid values fall back to the default. */
export function demoLimitsFromEnv(env: NodeJS.ProcessEnv = process.env): DemoLimits {
  const names: Record<keyof DemoLimits, string> = {
    signinPerIpPerMin: "DEMO_SIGNIN_PER_IP_PER_MIN",
    newUsersPerIpPerHour: "DEMO_NEW_USERS_PER_IP_PER_HOUR",
    verifyPerIpPerHour: "DEMO_VERIFY_PER_IP_PER_HOUR",
    votersPerHour: "DEMO_VOTERS_PER_HOUR",
    votesPerIpPerMin: "DEMO_VOTES_PER_IP_PER_MIN",
    votesPerIpPerHour: "DEMO_VOTES_PER_IP_PER_HOUR",
    maxUsers: "DEMO_MAX_USERS",
    maxSessions: "DEMO_MAX_SESSIONS",
  };
  const out = { ...DEFAULT_DEMO_LIMITS };
  for (const [k, name] of Object.entries(names) as Array<[keyof DemoLimits, string]>) {
    const n = Number(env[name]);
    if (env[name] !== undefined && Number.isInteger(n) && n > 0) out[k] = n;
  }
  return out;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export function createDemoApp(opts: {
  service: DemoService;
  webDir?: string;
  usersFile?: string;
  log?: (e: string, f?: object) => void;
  /** false turns every limit off (tests). */
  rateLimits?: boolean;
  limits?: Partial<DemoLimits>;
  /** Express "trust proxy" hops; 1 = behind one load balancer/tunnel (Render, Fly, Cloudflare). */
  trustProxy?: number | boolean;
  now?: () => number;
}) {
  const { service } = opts;
  const log = opts.log ?? ((event: string, fields?: object) => console.log(JSON.stringify({ event, ...fields })));
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", opts.trustProxy ?? 1); // demo runs behind one proxy hop (host load balancer or tunnel)
  const L: DemoLimits = { ...DEFAULT_DEMO_LIMITS, ...opts.limits };
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "DENY");
    next();
  });
  app.use("/api", express.json({ limit: "16kb" }));

  const users = new Map<string, DemoUser>();
  const tokens = new Map<string, string>();
  if (opts.usersFile && existsSync(opts.usersFile)) {
    for (const u of JSON.parse(readFileSync(opts.usersFile, "utf8")) as DemoUser[]) users.set(u.username.toLowerCase(), u);
  }
  const saveUsers = () => {
    if (!opts.usersFile) return;
    mkdirSync(dirname(opts.usersFile), { recursive: true });
    writeFileSync(opts.usersFile, JSON.stringify([...users.values()], null, 2));
  };

  const limiter = new RateLimiter(opts.now);
  const tooMany = (res: Response, windowMs: number, message: string) => {
    res.setHeader("Retry-After", String(Math.ceil(windowMs / 1000)));
    res.status(429).json({ error: "rate_limited", message });
  };
  /** True if allowed; otherwise sends 429 and returns false. */
  const allow = (res: Response, bucket: string, key: string, n: number, windowMs: number, message?: string) => {
    if (opts.rateLimits === false || limiter.take(bucket, key, { limit: n, windowMs })) return true;
    tooMany(res, windowMs, message ?? (windowMs > MINUTE ? "too many requests; try again later" : "too many requests; try again in a minute"));
    return false;
  };
  const limit = (bucket: string, n: number, windowMs = MINUTE) => (req: Request, res: Response, next: NextFunction) => {
    if (allow(res, bucket, req.ip ?? "?", n, windowMs)) next();
  };

  const session = (req: Request, res: Response, next: NextFunction) => {
    const token = (req.get("authorization") ?? "").replace(/^Bearer /, "");
    const username = tokens.get(token);
    if (!username) return void res.status(401).json({ error: "sign_in_required" });
    res.locals.user = users.get(username)!;
    next();
  };

  const me = (u: DemoUser) => ({
    username: u.username,
    verified: Boolean(u.voterId),
    voterId: u.voterId ?? null,
    publicKey: u.publicKey ?? null,
    jurisdictions: u.jurisdictions ?? [],
    registrationTx: u.registrationTx ?? null,
    registrationUrl: u.registrationTx ? `https://testnet.xrpl.org/transactions/${u.registrationTx}` : null,
  });

  app.get("/api/health", (_req, res) => void res.json({ ok: true, mode: "demo", network: service.state.network }));

  /** DEMO sign-in: a username only. The native app's passkey path is not used in demo mode. */
  app.post("/api/demo/signin", limit("signin", L.signinPerIpPerMin), (req, res) => {
    const username = req.body?.username;
    if (typeof username !== "string" || !/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
      return void res.status(400).json({ error: "bad_request", message: "username must be 3-32 letters, digits, dots, dashes or underscores" });
    }
    const key = username.toLowerCase();
    if (!users.has(key)) {
      if (opts.rateLimits !== false && users.size >= L.maxUsers) {
        return void res.status(503).json({ error: "demo_full", message: "the demo has reached its user limit; try again later" });
      }
      if (!allow(res, "new-user", req.ip ?? "?", L.newUsersPerIpPerHour, HOUR, "too many new demo accounts from your network; try again later")) return;
      users.set(key, { username });
      saveUsers();
    }
    const token = randomBytes(32).toString("base64url");
    tokens.set(token, key);
    while (tokens.size > L.maxSessions) tokens.delete(tokens.keys().next().value!);
    res.json({ token, user: me(users.get(key)!) });
  });

  app.post("/api/auth/logout", session, (req, res) => {
    tokens.delete((req.get("authorization") ?? "").replace(/^Bearer /, ""));
    res.json({ ok: true });
  });

  app.get("/api/me", session, (_req, res) => void res.json(me(res.locals.user)));

  /** MOCK ID check + on-ledger registration of the device's public key. */
  app.post("/api/demo/verify", session, async (req, res) => {
    const user: DemoUser = res.locals.user;
    if (user.voterId) return void res.status(409).json({ error: "already_verified", message: "already verified", user: me(user) });
    const publicKey = req.body?.publicKey;
    if (typeof publicKey !== "string") return void res.status(400).json({ error: "bad_request", message: "publicKey required" });
    if (!allow(res, "verify-ip", req.ip ?? "?", L.verifyPerIpPerHour, HOUR, "too many demo ID checks from your network; try again later")) return;
    if (!allow(res, "voters-global", "*", L.votersPerHour, HOUR, "the demo has hit its limit of new voters this hour; try again later")) return;
    const reg = await service.register(publicKey.toUpperCase(), DEMO_JURISDICTIONS);
    Object.assign(user, { voterId: reg.voterId, publicKey: publicKey.toUpperCase(), jurisdictions: DEMO_JURISDICTIONS, registrationTx: reg.txHash });
    saveUsers();
    log("demo_registered", { voterId: reg.voterId, tx: reg.txHash });
    res.json(me(user));
  });

  app.get("/api/polls", async (_req, res) => void res.json(await service.listPolls()));

  app.get("/api/polls/:id", async (req, res) => {
    const view = await service.poll(String(req.params.id), req.query.fresh === "1");
    if (!view) return void res.status(404).json({ error: "unknown_poll" });
    res.json(view);
  });

  app.post("/api/votes/relay", limit("relay", L.votesPerIpPerMin), limit("relay-hour", L.votesPerIpPerHour, HOUR), async (req, res) => {
    const out = await service.relay(req.body);
    log("demo_ballot_relayed", { tx: out.txHash });
    res.json(out);
  });

  app.use("/api", (_req, res) => void res.status(404).json({ error: "not_found" }));

  if (opts.webDir && existsSync(opts.webDir)) {
    app.use(express.static(opts.webDir, { index: "index.html" }));
    // Single-page app: client-side routes fall back to index.html.
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(join(opts.webDir!, "index.html")));
  }

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof DemoError) return void res.status(error.status).json({ error: error.code, message: error.message });
    const status = (error as { status?: unknown })?.status;
    if (typeof status === "number" && status >= 400 && status < 500) return void res.status(status).json({ error: "bad_request" });
    log("unhandled_error", { message: redact(error instanceof Error ? error.message : String(error)) });
    res.status(502).json({ error: "ledger_error", message: "the XRPL testnet didn't respond as expected; try again" });
  });

  return app;
}
