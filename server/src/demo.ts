/** XRPL TESTNET demo server: API under /api, Expo web build at /. See ../../DEMO.md. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { XrplLedger } from "./xrpl/ledger.js";
import { DemoService, type DemoState } from "./xrpl/service.js";
import { createDemoApp, demoLimitsFromEnv } from "./xrpl/app.js";

const here = dirname(fileURLToPath(import.meta.url));
const stateDir = resolve(process.env.DEMO_STATE_DIR ?? resolve(here, "../demo-state"));
const state = JSON.parse(readFileSync(resolve(stateDir, "testnet.json"), "utf8")) as DemoState;
const ledger = new XrplLedger(state.network, resolve(stateDir, "tx-cache.json"));
const service = new DemoService(ledger, state);
const webDir = resolve(process.env.DEMO_WEB_DIR ?? resolve(here, "../../mobile/dist"));
const port = Number(process.env.PORT ?? 8790);

const trustProxy = process.env.TRUST_PROXY === undefined ? 1 : Number(process.env.TRUST_PROXY);
const limits = demoLimitsFromEnv();
console.log(JSON.stringify({ event: "demo_limits", trustProxy, ...limits }));

createDemoApp({ service, webDir, usersFile: resolve(stateDir, "users.json"), limits, trustProxy }).listen(port, () => {
  console.log(`MicroVote XRPL TESTNET demo on http://localhost:${port} (web: ${webDir})`);
});
