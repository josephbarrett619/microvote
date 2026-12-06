import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";
import { BadRequest, parseBallot, parsePollId, parseUsername, parseWalletBinding } from "../src/validation.js";
import { StaticDistrictLookup, EXAMPLE_PLACES } from "../src/adapters/districts-static.js";
import { MockIdentityProvider } from "../src/adapters/identity-mock.js";

const VOTER = "0x00000000000000000000000000000000000000a1";

describe("request validation", () => {
  it("parses a well-formed ballot", () => {
    const ballot = parseBallot({ pollId: "7", votes: [0, 1, 0], voter: VOTER, deadline: 1_800_000_000, signature: "0xabcd" });
    assert.deepEqual(ballot, { pollId: 7n, votes: [0, 1, 0], voter: VOTER, deadline: 1_800_000_000, signature: "0xabcd" });
  });

  it("rejects malformed ballots", () => {
    const good = { pollId: 1, votes: [1, 0], voter: VOTER, deadline: 1_800_000_000, signature: "0xabcd" };
    const broken: Array<Record<string, unknown>> = [
      { ...good, pollId: 0 },
      { ...good, pollId: "1e3" },
      { ...good, votes: [] },
      { ...good, votes: [1, -1] },
      { ...good, votes: ["1", 0] },
      { ...good, votes: Array(17).fill(0) },
      { ...good, voter: "0x123" },
      { ...good, deadline: "soon" },
      { ...good, signature: "0xabc" },
      { ...good, signature: `0x${"ab".repeat(5000)}` },
    ];
    for (const body of broken) assert.throws(() => parseBallot(body), BadRequest, JSON.stringify(body).slice(0, 80));
    assert.throws(() => parseBallot(null), BadRequest);
  });

  it("checks usernames, poll IDs and wallet bindings", () => {
    assert.equal(parseUsername({ username: "jane.doe" }), "jane.doe");
    assert.throws(() => parseUsername({ username: "a b" }), BadRequest);
    assert.equal(parsePollId("12"), 12n);
    assert.throws(() => parsePollId("012"), BadRequest);
    assert.deepEqual(parseWalletBinding({ wallet: VOTER, signature: "0x01" }), { wallet: VOTER, signature: "0x01" });
    assert.throws(() => parseWalletBinding({ wallet: VOTER }), BadRequest);
  });
});

describe("config", () => {
  const base = {
    HASH_SECRET: "11".repeat(32),
    CHAIN_RPC_URL: "http://127.0.0.1:8545",
    REGISTRY_ADDRESS: VOTER,
    POLLS_ADDRESS: VOTER,
    REGISTRAR_PRIVATE_KEY: "0x01",
    RELAYER_PRIVATE_KEY: "0x02",
  };

  it("defaults to the mock ID provider in development", () => {
    const config = loadConfig(base);
    assert.equal(config.identityProvider, "mock");
    assert.equal(config.hashSecret.length, 32);
  });

  it("refuses the mock provider in production and short hash secrets anywhere", () => {
    assert.throws(() => loadConfig({ ...base, NODE_ENV: "production" }), /can't run in production/);
    assert.throws(() => loadConfig({ ...base, HASH_SECRET: "11".repeat(16) }), /at least 32 bytes/);
    assert.throws(() => loadConfig({ ...base, IDENTITY_PROVIDER: "stripe" }), /STRIPE_RESTRICTED_KEY/);
  });
});

describe("development adapters", () => {
  it("maps the example ZIP and nothing else", async () => {
    const lookup = new StaticDistrictLookup(EXAMPLE_PLACES);
    assert.equal((await lookup.lookup({ postalCode: "92064-1234", country: "US" }))?.congressionalDistrict, 50);
    assert.equal(await lookup.lookup({ postalCode: "10001", country: "US" }), null);
  });

  it("reads the mock webhook body as the verified identity", async () => {
    const identity = {
      documentType: "driving_license",
      issuingCountry: "US",
      documentNumber: "D1",
      firstName: "Test",
      lastName: "Voter",
      dateOfBirth: { year: 1990, month: 1, day: 1 },
    };
    const event = await new MockIdentityProvider().parseWebhook(Buffer.from(JSON.stringify({ accountId: "acct_1", identity })));
    assert.equal(event?.accountId, "acct_1");
    await assert.rejects(new MockIdentityProvider().parseWebhook(Buffer.from("{}")));
  });
});
