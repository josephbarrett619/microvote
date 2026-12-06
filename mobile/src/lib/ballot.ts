/**
 * Ballot rules for MicroVote: strictly one person, one vote. A ballot has one entry per option
 * and exactly one entry set to 1. Matches the one-person-one-vote branch of
 * server/src/core/ballot.ts (test/parity.test.ts checks this). The app never offers weighted voting.
 */
export interface PollRules {
  optionCount: number;
}

export type BallotError = "WrongOptionCount" | "InvalidVoteValue" | "InvalidAllocation";
export type BallotCheck = { ok: true } | { ok: false; error: BallotError; detail: string };

export function checkBallot(rules: PollRules, votes: readonly number[]): BallotCheck {
  if (votes.length !== rules.optionCount) return { ok: false, error: "WrongOptionCount", detail: `expected ${rules.optionCount} entries, got ${votes.length}` };
  if (!votes.every((v) => Number.isInteger(v) && v >= 0 && v <= 0xffff_ffff)) {
    return { ok: false, error: "InvalidVoteValue", detail: "each entry must be a whole number" };
  }
  if (votes.some((v) => v > 1) || votes.reduce((a, b) => a + b, 0) !== 1) return { ok: false, error: "InvalidAllocation", detail: "pick exactly one option" };
  return { ok: true };
}

/** The ballot array for picking option `index` of `optionCount`. */
export function pickOne(optionCount: number, index: number): number[] {
  return Array.from({ length: optionCount }, (_, i) => (i === index ? 1 : 0));
}
