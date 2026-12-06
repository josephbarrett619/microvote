import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Mode } from "../src/core/ballot.js";
import { RelayService, type PollInfo, type SignedBallot } from "../src/core/relay.js";

const NOW_MS = Date.parse("2026-10-16T12:00:00Z");
const NOW = NOW_MS / 1000;

const poll: PollInfo = {
  jurisdiction: "0x01",
  optionCount: 3,
  mode: Mode.OnePersonOneVote,
  creditsPerVoter: 0,
  opensAt: NOW - 3_600,
  closesAt: NOW + 86_400,
};

function setup(options: { poll?: PollInfo | null; signatureValid?: boolean } = {}) {
  const submitted: SignedBallot[] = [];
  const service = new RelayService({
    now: () => NOW_MS,
    polls: { getPoll: async () => (options.poll === undefined ? poll : options.poll) },
    signatures: { verifyBallot: async () => options.signatureValid ?? true },
    submitter: {
      submit: async (ballot) => {
        submitted.push(ballot);
        return "0xrelayed";
      },
    },
  });
  return { service, submitted };
}

const ballot = (overrides: Partial<SignedBallot> = {}): SignedBallot => ({
  pollId: 1n,
  votes: [0, 1, 0],
  voter: "0x00000000000000000000000000000000000000a1",
  deadline: NOW + 600,
  signature: "0xsig",
  ...overrides,
});

describe("RelayService", () => {
  it("submits a valid signed ballot", async () => {
    const { service, submitted } = setup();
    assert.deepEqual(await service.relay(ballot()), { txHash: "0xrelayed" });
    assert.equal(submitted.length, 1);
  });

  const rejections: Array<[string, Parameters<typeof setup>[0], Partial<SignedBallot>]> = [
    ["SignatureExpired", {}, { deadline: NOW - 1 }],
    ["DeadlineTooFar", {}, { deadline: NOW + 7_200 }],
    ["UnknownPoll", { poll: null }, {}],
    ["PollNotOpen", { poll: { ...poll, opensAt: NOW + 60 } }, {}],
    ["PollClosed", { poll: { ...poll, closesAt: NOW } }, {}],
    ["InvalidAllocation", {}, { votes: [1, 1, 0] }],
    ["WrongOptionCount", {}, { votes: [1, 0] }],
    ["InvalidSignature", { signatureValid: false }, {}],
  ];

  for (const [code, options, overrides] of rejections) {
    it(`refuses before paying gas: ${code}`, async () => {
      const { service, submitted } = setup(options);
      await assert.rejects(service.relay(ballot(overrides)), { code });
      assert.equal(submitted.length, 0);
    });
  }
});
