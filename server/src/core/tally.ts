import { checkBallot, type BallotError, type PollRules } from "./ballot.js";

/** One VoteCast event as the indexer reads it from the chain. */
export interface CastBallot {
  voterId: string;
  wallet: string;
  votes: readonly number[];
}

export interface Recount {
  tally: bigint[];
  ballotCount: number;
  /** Ballots the rules reject. Always empty for a healthy contract and an honest event feed. */
  rejected: { voterId: string; reason: BallotError | "DuplicateVoter" }[];
}

/**
 * Recomputes a poll's result from its public VoteCast events with the same rules the
 * contract enforces. Anyone can run this to check the on-chain tally.
 */
export function recount(rules: PollRules, ballots: Iterable<CastBallot>): Recount {
  const tally: bigint[] = Array.from({ length: rules.optionCount }, () => 0n);
  const seen = new Set<string>();
  const rejected: Recount["rejected"] = [];
  let ballotCount = 0;

  for (const ballot of ballots) {
    const voterId = ballot.voterId.toLowerCase();
    if (seen.has(voterId)) {
      rejected.push({ voterId, reason: "DuplicateVoter" });
      continue;
    }
    const check = checkBallot(rules, ballot.votes);
    if (!check.ok) {
      rejected.push({ voterId, reason: check.error });
      continue;
    }
    seen.add(voterId);
    ballotCount += 1;
    ballot.votes.forEach((v, i) => {
      tally[i] = (tally[i] ?? 0n) + BigInt(v);
    });
  }

  return { tally, ballotCount, rejected };
}

/** True when the contract's tally equals an independent recount. */
export function tallyMatches(onChain: readonly bigint[], recomputed: readonly bigint[]): boolean {
  return onChain.length === recomputed.length && onChain.every((v, i) => v === recomputed[i]);
}
