import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { VerifiedIdentity } from "../src/core/identity.js";
import {
  RegistrationError,
  RegistrationService,
  type DistrictLookup,
  type VoterRegistrar,
  type WalletSignatureVerifier,
} from "../src/core/registration.js";
import { MemoryStore } from "../src/core/store.js";

const NOW = new Date("2026-10-16T12:00:00Z");
const SECRET = new Uint8Array(32).fill(7);

const alice: VerifiedIdentity = {
  documentType: "driving_license",
  issuingCountry: "US",
  issuingState: "CA",
  documentNumber: "D1234567",
  firstName: "Alice Marie",
  lastName: "Example",
  dateOfBirth: { year: 1990, month: 4, day: 12 },
  address: { line1: "1 Example Way", city: "Poway", state: "CA", postalCode: "92064", country: "US" },
};

/** Example data only; production resolves districts from the full address. */
const districts: DistrictLookup = {
  async lookup(address) {
    if (address.postalCode !== "92064") return null;
    return { country: "US", state: "CA", congressionalDistrict: 50, county: "San Diego", city: "Poway", schoolDistrict: "Poway USD" };
  },
};

class FakeRegistrar implements VoterRegistrar {
  calls: Array<{ wallet: string; voterId: string; jurisdictions: string[]; expiresAt: number }> = [];
  failNext = false;
  async register(input: { wallet: string; voterId: string; jurisdictions: string[]; expiresAt: number }) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("RPC unavailable");
    }
    this.calls.push(input);
    return `0xtx${this.calls.length}`;
  }
}

/** A wallet "signs" by echoing the message; enough to exercise the flow without crypto. */
const signatures: WalletSignatureVerifier = {
  async verifyWalletMessage(wallet, message, signature) {
    return signature === sign(wallet, message);
  },
};
const sign = (wallet: string, message: string) => `signed:${wallet.toLowerCase()}:${message}`;

const WALLET_A = "0xAaAa000000000000000000000000000000000001";
const WALLET_B = "0xBbBb000000000000000000000000000000000002";

let store: MemoryStore;
let registrar: FakeRegistrar;
let service: RegistrationService;
let issued: number;

beforeEach(() => {
  store = new MemoryStore(() => NOW.getTime());
  registrar = new FakeRegistrar();
  issued = 0;
  service = new RegistrationService({
    store,
    hashSecret: SECRET,
    districts,
    registrar,
    signatures,
    now: () => NOW,
    newVoterId: () => `0x${(++issued).toString(16).padStart(64, "0")}`,
  });
});

async function verifiedAccount(username: string, identity: VerifiedIdentity = alice) {
  const account = await store.createAccount(username);
  const outcome = await service.onIdentityVerified(account.id, identity);
  return { account, outcome };
}

async function bind(accountId: string, wallet: string) {
  const { message } = await service.walletChallenge(accountId);
  return service.bindWallet(accountId, wallet, sign(wallet, message));
}

describe("identity verification", () => {
  it("verifies an adult and assigns their jurisdictions", async () => {
    const { account, outcome } = await verifiedAccount("alice");
    assert.deepEqual(outcome, {
      status: "verified",
      jurisdictions: ["US", "US-CA", "US-CA-CD50", "US-CA-COUNTY-SAN-DIEGO", "US-CA-CITY-POWAY", "US-CA-SCHOOL-POWAY-USD"],
    });
    const saved = await store.getAccount(account.id);
    assert.equal(saved?.status, "verified");
    assert.match(saved?.documentKey ?? "", /^[0-9a-f]{64}$/);
  });

  it("stores no name, birth date, document number or address", async () => {
    const { account } = await verifiedAccount("alice");
    const { documentKey, personKey, ...rest } = (await store.getAccount(account.id))!;
    assert.match(documentKey ?? "", /^[0-9a-f]{64}$/);
    assert.match(personKey ?? "", /^[0-9a-f]{64}$/);
    const saved = JSON.stringify(rest).toUpperCase();
    for (const secret of ["D1234567", "EXAMPLE", "1990", "92064", "ALICE MARIE"]) {
      assert.ok(!saved.includes(secret), `account record leaks ${secret}`);
    }
  });

  it("blocks a second account using the same document", async () => {
    await verifiedAccount("alice");
    const { account, outcome } = await verifiedAccount("alice-again", { ...alice, documentNumber: "d-123-4567" });
    assert.deepEqual(outcome, { status: "duplicate" });
    assert.equal((await store.getAccount(account.id))?.documentKey, undefined);
  });

  it("sends the same person with a different document to manual review", async () => {
    await verifiedAccount("alice");
    const passport: VerifiedIdentity = { ...alice, documentType: "passport", issuingState: undefined, documentNumber: "567812345" };
    const { outcome } = await verifiedAccount("alice-passport", passport);
    assert.deepEqual(outcome, { status: "manual_review", reason: "person_match" });
  });

  it("turns away minors and unsupported countries without storing anything", async () => {
    const teen = await verifiedAccount("teen", { ...alice, documentNumber: "T1", dateOfBirth: { year: 2010, month: 1, day: 1 } });
    assert.deepEqual(teen.outcome, { status: "ineligible", reason: "underage" });
    assert.equal((await store.getAccount(teen.account.id))?.documentKey, undefined);

    const abroad = await verifiedAccount("abroad", { ...alice, documentNumber: "X1", address: { country: "CA", city: "Toronto" } });
    assert.deepEqual(abroad.outcome, { status: "ineligible", reason: "unsupported_country" });
  });

  it("holds an unmappable address for review and keeps that document reserved", async () => {
    const elsewhere: VerifiedIdentity = { ...alice, address: { ...alice.address!, postalCode: "00000" } };
    const first = await verifiedAccount("alice", elsewhere);
    assert.deepEqual(first.outcome, { status: "manual_review", reason: "no_district" });

    const second = await verifiedAccount("alice-again", alice);
    assert.deepEqual(second.outcome, { status: "duplicate" });
  });

  it("gives the same answer when the vendor retries its webhook", async () => {
    const { account, outcome } = await verifiedAccount("alice");
    assert.deepEqual(await service.onIdentityVerified(account.id, alice), outcome);
  });
});

