import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { deriveKeypair, generateSeed, sign } from "ripple-keypairs";
import { Wallet } from "xrpl";
import { buildRegistry, tallyPoll, type LedgerTx } from "../src/xrpl/indexer.js";
import { MEMO_TYPES, ProtocolError, ballotMessage, utf8Hex, validatePollDefinition, yesNoPoll, type Ballot } from "../src/xrpl/protocol.js";
import { DemoError, DemoService, type LedgerPort } from "../src/xrpl/service.js";

const REGISTRAR = Wallet.generate();
const RELAY = Wallet.generate();
const POLL = "rPoLLAccountxxxxxxxxxxxxxxxxxxxxx";
const OTHER_POLL = "rOtherPollxxxxxxxxxxxxxxxxxxxxxxx";
const T0 = 1_800_000_000;
const def = yesNoPoll({ pollId: "yes-no", title: "Q?", jurisdiction: "US-CA-CD50", opensAt: T0, closesAt: T0 + 3600 });

let seq = 0;
const tx = (p: Partial<LedgerTx> & { memoType: string; payload: unknown }): LedgerTx => ({
  hash: `H${String(++seq).padStart(4, "0")}`,
  ledgerIndex: p.ledgerIndex ?? 100 + seq,
  txIndex: p.txIndex ?? 0,
  closeTime: p.closeTime ?? T0 + 10,
  type: p.type ?? "Payment",
  account: p.account ?? RELAY.address,
  destination: p.destination,
  result: p.result ?? "tesSUCCESS",
  memos: [{ type: p.memoType, data: typeof p.payload === "string" ? p.payload : JSON.stringify(p.payload) }],
});

function voter(jurisdictions = ["US", "US-CA-CD50"]) {
  const seed = generateSeed({ algorithm: "ed25519" });
  const { publicKey, privateKey } = deriveKeypair(seed);
  const voterId = Buffer.from(publicKey.slice(2, 34), "hex").toString("hex").slice(0, 32).toLowerCase();
  return { voterId, publicKey, privateKey, jurisdictions };
}
const registration = (v: ReturnType<typeof voter>, ledgerIndex = 50) =>
  tx({ type: "AccountSet", account: REGISTRAR.address, ledgerIndex, memoType: MEMO_TYPES.voter, payload: { voterId: v.voterId, publicKey: v.publicKey, jurisdictions: v.jurisdictions } });
const definition = (account = POLL) => tx({ type: "AccountSet", account, ledgerIndex: 10, memoType: MEMO_TYPES.poll, payload: def });
function ballotTx(v: ReturnType<typeof voter>, choice: number, opts: Partial<LedgerTx> & { pollAccountSigned?: string; ballot?: Partial<Ballot> } = {}) {
  const ballot: Ballot = { pollId: "yes-no", choice, voterId: v.voterId, deadline: T0 + 600, nonce: "0123456789abcdef", ...opts.ballot };
  const signature = sign(utf8Hex(ballotMessage(ballot, opts.pollAccountSigned ?? POLL)), v.privateKey);
  return tx({ destination: POLL, ...opts, memoType: MEMO_TYPES.ballot, payload: { ballot, signature } });
}

describe("XRPL poll definitions", () => {
  it("enforces 2-5 distinct labeled options and a sane window", () => {
    assert.deepEqual(def.options, ["Yes", "No"]);
    const base = { pollId: "p-1", title: "T", jurisdiction: "US", opensAt: T0, closesAt: T0 + 1 };
    assert.doesNotThrow(() => validatePollDefinition({ ...base, options: ["a", "b", "c", "d", "e"] }));
    for (const options of [["only"], ["a", "b", "c", "d", "e", "f"], ["Yes", "yes"], ["", "b"], "Yes,No"]) {
      assert.throws(() => validatePollDefinition({ ...base, options }), ProtocolError, JSON.stringify(options));
    }
    assert.throws(() => validatePollDefinition({ ...base, options: ["a", "b"], closesAt: T0 }), ProtocolError);
    assert.throws(() => validatePollDefinition({ ...base, options: ["a", "b"], pollId: "Bad Id" }), ProtocolError);
  });
});

