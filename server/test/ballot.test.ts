import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkBallot, creditCost, Mode } from "../src/core/ballot.js";

const pick = { optionCount: 3, mode: Mode.OnePersonOneVote, creditsPerVoter: 0 };
const quad = { optionCount: 3, mode: Mode.Quadratic, creditsPerVoter: 100 };

describe("one person, one vote", () => {
  it("accepts exactly one pick", () => {
    assert.deepEqual(checkBallot(pick, [0, 1, 0]), { ok: true, totalVotes: 1, creditsSpent: 0 });
  });

  it("rejects zero, two or a weighted pick", () => {
    for (const votes of [[0, 0, 0], [1, 1, 0], [2, 0, 0]]) {
      const result = checkBallot(pick, votes);
      assert.equal(result.ok, false);
      assert.equal(!result.ok && result.error, "InvalidAllocation");
    }
  });

  it("rejects the wrong number of entries", () => {
    const result = checkBallot(pick, [1, 0]);
    assert.equal(!result.ok && result.error, "WrongOptionCount");
  });

  it("rejects values the contract's uint32 can't hold", () => {
    for (const bad of [-1, 0.5, 2 ** 32, Number.NaN]) {
      const result = checkBallot(pick, [bad, 0, 0]);
      assert.equal(!result.ok && result.error, "InvalidVoteValue", `value ${bad}`);
    }
  });
});

describe("quadratic", () => {
  it("accepts a ballot that spends the whole budget", () => {
    assert.deepEqual(checkBallot(quad, [6, 8, 0]), { ok: true, totalVotes: 14, creditsSpent: 100 });
  });

  it("rejects one credit over budget", () => {
    const result = checkBallot(quad, [10, 1, 0]);
    assert.equal(!result.ok && result.error, "OverBudget");
  });

  it("rejects an empty ballot", () => {
    const result = checkBallot(quad, [0, 0, 0]);
    assert.equal(!result.ok && result.error, "InvalidAllocation");
  });

  it("prices large allocations exactly", () => {
    const max = 2 ** 32 - 1;
    assert.equal(creditCost([max, max]), 2n * BigInt(max) ** 2n);
    const result = checkBallot({ ...quad, creditsPerVoter: 2 ** 32 - 1 }, [65_536, 0, 0]);
    assert.equal(!result.ok && result.error, "OverBudget");
  });
});
