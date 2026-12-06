import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";
import { OriginConfigError, parseExpectedOrigins } from "../src/origins.js";

const ANDROID = `android:apk-key-hash:${"A".repeat(42)}w`;

describe("expected WebAuthn origins", () => {
  it("accepts web, iOS and Android origins and de-duplicates", () => {
    assert.deepEqual(
      parseExpectedOrigins(`https://microvote.app, https://www.microvote.app ,${ANDROID},https://microvote.app/`, "microvote.app", true),
      ["https://microvote.app", "https://www.microvote.app", ANDROID],
    );
  });

  it("allows http only for localhost outside production", () => {
    assert.deepEqual(parseExpectedOrigins("http://localhost:5173", "localhost", false), ["http://localhost:5173"]);
    assert.throws(() => parseExpectedOrigins("http://localhost:5173", "localhost", true), /production/);
    assert.throws(() => parseExpectedOrigins("http://microvote.app", "microvote.app", false), /https/);
  });

  it("rejects origins outside the RP ID, paths, bad Android hashes and empty lists", () => {
    const bad = [
      "https://evil.com",
      "https://notmicrovote.app",
      "https://microvote.app/login",
      "https://microvote.app?x=1",
      "https://user@microvote.app",
      "HTTPS://MICROVOTE.APP",
      "ftp://microvote.app",
      "android:apk-key-hash:short",
      `android:apk-key-hash:${"A".repeat(43)}=`,
      "android:something-else",
      "not a url",
      " , ",
    ];
    for (const entry of bad) {
      assert.throws(() => parseExpectedOrigins(entry, "microvote.app", false), OriginConfigError, entry);
    }
  });
});

describe("config: origins and secrets", () => {
  const base = {
    HASH_SECRET: "11".repeat(32),
    CHAIN_RPC_URL: "http://127.0.0.1:8545",
    REGISTRY_ADDRESS: "0x00000000000000000000000000000000000000a1",
    POLLS_ADDRESS: "0x00000000000000000000000000000000000000a1",
    REGISTRAR_PRIVATE_KEY: "0x01",
    RELAYER_PRIVATE_KEY: "0x02",
  };

  it("merges RP_ORIGIN with EXPECTED_ORIGINS and keeps the localhost default", () => {
    assert.deepEqual(loadConfig(base).rp.origins, ["http://localhost:5173"]);
    const config = loadConfig({ ...base, RP_ID: "microvote.app", RP_ORIGIN: "https://microvote.app", EXPECTED_ORIGINS: ANDROID });
    assert.deepEqual(config.rp.origins, ["https://microvote.app", ANDROID]);
  });

  it("rejects malformed hex secrets that Buffer.from would silently truncate", () => {
    assert.throws(() => loadConfig({ ...base, HASH_SECRET: "11".repeat(32) + "zz" }), /must be hex/);
    assert.throws(() => loadConfig({ ...base, HASH_SECRET: "1".repeat(65) }), /must be hex/);
  });

  it("validates numeric settings", () => {
    assert.throws(() => loadConfig({ ...base, PORT: "abc" }), /PORT/);
    assert.throws(() => loadConfig({ ...base, REGISTRATION_YEARS: "0" }), /REGISTRATION_YEARS/);
    assert.equal(loadConfig({ ...base, RELAY_MAX_GAS: "300000" }).relayMaxGas, 300_000n);
    assert.equal(loadConfig({ ...base, TRUST_PROXY: "1" }).trustProxy, 1);
  });
});
