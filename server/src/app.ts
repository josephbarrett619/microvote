import express, { type NextFunction, type Request, type Response } from "express";
import { AuthError, type PasskeyService } from "./adapters/passkeys.js";
import type { IdentityProvider } from "./core/identity-provider.js";
import { RegistrationError, type RegistrationErrorCode, type RegistrationService } from "./core/registration.js";
import { RelayError, type PollReader, type RelayService } from "./core/relay.js";
import type { SessionService } from "./core/sessions.js";
import type { Store } from "./core/store.js";
import { DEFAULT_RATE_LIMITS, RateLimiter, type RateLimits } from "./rate-limit.js";
import { BadRequest, parseBallot, parsePollId, parseUsername, parseWalletBinding } from "./validation.js";

export interface AppDeps {
  store: Store;
  passkeys: PasskeyService;
  sessions: SessionService;
  identity: IdentityProvider;
  registration: RegistrationService;
  relay: RelayService;
  results: PollReader & { tallyOf(pollId: bigint): Promise<bigint[]> };
  log?: (event: string, fields?: Record<string, unknown>) => void;
  /** Override or disable (false) the built-in per-IP / per-account rate limits. */
  rateLimits?: RateLimits | false;
  /** Express "trust proxy" (number of proxy hops), so req.ip is the client behind a load balancer. */
  trustProxy?: number | false;
  now?: () => number;
}

const REGISTRATION_STATUS: Record<RegistrationErrorCode, number> = {
  not_found: 404,
  not_verified: 403,
  already_bound: 409,
  wallet_in_use: 409,
  challenge_missing: 400,
  bad_signature: 401,
};

