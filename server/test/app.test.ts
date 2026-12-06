import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { MockIdentityProvider } from "../src/adapters/identity-mock.js";
import { AuthError, PasskeyService } from "../src/adapters/passkeys.js";
import { createApp, redact, type AppDeps } from "../src/app.js";
import { Mode } from "../src/core/ballot.js";
import { RegistrationService } from "../src/core/registration.js";
import { RelayService, type SignedBallot } from "../src/core/relay.js";
import { SessionService } from "../src/core/sessions.js";
import { MemoryStore } from "../src/core/store.js";
import { StaticDistrictLookup, EXAMPLE_PLACES } from "../src/adapters/districts-static.js";
import type { RateLimits } from "../src/rate-limit.js";

const VOTER = "0x00000000000000000000000000000000000000a1";
const NOW = Math.floor(Date.now() / 1000);

function build(rateLimits?: RateLimits | false) {
  const store = new MemoryStore();
  const sessions = new SessionService(store);
  const submitted: SignedBallot[] = [];
  let releaseSubmit: () => void = () => {};
  const poll = { jurisdiction: "0x01", optionCount: 2, mode: Mode.OnePersonOneVote, creditsPerVoter: 0, opensAt: NOW - 60, closesAt: NOW + 3600 };
  const deps: AppDeps = {
    store,
    sessions,
    passkeys: new PasskeyService(store, { id: "localhost", name: "t", origins: ["http://localhost:5173"] }),
    identity: new MockIdentityProvider(),
    registration: new RegistrationService({
      store, hashSecret: Buffer.alloc(32, 1), districts: new StaticDistrictLookup(EXAMPLE_PLACES),
      registrar: { register: async () => "0xtx" }, signatures: { verifyWalletMessage: async () => true },
    }),
    relay: new RelayService({
      polls: { getPoll: async () => poll },
      signatures: { verifyBallot: async () => true },
      submitter: {
        submit: async (b) => {
          await new Promise<void>((r) => (releaseSubmit = r));
          submitted.push(b);
          return "0xrelayed";
        },
      },
    }),
    results: { getPoll: async () => poll, tallyOf: async () => [0n, 0n] },
    log: () => {},
    rateLimits,
  };
  return { app: createApp(deps), store, sessions, submitted, release: () => releaseSubmit() };
}

async function serve(app: ReturnType<typeof createApp>) {
  const server: Server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, url };
}

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("HTTP app", () => {
  let ctx: ReturnType<typeof build>;
  let server: Server;
  let url: string;
  before(async () => { ctx = build(false); ({ server, url } = await serve(ctx.app)); });
  after(() => server.close());

  it("answers malformed JSON with 400, not 500", async () => {
    const res = await post(`${url}/auth/register/options`, "{not json");
    assert.equal(res.status, 400);
  });

  it("rejects a forged or malformed identity webhook with 400", async () => {
    const res = await post(`${url}/identity/webhook`, { nope: true });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "bad_webhook" });
  });

  it("rejects a malformed passkey response with 401 and no 500", async () => {
    const res = await post(`${url}/auth/register/verify`, { username: "alice", response: "x" });
    assert.equal(res.status, 401);
  });

  it("logs out: the token stops working", async () => {
    const account = await ctx.store.createAccount("bob");
    const token = await ctx.sessions.create(account.id);
    const auth = { authorization: `Bearer ${token}` };
    assert.equal((await fetch(`${url}/me`, { headers: auth })).status, 200);
    assert.equal((await post(`${url}/auth/logout`, {}, auth)).status, 200);
    assert.equal((await fetch(`${url}/me`, { headers: auth })).status, 401);
  });

  it("won't open a new (billable) ID check for an already verified account", async () => {
    const account = await ctx.store.createAccount("carol");
    account.status = "verified";
    await ctx.store.saveAccount(account);
    const token = await ctx.sessions.create(account.id);
    const res = await post(`${url}/identity/start`, {}, { authorization: `Bearer ${token}` });
    assert.equal(res.status, 409);
  });

  it("relays concurrent copies of one ballot only once", async () => {
    const body = { pollId: 1, votes: [1, 0], voter: VOTER, deadline: NOW + 600, signature: "0xabcd" };
    const first = post(`${url}/votes/relay`, body);
    await new Promise((r) => setTimeout(r, 50));
    const second = await post(`${url}/votes/relay`, body);
    assert.equal(second.status, 422);
    assert.equal(((await second.json()) as { error: string }).error, "AlreadySubmitted");
    ctx.release();
    assert.equal((await first).status, 200);
    const third = await post(`${url}/votes/relay`, body);
    assert.equal(third.status, 422, "still blocked while the first transaction is pending");
    assert.equal(ctx.submitted.length, 1);
  });
});

