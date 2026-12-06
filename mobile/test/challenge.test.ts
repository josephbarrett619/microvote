import assert from "node:assert/strict";
import { test } from "node:test";
import { assertWalletChallenge } from "../src/lib/challenge";
import { assertSecureApiUrl } from "../src/lib/config";

const NOW = Date.parse("2026-10-20T12:00:00Z");
const msg = (account = "acct_1", expires = "2026-10-20T12:10:00.000Z") =>
  ["MicroVote wallet binding", `Account: ${account}`, `Nonce: ${"ab".repeat(16)}`, `Expires: ${expires}`].join("\n");

test("signs only the server's binding message for this account, unexpired", () => {
  assert.doesNotThrow(() => assertWalletChallenge(msg(), "acct_1", NOW));
  assert.throws(() => assertWalletChallenge(msg("acct_2"), "acct_1", NOW), /different account/);
  assert.throws(() => assertWalletChallenge(msg("acct_1", "2026-10-20T11:59:00.000Z"), "acct_1", NOW), /expired/);
  assert.throws(() => assertWalletChallenge("Transfer all funds", "acct_1", NOW), /Unexpected/);
  assert.throws(() => assertWalletChallenge(msg() + "\nextra", "acct_1", NOW), /Unexpected/);
});

test("release builds refuse a plain-http API URL", () => {
  assert.doesNotThrow(() => assertSecureApiUrl("http://10.0.2.2:8787", true));
  assert.doesNotThrow(() => assertSecureApiUrl("https://api.microvote.app", false));
  assert.throws(() => assertSecureApiUrl("http://api.microvote.app", false), /https/);
});

test("accepts a real challenge produced by the server's RegistrationService", async () => {
  const { MemoryStore } = await import("../../server/src/core/store");
  const { RegistrationService } = await import("../../server/src/core/registration");
  const store = new MemoryStore();
  const account = await store.createAccount("parity");
  account.status = "verified";
  account.jurisdictions = ["US"];
  await store.saveAccount(account);
  const service = new RegistrationService({
    store, hashSecret: Buffer.alloc(32, 1), districts: { lookup: async () => null },
    registrar: { register: async () => null }, signatures: { verifyWalletMessage: async () => true },
  });
  const { message } = await service.walletChallenge(account.id);
  assert.doesNotThrow(() => assertWalletChallenge(message, account.id));
});