export function createApp(deps: AppDeps) {
  const app = express();
  const log =
    deps.log ?? ((event: string, fields?: Record<string, unknown>) => console.log(JSON.stringify({ event, ...fields })));
  app.disable("x-powered-by");
  app.set("trust proxy", deps.trustProxy ?? false);

  const limits = deps.rateLimits === false ? undefined : (deps.rateLimits ?? DEFAULT_RATE_LIMITS);
  const limiter = new RateLimiter(deps.now);
  const noop = (_req: Request, _res: Response, next: NextFunction) => next();
  const limit = (bucket: keyof RateLimits, keyOf?: (req: Request, res: Response) => string) =>
    limits ? limiter.middleware(bucket, limits[bucket], keyOf) : noop;
  const perAccount = (_req: Request, res: Response) => String(res.locals.accountId);

  // The ID vendor signs the raw request body, so this route reads it before JSON parsing.
  app.post("/identity/webhook", express.raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
    let event;
    try {
      event = await deps.identity.parseWebhook(req.body as Buffer, req.headers);
    } catch (error) {
      // Bad signature or malformed body: 400 so the vendor (and anyone probing) gets no detail.
      log("identity_webhook_rejected", { reason: error instanceof Error ? error.name : "unknown" });
      res.status(400).json({ error: "bad_webhook" });
      return;
    }
    if (event) {
      const outcome = await deps.registration.onIdentityVerified(event.accountId, event.identity);
      await deps.identity.redact?.(event.sessionId);
      log("identity_checked", { accountId: event.accountId, status: outcome.status });
    }
    res.json({ received: true });
  });

  app.use(express.json({ limit: "64kb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- passkeys

  app.use("/auth", limit("auth"));

  app.post("/auth/register/options", async (req, res) => {
    res.json(await deps.passkeys.registrationOptions(parseUsername(req.body)));
  });

  app.post("/auth/register/verify", async (req, res) => {
    const account = await deps.passkeys.verifyRegistration(parseUsername(req.body), req.body.response);
    res.json({ token: await deps.sessions.create(account.id), accountId: account.id });
  });

  app.post("/auth/login/options", async (req, res) => {
    res.json(await deps.passkeys.authenticationOptions(parseUsername(req.body)));
  });

  app.post("/auth/login/verify", async (req, res) => {
    const account = await deps.passkeys.verifyAuthentication(parseUsername(req.body), req.body.response);
    res.json({ token: await deps.sessions.create(account.id), accountId: account.id });
  });

  const bearer = (req: Request) => {
    const header = req.get("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    // Our tokens are 43-char base64url; anything else is not worth a store lookup.
    return /^[A-Za-z0-9_-]{20,128}$/.test(token) ? token : "";
  };

  const requireSession = async (req: Request, res: Response, next: NextFunction) => {
    const token = bearer(req);
    const accountId = token ? await deps.sessions.resolve(token) : undefined;
    if (!accountId) {
      res.status(401).json({ error: "sign_in_required" });
      return;
    }
    res.locals.accountId = accountId;
    next();
  };

  // ------------------------------------------------------------ registration

  app.get("/me", requireSession, async (_req, res) => {
    const account = await deps.store.getAccount(res.locals.accountId);
    if (!account) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json({
      id: account.id,
      username: account.username,
      status: account.status,
      jurisdictions: account.jurisdictions ?? [],
      wallet: account.wallet ?? null,
      voterId: account.voterId ?? null,
      registered: Boolean(account.registrationTx),
    });
  });

  app.post("/auth/logout", requireSession, async (req, res) => {
    await deps.sessions.end(bearer(req));
    res.json({ ok: true });
  });

  app.post("/identity/start", requireSession, limit("identityStart", perAccount), async (_req, res) => {
    const account = await deps.store.getAccount(res.locals.accountId);
    // A verified account has nothing left to check; each new vendor session can cost money.
    if (account?.status === "verified") {
      res.status(409).json({ error: "already_verified", message: "your ID is already verified" });
      return;
    }
    res.json(await deps.identity.start(res.locals.accountId));
  });

  app.post("/wallet/challenge", requireSession, limit("wallet", perAccount), async (_req, res) => {
    res.json(await deps.registration.walletChallenge(res.locals.accountId));
  });

  app.post("/wallet/bind", requireSession, limit("wallet", perAccount), async (req, res) => {
    const { wallet, signature } = parseWalletBinding(req.body);
    res.json(await deps.registration.bindWallet(res.locals.accountId, wallet, signature));
  });

  // ----------------------------------------------------------------- voting

  // No session needed: the voter's signature, not a login, proves who voted.
  app.post("/votes/relay", limit("relay"), async (req, res) => {
    const ballot = parseBallot(req.body);
    if (limits && !limiter.take("relayPerVoter", ballot.voter.toLowerCase(), limits.relayPerVoter)) {
      res.status(429).json({ error: "rate_limited", message: "too many ballots for this wallet; try again later" });
      return;
    }
    res.json(await deps.relay.relay(ballot));
  });

  app.get("/polls/:id", async (req, res) => {
    const pollId = parsePollId(req.params.id);
    const poll = await deps.results.getPoll(pollId);
    if (!poll) {
      res.status(404).json({ error: "UnknownPoll" });
      return;
    }
    const tally = await deps.results.tallyOf(pollId);
    res.json({ id: pollId.toString(), ...poll, tally: tally.map(String) });
  });

  // ----------------------------------------------------------------- errors

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = (error as { status?: unknown; type?: unknown } | null)?.status;
    if (typeof status === "number" && status >= 400 && status < 500) {
      // body-parser errors: malformed JSON (400), body too large (413), wrong charset (415).
      res.status(status).json({ error: status === 413 ? "too_large" : "bad_request" });
    } else if (error instanceof BadRequest) {
      res.status(400).json({ error: "bad_request", message: error.message });
    } else if (error instanceof AuthError) {
      res.status(error.code === "username_taken" ? 409 : 401).json({ error: error.code, message: error.message });
    } else if (error instanceof RegistrationError) {
      res.status(REGISTRATION_STATUS[error.code]).json({ error: error.code, message: error.message });
    } else if (error instanceof RelayError) {
      res.status(422).json({ error: error.code, message: error.message });
    } else {
      log("unhandled_error", { message: redact(error instanceof Error ? error.message : String(error)) });
      res.status(500).json({ error: "internal" });
    }
  });

  return app;
}

/**
 * Error text from ethers or the vendor SDK can echo RPC URLs (which often embed API keys),
 * signatures and request bodies. Keep logs useful but strip the parts that are secrets or PII.
 */
export function redact(message: string): string {
  return message
    .replace(/\b(?:https?|wss?):\/\/[^\s"']+/gi, "[url]")
    .replace(/0x[0-9a-fA-F]{64,}/g, "[hex]")
    .slice(0, 500);
}