describe("rate limits", () => {
  it("throttles /auth per IP and relays per voter", async () => {
    const tight: RateLimits = {
      auth: { limit: 2, windowMs: 60_000 },
      identityStart: { limit: 1, windowMs: 60_000 },
      wallet: { limit: 1, windowMs: 60_000 },
      relay: { limit: 100, windowMs: 60_000 },
      relayPerVoter: { limit: 1, windowMs: 60_000 },
    };
    const ctx = build(tight);
    const { server, url } = await serve(ctx.app);
    try {
      const statuses = [];
      for (let i = 0; i < 3; i++) statuses.push((await post(`${url}/auth/login/options`, { username: "nobody" })).status);
      assert.deepEqual(statuses, [401, 401, 429]);

      const body = { pollId: 1, votes: [1, 0], voter: VOTER, deadline: NOW + 600, signature: "0xabcd" };
      // First takes the per-voter slot (and then waits in submit); second is throttled.
      const first = post(`${url}/votes/relay`, body);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal((await post(`${url}/votes/relay`, body)).status, 429);
      ctx.release();
      await first;
    } finally {
      server.close();
    }
  });
});

describe("passkey challenges", () => {
  const clientData = (challenge: string) => Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin: "http://localhost:5173" })).toString("base64url");

  it("a second options request doesn't invalidate the first sign-up", async () => {
    const store = new MemoryStore();
    const passkeys = new PasskeyService(store, { id: "localhost", name: "t", origins: ["http://localhost:5173"] });
    const first = await passkeys.registrationOptions("dave");
    await passkeys.registrationOptions("dave"); // e.g. someone else probing the name
    // The bogus attestation fails verification, but past the challenge lookup: not challenge_missing.
    await assert.rejects(
      passkeys.verifyRegistration("dave", { id: "x", rawId: "x", type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: clientData(first.challenge), attestationObject: "AA" } }),
      (e: unknown) => !(e instanceof AuthError && e.code === "challenge_missing"),
    );
    // And each challenge is single use.
    await assert.rejects(
      passkeys.verifyRegistration("dave", { id: "x", rawId: "x", type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: clientData(first.challenge), attestationObject: "AA" } }),
      (e: unknown) => e instanceof AuthError && e.code === "challenge_missing",
    );
  });

  it("refuses to add a credential to a username that got one after the options call", async () => {
    const store = new MemoryStore();
    const passkeys = new PasskeyService(store, { id: "localhost", name: "t", origins: ["http://localhost:5173"] });
    const options = await passkeys.registrationOptions("erin");
    const victim = await store.createAccount("erin");
    victim.credentials.push({ id: "victim", publicKey: "AA", counter: 0 });
    await store.saveAccount(victim);
    await assert.rejects(
      passkeys.verifyRegistration("erin", { id: "x", rawId: "x", type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: clientData(options.challenge), attestationObject: "AA" } }),
      (e: unknown) => e instanceof AuthError && e.code === "username_taken",
    );
  });
});

describe("log redaction", () => {
  it("strips URLs (API keys) and long hex (keys, signatures)", () => {
    const out = redact(`could not reach https://base-mainnet.g.alchemy.com/v2/SECRETKEY with 0x${"ab".repeat(65)}`);
    assert.ok(!out.includes("SECRETKEY"));
    assert.ok(!out.includes("abab"));
  });
});
