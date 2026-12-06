import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { DEFAULT_DEMO_LIMITS, createDemoApp, demoLimitsFromEnv, type DemoLimits } from "../src/xrpl/app.js";
import type { DemoService } from "../src/xrpl/service.js";

/** Just enough of DemoService for the HTTP layer; no ledger. */
function fakeService() {
  let n = 0;
  return {
    state: { network: "fake" },
    register: async () => ({ voterId: `v${++n}`, txHash: `T${n}`, url: "x" }),
    listPolls: async () => [],
    poll: async () => null,
    relay: async () => ({ txHash: "B", url: "x" }),
  } as unknown as DemoService;
}

async function withApp(limits: Partial<DemoLimits>, fn: (call: (path: string, body?: object, token?: string, ip?: string) => Promise<{ status: number; json: any }>) => Promise<void>) {
  const app = createDemoApp({ service: fakeService(), limits, log: () => {} });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, body?: object, token?: string, ip = "203.0.113.1") => {
    const res = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", "x-forwarded-for": ip, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  try {
    await fn(call);
  } finally {
    server.close();
  }
}

describe("public demo abuse limits", () => {
  it("caps new demo usernames per IP per hour, but lets existing users sign in again", async () => {
    await withApp({ newUsersPerIpPerHour: 2 }, async (call) => {
      assert.equal((await call("/api/demo/signin", { username: "aaa" })).status, 200);
      assert.equal((await call("/api/demo/signin", { username: "bbb" })).status, 200);
      const third = await call("/api/demo/signin", { username: "ccc" });
      assert.equal(third.status, 429);
      assert.equal((await call("/api/demo/signin", { username: "aaa" })).status, 200);
      assert.equal((await call("/api/demo/signin", { username: "ccc" }, undefined, "198.51.100.7")).status, 200);
    });
  });

  it("rate-limits sign-in requests per IP", async () => {
    await withApp({ signinPerIpPerMin: 3 }, async (call) => {
      for (let i = 0; i < 3; i++) assert.equal((await call("/api/demo/signin", { username: "aaa" })).status, 200);
      assert.equal((await call("/api/demo/signin", { username: "aaa" })).status, 429);
    });
  });

  it("caps verified demo voters per hour across all IPs", async () => {
    await withApp({ votersPerHour: 2, newUsersPerIpPerHour: 100, verifyPerIpPerHour: 100 }, async (call) => {
      const statuses = [];
      for (const [i, ip] of ["10.0.0.1", "10.0.0.2", "10.0.0.3"].entries()) {
        const { json } = await call("/api/demo/signin", { username: `user${i}` }, undefined, ip);
        statuses.push((await call("/api/demo/verify", { publicKey: `ED${i}` }, json.token, ip)).status);
      }
      assert.deepEqual(statuses, [200, 200, 429]);
    });
  });

  it("caps mock ID checks per IP per hour", async () => {
    await withApp({ verifyPerIpPerHour: 1, newUsersPerIpPerHour: 100 }, async (call) => {
      const a = (await call("/api/demo/signin", { username: "aaa" })).json.token;
      const b = (await call("/api/demo/signin", { username: "bbb" })).json.token;
      assert.equal((await call("/api/demo/verify", { publicKey: "ED1" }, a)).status, 200);
      assert.equal((await call("/api/demo/verify", { publicKey: "ED2" }, b)).status, 429);
    });
  });

  it("rate-limits ballots per IP", async () => {
    await withApp({ votesPerIpPerMin: 2 }, async (call) => {
      assert.equal((await call("/api/votes/relay", { any: 1 })).status, 200);
      assert.equal((await call("/api/votes/relay", { any: 1 })).status, 200);
      const blocked = await call("/api/votes/relay", { any: 1 });
      assert.equal(blocked.status, 429);
      assert.equal(blocked.json.error, "rate_limited");
    });
  });

  it("refuses new users once the demo user cap is reached", async () => {
    await withApp({ maxUsers: 1, newUsersPerIpPerHour: 100 }, async (call) => {
      assert.equal((await call("/api/demo/signin", { username: "aaa" })).status, 200);
      assert.equal((await call("/api/demo/signin", { username: "bbb" })).status, 503);
    });
  });

  it("reads overrides from env and ignores junk", () => {
    const l = demoLimitsFromEnv({ DEMO_VOTERS_PER_HOUR: "100", DEMO_VOTES_PER_IP_PER_MIN: "nope", DEMO_MAX_USERS: "-3" });
    assert.equal(l.votersPerHour, 100);
    assert.equal(l.votesPerIpPerMin, DEFAULT_DEMO_LIMITS.votesPerIpPerMin);
    assert.equal(l.maxUsers, DEFAULT_DEMO_LIMITS.maxUsers);
  });
});