describe("XRPL indexer", () => {
  const a = voter(), b = voter(), c = voter(), outsider = voter(["US", "US-NY"]);
  const regTxs = [registration(a), registration(b), registration(c), registration(outsider)];
  const registry = buildRegistry(REGISTRAR.address, regTxs);

  it("counts one ballot per voter, first one wins, and is independent of input order", () => {
    const txs = [definition(), ballotTx(a, 0), ballotTx(b, 1), ballotTx(a, 1), ballotTx(c, 0)];
    const r1 = tallyPoll(POLL, txs, registry)!;
    const r2 = tallyPoll(POLL, [...txs].reverse(), registry)!;
    assert.deepEqual(r1.counts, [2, 1]);
    assert.deepEqual(r1, r2);
    assert.deepEqual(r1.ballots.map((x) => x.status), ["counted", "counted", "duplicate", "counted"]);
  });

  it("rejects bad signatures, foreign polls, unregistered, ineligible, late, expired and failed ballots", () => {
    const stranger = voter();
    const forged = ballotTx(a, 1);
    const memo = JSON.parse(forged.memos[0]!.data);
    memo.ballot.choice = 0; // relay tampers with the choice
    forged.memos[0]!.data = JSON.stringify(memo);
    const cases: Array<[LedgerTx, string]> = [
      [forged, "bad_signature"],
      [ballotTx(b, 0, { pollAccountSigned: OTHER_POLL }), "bad_signature"],
      [ballotTx(stranger, 0), "not_registered"],
      [ballotTx(outsider, 0), "not_eligible"],
      [ballotTx(b, 0, { closeTime: T0 + 3600 }), "outside_window"],
      [ballotTx(b, 0, { closeTime: T0 - 1 }), "outside_window"],
      [ballotTx(b, 0, { closeTime: T0 + 700 }), "expired"],
      [ballotTx(b, 1, { ballot: { choice: 2 } }), "bad_choice"],
      [ballotTx(b, 0, { ballot: { pollId: "other" } }), "wrong_poll"],
      [tx({ destination: POLL, memoType: MEMO_TYPES.ballot, payload: "{not json" }), "malformed"],
    ];
    for (const [t, status] of cases) {
      const r = tallyPoll(POLL, [definition(), t], registry)!;
      assert.equal(r.ballots[0]?.status, status, status);
      assert.deepEqual(r.counts, [0, 0]);
    }
    // Failed transactions and payments to other accounts are not ballots at all.
    const ignored = [ballotTx(b, 0, { result: "tecUNFUNDED_PAYMENT" }), ballotTx(b, 0, { destination: OTHER_POLL })];
    assert.equal(tallyPoll(POLL, [definition(), ...ignored], registry)!.ballots.length, 0);
  });

  it("requires the registration to be on the ledger before the ballot", () => {
    const late = voter();
    const reg = buildRegistry(REGISTRAR.address, [registration(late, 500)]);
    assert.equal(tallyPoll(POLL, [definition(), ballotTx(late, 0, { ledgerIndex: 400 })], reg)!.ballots[0]!.status, "not_registered");
  });

  it("only trusts the registrar and the poll account itself, first registration per key wins", () => {
    const fakeReg = tx({ type: "AccountSet", account: RELAY.address, memoType: MEMO_TYPES.voter, payload: { voterId: "f".repeat(32), publicKey: a.publicKey, jurisdictions: ["US"] } });
    const reuse = tx({ type: "AccountSet", account: REGISTRAR.address, memoType: MEMO_TYPES.voter, payload: { voterId: "e".repeat(32), publicKey: a.publicKey, jurisdictions: ["US"] } });
    const reg = buildRegistry(REGISTRAR.address, [...regTxs, fakeReg, reuse]);
    assert.equal(reg.byVoterId.size, 4);
    // A poll definition published by someone else is ignored.
    assert.equal(tallyPoll(POLL, [definition(RELAY.address)], registry), null);
  });
});

describe("XRPL demo relay pre-checks", () => {
  function setup() {
    const v = voter();
    const pollTxs: LedgerTx[] = [definition()];
    const regTxs = [registration(v)];
    const sent: unknown[] = [];
    const ledger: LedgerPort = {
      accountTxs: async (acct) => (acct === POLL ? pollTxs : regTxs),
      publish: async () => "REGHASH",
      sendBallot: async (_w, _to, payload) => {
        sent.push(payload);
        await new Promise((r) => setTimeout(r, 20));
        return "BALLOTHASH";
      },
    };
    const service = new DemoService(ledger, { network: "x", registrar: { address: REGISTRAR.address, seed: REGISTRAR.seed! }, relay: { address: RELAY.address, seed: RELAY.seed! }, polls: [{ pollId: "yes-no", address: POLL }] }, () => (T0 + 30) * 1000);
    const memo = (choice: number, extra: Partial<Ballot> = {}) => {
      const ballot: Ballot = { pollId: "yes-no", choice, voterId: v.voterId, deadline: T0 + 600, nonce: "0123456789abcdef", ...extra };
      return { ballot, signature: sign(utf8Hex(ballotMessage(ballot, POLL)), v.privateKey) };
    };
    return { service, sent, memo };
  }

  it("relays a valid ballot once and refuses concurrent and later copies", async () => {
    const { service, sent, memo } = setup();
    const results = await Promise.allSettled([service.relay(memo(0)), service.relay(memo(1))]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    await assert.rejects(service.relay(memo(0)), (e: unknown) => e instanceof DemoError && e.code === "already_voted");
    assert.equal(sent.length, 1);
  });

  it("refuses bad signatures, bad choices and stale or far deadlines without paying", async () => {
    const { service, sent, memo } = setup();
    const tampered = memo(0);
    tampered.ballot.choice = 1;
    await assert.rejects(service.relay(tampered), (e: unknown) => e instanceof DemoError && e.code === "bad_signature");
    await assert.rejects(service.relay(memo(4)), (e: unknown) => e instanceof DemoError && e.code === "bad_choice");
    await assert.rejects(service.relay(memo(0, { deadline: T0 })), (e: unknown) => e instanceof DemoError && e.code === "expired");
    await assert.rejects(service.relay(memo(0, { deadline: T0 + 7200 })), (e: unknown) => e instanceof DemoError && e.code === "deadline_too_far");
    await assert.rejects(service.relay({ nope: 1 }), (e: unknown) => e instanceof DemoError && e.code === "bad_request");
    assert.equal(sent.length, 0);
  });
});
