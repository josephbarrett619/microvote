/**
 * Manual end-to-end check (not part of `npm test`): boots the real server code in-process against a
 * local Hardhat chain with the mock ID provider and a FAKE passkey service (real passkeys need a phone),
 * then drives it with the app's ApiClient and the same signing calls wallet.ts makes.
 *
 *   (contracts) npm run node; npm run deploy:localhost; create poll 1 (one person, one vote, 3 options)
 *   POLLS_ADDRESS=0x.. REGISTRY_ADDRESS=0x.. npx tsx test/e2e.local.mts
 */
import assert from "node:assert/strict";
import { Wallet } from "ethers";
import { EthersChain } from "../../server/src/adapters/chain";
import { EXAMPLE_PLACES, StaticDistrictLookup } from "../../server/src/adapters/districts-static";
import { MockIdentityProvider } from "../../server/src/adapters/identity-mock";
import { createApp } from "../../server/src/app";
import { RegistrationService } from "../../server/src/core/registration";
import { RelayService } from "../../server/src/core/relay";
import { SessionService } from "../../server/src/core/sessions";
import { MemoryStore } from "../../server/src/core/store";
import { ApiClient } from "../src/lib/api";
import { checkBallot } from "../src/lib/ballot";
import { BALLOT_TYPES, ballotDomain } from "../src/lib/eip712";
import { jurisdictionHash } from "../src/lib/jurisdiction";

const POLLS = process.env.POLLS_ADDRESS!;
const REGISTRY = process.env.REGISTRY_ADDRESS!;
const CHAIN_ID = 31337n;
const HARDHAT0 = process.env.HARDHAT0_KEY!   /* Account #0 printed by `npm run node` in contracts/ */;
const HARDHAT1 = process.env.HARDHAT1_KEY!   /* Account #1 printed by `npm run node` in contracts/ */;

const store = new MemoryStore();
const chain = new EthersChain({ rpcUrl: "http://127.0.0.1:8545", registryAddress: REGISTRY, pollsAddress: POLLS, registrarKey: HARDHAT0, relayerKey: HARDHAT1 });
const sessions = new SessionService(store);
const fakePasskeys = { async verifyRegistration(u: string) { return store.createAccount(u); } } as any;
const app = createApp({
  store, passkeys: fakePasskeys, sessions, identity: new MockIdentityProvider(),
  registration: new RegistrationService({ store, hashSecret: Buffer.alloc(32, 7), districts: new StaticDistrictLookup(EXAMPLE_PLACES), registrar: chain, signatures: chain, registrationYears: 2 }),
  relay: new RelayService({ polls: chain, signatures: chain, submitter: chain }), results: chain, log: () => {},
});
const server = app.listen(8788);

try {
  const anon = new ApiClient("http://127.0.0.1:8788");
  assert.equal((await anon.health()).ok, true);
  // fake sign-up
  const reg = await (await fetch("http://127.0.0.1:8788/auth/register/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "alice", response: {} }) })).json() as any;
  let token: string = reg.token;
  const api = new ApiClient("http://127.0.0.1:8788", () => token);

  let me = await api.me();
  assert.equal(me.status, "new");
  await api.identityStart();
  await api.mockIdentityWebhook(me.id, { documentType: "driving_license", issuingCountry: "US", issuingState: "CA", documentNumber: "D123", firstName: "A", lastName: "B", dateOfBirth: { year: 1990, month: 1, day: 1 }, address: { city: "Poway", state: "CA", postalCode: "92064", country: "US" } });
  me = await api.me();
  assert.equal(me.status, "verified");
  console.log("verified, jurisdictions:", me.jurisdictions.join(","));

  const wallet = Wallet.createRandom();
  const { message } = await api.walletChallenge();
  const bound = await api.walletBind(wallet.address, await wallet.signMessage(message));
  me = await api.me();
  assert.equal(me.wallet, wallet.address.toLowerCase());
  console.log("wallet bound, tx", bound.txHash?.slice(0, 12));

  const poll = await api.poll(1);
  assert.equal(me.jurisdictions.some((c) => jurisdictionHash(c) === poll.jurisdiction), true);
  const votes = [0, 1, 0]; // one person, one vote
  assert.equal(checkBallot(poll, votes).ok, true);
  const deadline = Math.floor(Date.now() / 1000) + 600;
  const signature = await wallet.signTypedData(ballotDomain(CHAIN_ID, POLLS), BALLOT_TYPES, { pollId: 1n, votes, voter: wallet.address, deadline });
  const relayed = await api.relayVote({ pollId: 1, votes, voter: wallet.address, deadline, signature });
  console.log("relayed", relayed.txHash.slice(0, 12));
  assert.deepEqual((await api.poll(1)).tally, ["0", "1", "0"]);

  // a resubmission is refused by the relayer before any RPC work
  await assert.rejects(api.relayVote({ pollId: 1, votes, voter: wallet.address, deadline, signature }), /already being processed/);
  // and by the contract simulation even if the relayer restarted (fresh RelayService)
  await assert.rejects(new RelayService({ polls: chain, signatures: chain, submitter: chain }).relay({ pollId: 1n, votes, voter: wallet.address, deadline, signature }), /AlreadyVoted/);
  console.log("E2E OK");
} finally {
  server.close();
}