describe("wallet binding", () => {
  it("registers the voter on chain with their jurisdictions and a two-year expiry", async () => {
    const { account } = await verifiedAccount("alice");
    const result = await bind(account.id, WALLET_A);

    assert.equal(result.txHash, "0xtx1");
    assert.equal(result.voterId, `0x${"1".padStart(64, "0")}`);
    assert.equal(result.expiresAt, Date.parse("2028-10-16T12:00:00Z") / 1000);
    assert.deepEqual(registrar.calls, [
      {
        wallet: WALLET_A,
        voterId: result.voterId,
        jurisdictions: ["US", "US-CA", "US-CA-CD50", "US-CA-COUNTY-SAN-DIEGO", "US-CA-CITY-POWAY", "US-CA-SCHOOL-POWAY-USD"],
        expiresAt: result.expiresAt,
      },
    ]);
    await assert.rejects(service.walletChallenge(account.id), { code: "already_bound" });
  });

  it("requires a verified ID first", async () => {
    const account = await store.createAccount("newcomer");
    await assert.rejects(service.walletChallenge(account.id), { code: "not_verified" });
  });

  it("rejects a bad signature and won't reuse the challenge", async () => {
    const { account } = await verifiedAccount("alice");
    const { message } = await service.walletChallenge(account.id);

    await assert.rejects(service.bindWallet(account.id, WALLET_A, sign(WALLET_B, message)), { code: "bad_signature" });
    await assert.rejects(service.bindWallet(account.id, WALLET_A, sign(WALLET_A, message)), { code: "challenge_missing" });
    assert.equal(registrar.calls.length, 0);
  });

  it("won't bind one wallet to two people", async () => {
    const first = await verifiedAccount("alice");
    await bind(first.account.id, WALLET_A);

    const bob: VerifiedIdentity = { ...alice, documentNumber: "B7654321", firstName: "Bob", lastName: "Sample" };
    const second = await verifiedAccount("bob", bob);
    await assert.rejects(bind(second.account.id, WALLET_A.toLowerCase()), { code: "wallet_in_use" });
  });

  it("retries a failed chain write with the same voter ID, never a new one", async () => {
    const { account } = await verifiedAccount("alice");
    registrar.failNext = true;
    await assert.rejects(bind(account.id, WALLET_A), /RPC unavailable/);

    // A different wallet can't jump in while the first binding is unfinished.
    await assert.rejects(bind(account.id, WALLET_B), { code: "already_bound" });

    const retried = await bind(account.id, WALLET_A);
    assert.equal(retried.voterId, `0x${"1".padStart(64, "0")}`);
    assert.equal(issued, 1);
    assert.equal(registrar.calls.length, 1);
  });

  it("reports unknown accounts", async () => {
    await assert.rejects(service.walletChallenge("acct_missing"), (error) => {
      assert.ok(error instanceof RegistrationError);
      assert.equal(error.code, "not_found");
      return true;
    });
  });
});
