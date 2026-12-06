/**
 * Ballot rules, mirroring PollManager._checkAllocation in contracts/contracts/PollManager.sol.
 * The relayer uses them to reject bad ballots before paying gas; the indexer uses them to
 * recount results independently. Keep the two in sync.
 */

export const Mode = {
  OnePersonOneVote: 0,
  Quadratic: 1,
} as const;
export type Mode = (typeof Mode)[keyof typeof Mode];

export interface PollRules {
  optionCount: number;
  mode: Mode;
  creditsPerVoter: number;
}

export type BallotError = "WrongOptionCount" | "InvalidVoteValue" | "InvalidAllocation" | "OverBudget";

export type BallotCheck =
  | { ok: true; totalVotes: number; creditsSpent: number }
  | { ok: false; error: BallotError; detail: string };

const UINT32_MAX = 0xffff_ffff;

export function checkBallot(rules: PollRules, votes: readonly number[]): BallotCheck {
  if (votes.length !== rules.optionCount) {
    return fail("WrongOptionCount", `expected ${rules.optionCount} entries, got ${votes.length}`);
  }
  for (const v of votes) {
    if (!Number.isInteger(v) || v < 0 || v > UINT32_MAX) {
      return fail("InvalidVoteValue", `each entry must be a whole number from 0 to ${UINT32_MAX}`);
    }
  }

  const totalVotes = votes.reduce((sum, v) => sum + v, 0);

  if (rules.mode === Mode.OnePersonOneVote) {
    if (votes.some((v) => v > 1) || totalVotes !== 1) {
      return fail("InvalidAllocation", "pick exactly one option");
    }
    return { ok: true, totalVotes, creditsSpent: 0 };
  }

  if (totalVotes === 0) return fail("InvalidAllocation", "cast at least one vote");
  // BigInt keeps this exact: squares of uint32 values overflow Number's safe range.
  const spent = votes.reduce((sum, v) => sum + BigInt(v) * BigInt(v), 0n);
  if (spent > BigInt(rules.creditsPerVoter)) {
    return fail("OverBudget", `spent ${spent} credits; the budget is ${rules.creditsPerVoter}`);
  }
  return { ok: true, totalVotes, creditsSpent: Number(spent) };
}

/** Voice credits a quadratic allocation costs: the sum of each entry squared. */
export function creditCost(votes: readonly number[]): bigint {
  return votes.reduce((sum, v) => sum + BigInt(v) * BigInt(v), 0n);
}

function fail(error: BallotError, detail: string): BallotCheck {
  return { ok: false, error, detail };
}
