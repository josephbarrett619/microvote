import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Mode } from "../src/core/ballot.js";
import { recount, tallyMatches } from "../src/core/tally.js";

const rules = { optionCount: 3, mode: Mode.Quadratic, creditsPerVoter: 100 };
const id = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

describe("recount", () => {
  it("rebuilds the tally from public ballots", () => {
    const result = recount(rules, [
      { voterId: id(1), wallet: "0xa", votes: [6, 8, 0] },
      { voterId: id(2), wallet: "0xb", votes: [3, 4, 5] },
    ]);
    assert.deepEqual(result, { tally: [9n, 12n, 5n], ballotCount: 2, rejected: [] });
  });

  it("flags a second ballot from the same voter ID, whatever its casing", () => {
    const voterId = `0x${"ab".repeat(32)}`;
    const result = recount(rules, [
      { voterId, wallet: "0xold", votes: [10, 0, 0] },
      { voterId: voterId.toUpperCase().replace("0X", "0x"), wallet: "0xnew", votes: [0, 10, 0] },
    ]);
    assert.deepEqual(result.tally, [10n, 0n, 0n]);
    assert.equal(result.ballotCount, 1);
    assert.deepEqual(result.rejected, [{ voterId, reason: "DuplicateVoter" }]);
  });

  it("flags ballots the contract would never have accepted", () => {
    const result = recount(rules, [{ voterId: id(3), wallet: "0xc", votes: [10, 1, 0] }]);
    assert.deepEqual(result.rejected, [{ voterId: id(3), reason: "OverBudget" }]);
    assert.deepEqual(result.tally, [0n, 0n, 0n]);
  });
});

describe("tallyMatches", () => {
  it("compares the on-chain tally with the recount", () => {
    assert.equal(tallyMatches([9n, 12n, 5n], [9n, 12n, 5n]), true);
    assert.equal(tallyMatches([9n, 12n, 5n], [9n, 12n, 6n]), false);
    assert.equal(tallyMatches([9n, 12n], [9n, 12n, 0n]), false);
  });
});
