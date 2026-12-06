import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore, UniqueViolation } from "../src/core/store.js";
import { SessionService } from "../src/core/sessions.js";

describe("MemoryStore", () => {
  it("refuses a second account with the same document key or wallet", async () => {
    const store = new MemoryStore();
    const a = await store.createAccount("alice");
    const b = await store.createAccount("bob");

    await store.saveAccount({ ...a, documentKey: "doc-1", wallet: "0xABC" });
    await assert.rejects(store.saveAccount({ ...b, documentKey: "doc-1" }), UniqueViolation);
    await assert.rejects(store.saveAccount({ ...b, wallet: "0xabc" }), UniqueViolation);
    assert.equal((await store.findAccountByWallet("0xAbC"))?.id, a.id);
  });

  it("refuses a taken username regardless of case", async () => {
    const store = new MemoryStore();
    await store.createAccount("Alice");
    await assert.rejects(store.createAccount("alice"), UniqueViolation);
  });

  it("hands out copies, so callers can't change stored data by accident", async () => {
    const store = new MemoryStore();
    const a = await store.createAccount("alice");
    const copy = await store.getAccount(a.id);
    copy!.status = "verified";
    assert.equal((await store.getAccount(a.id))?.status, "new");
  });

  it("expires secrets and lets a challenge be used once", async () => {
    let now = 1_000;
    const store = new MemoryStore(() => now);
    await store.putSecret("challenge", "abc", 500);
    assert.equal(await store.getSecret("challenge"), "abc");
    assert.equal(await store.takeSecret("challenge"), "abc");
    assert.equal(await store.takeSecret("challenge"), undefined);

    await store.putSecret("short", "xyz", 500);
    now += 500;
    assert.equal(await store.getSecret("short"), undefined);
  });
});

describe("SessionService", () => {
  it("issues a token that resolves until it ends", async () => {
    const sessions = new SessionService(new MemoryStore());
    const token = await sessions.create("acct_1");
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(await sessions.resolve(token), "acct_1");
    await sessions.end(token);
    assert.equal(await sessions.resolve(token), undefined);
  });
});
