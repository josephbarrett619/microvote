/**
 * Creates (or reuses) the XRPL TESTNET demo: faucet-funded registrar, relay and poll accounts,
 * three poll definitions, four demo voters and a few ballots (including one duplicate, to show
 * first-ballot-wins in the tally). Idempotent: re-running only adds what's missing.
 *
 *   npx tsx scripts/seed-demo.ts            (from server/)
 *
 * Hosting: set DEMO_REGISTRAR_SEED and DEMO_RELAY_SEED (testnet family seeds, "s...") to reuse the
 * same registrar/relay accounts across fresh boots; otherwise new faucet accounts are created.
 * An existing demo-state/testnet.json always wins over the env vars (its registrar signed the
 * existing voter registrations). DEMO_SAMPLE_BALLOTS=0 skips the four sample voters and ballots.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { Wallet } from "xrpl";
import { deriveKeypair, generateSeed, sign } from "ripple-keypairs";
import { XrplLedger } from "../src/xrpl/ledger.js";
import { MEMO_TYPES, ballotMessage, explorer, utf8Hex, validatePollDefinition, yesNoPoll, type PollDefinition } from "../src/xrpl/protocol.js";
import { DemoService, type DemoState } from "../src/xrpl/service.js";
import { DEMO_JURISDICTIONS } from "../src/xrpl/app.js";

const NETWORK = process.env.XRPL_URL ?? "wss://testnet.xrpl-labs.com";
const dir = resolve(process.env.DEMO_STATE_DIR ?? "demo-state");
const file = resolve(dir, "testnet.json");
mkdirSync(dir, { recursive: true });

type SeedState = DemoState & { voters?: Array<{ name: string; seed: string; voterId: string }> };
const state: Partial<SeedState> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
const save = () => writeFileSync(file, JSON.stringify(state, null, 2));
const ledger = new XrplLedger(state.network ?? NETWORK, resolve(dir, "tx-cache.json"));
await ledger.connect();

async function funded(): Promise<{ address: string; seed: string }> {
  const { wallet } = await ledger.client.fundWallet();
  return { address: wallet.address, seed: wallet.seed! };
}

/** Account from an env seed (topped up from the faucet if it doesn't exist on this network yet). */
async function fromEnv(name: string): Promise<{ address: string; seed: string } | undefined> {
  const seed = process.env[name]?.trim();
  if (!seed) return undefined;
  const wallet = Wallet.fromSeed(seed);
  try {
    await ledger.client.request({ command: "account_info", account: wallet.address, ledger_index: "validated" });
  } catch {
    console.log(`${name}: ${wallet.address} not found on ledger, funding it from the faucet`);
    await ledger.client.fundWallet(wallet);
  }
  return { address: wallet.address, seed };
}
for (const [key, name] of [["registrar", "DEMO_REGISTRAR_SEED"], ["relay", "DEMO_RELAY_SEED"]] as const) {
  const envSeed = process.env[name]?.trim();
  if (state[key] && envSeed && state[key]!.seed !== envSeed) console.warn(`${name} differs from demo-state/testnet.json; keeping the saved ${key}`);
}

state.network ??= NETWORK;
state.registrar ??= (await fromEnv("DEMO_REGISTRAR_SEED")) ?? (await funded());
save();
state.relay ??= (await fromEnv("DEMO_RELAY_SEED")) ?? (await funded());
save();
console.log("registrar", explorer.account(state.registrar.address));
console.log("relay    ", explorer.account(state.relay.address));

const now = Math.floor(Date.now() / 1000);
const DAY = 86_400;
const defs: PollDefinition[] = [
  yesNoPoll({ pollId: "library-hours", title: "Should the Poway library stay open until 9pm on weekdays?", jurisdiction: "US-CA-CD50", opensAt: now - 60, closesAt: now + 30 * DAY }),
  validatePollDefinition({ pollId: "park-priority", title: "Which park upgrade should the city fund first?", options: ["Shade structures", "Dog park", "Pickleball courts", "Playground"], jurisdiction: "US-CA-CD50", opensAt: now - 60, closesAt: now + 30 * DAY }),
  yesNoPoll({ pollId: "bike-lanes", title: "Add protected bike lanes on Poway Road?", jurisdiction: "US-CA-CD50", opensAt: now - 60, closesAt: now + 30 * DAY }),
];
state.polls ??= [];
for (const def of defs) {
  if (state.polls.some((p) => p.pollId === def.pollId)) continue;
  const acct = await funded();
  const hash = await ledger.publish(Wallet.fromSeed(acct.seed), MEMO_TYPES.poll, def);
  state.polls.push({ pollId: def.pollId, ...acct });
  save();
  console.log(`poll ${def.pollId}: ${explorer.account(acct.address)}  definition ${explorer.tx(hash)}`);
}

const service = new DemoService(ledger, state as DemoState);
state.voters ??= [];
const SAMPLES = process.env.DEMO_SAMPLE_BALLOTS !== "0";
for (const name of SAMPLES ? ["ada", "ben", "chloe", "dev"] : []) {
  if (state.voters.some((v) => v.name === name)) continue;
  const seed = generateSeed({ algorithm: "ed25519" });
  const { publicKey } = deriveKeypair(seed);
  const reg = await service.register(publicKey, DEMO_JURISDICTIONS);
  state.voters.push({ name, seed, voterId: reg.voterId });
  save();
  console.log(`voter ${name}: ${reg.voterId} ${reg.url}`);
}

function signed(voter: { seed: string; voterId: string }, pollId: string, choice: number) {
  const pollAccount = state.polls!.find((p) => p.pollId === pollId)!.address;
  const ballot = { pollId, choice, voterId: voter.voterId, deadline: Math.floor(Date.now() / 1000) + 600, nonce: randomBytes(8).toString("hex") };
  const { privateKey } = deriveKeypair(voter.seed);
  return { pollAccount, memo: { ballot, signature: sign(utf8Hex(ballotMessage(ballot, pollAccount)), privateKey) } };
}

const plan: Array<[string, string, number]> = [
  ["ada", "library-hours", 0],
  ["ben", "library-hours", 0],
  ["chloe", "library-hours", 1],
  ["ada", "park-priority", 3],
  ["ben", "park-priority", 0],
  ["dev", "bike-lanes", 0],
];
for (const [name, pollId, choice] of SAMPLES ? plan : []) {
  const voter = state.voters.find((v) => v.name === name)!;
  try {
    const { url } = await service.relay(signed(voter, pollId, choice).memo);
    console.log(`ballot ${name} -> ${pollId}#${choice}: ${url}`);
  } catch (e) {
    console.log(`ballot ${name} -> ${pollId}: skipped (${(e as Error).message})`);
  }
}

// A second ballot from ada, sent straight to the ledger (bypassing the relay's pre-check),
// so the public tally shows the indexer ignoring it: first ballot per voterId wins.
const dupMarker = resolve(dir, ".dup-sent");
if (SAMPLES && !existsSync(dupMarker)) {
  const { pollAccount, memo } = signed(state.voters.find((v) => v.name === "ada")!, "library-hours", 1);
  const hash = await ledger.sendBallot(Wallet.fromSeed(state.relay.seed), pollAccount, memo);
  writeFileSync(dupMarker, hash);
  console.log(`duplicate ballot (should show as "duplicate"): ${explorer.tx(hash)}`);
}

for (const p of await service.listPolls()) {
  console.log(`${p.pollId}: ${p.options.map((o) => `${o.label}=${o.count}`).join(", ")}  (${p.ballots.length} ballot txs)`);
}
await ledger.disconnect();
