import { TypedDataEncoder } from "ethers";

/** Copied from server/src/core/eip712.ts. Must match BALLOT_TYPEHASH and EIP712("MicroVote","1"). */
export const BALLOT_TYPES: Record<string, Array<{ name: string; type: string }>> = {
  Ballot: [
    { name: "pollId", type: "uint256" },
    { name: "votes", type: "uint32[]" },
    { name: "voter", type: "address" },
    { name: "deadline", type: "uint256" },
  ],
};

export function ballotDomain(chainId: bigint, pollManagerAddress: string) {
  return { name: "MicroVote", version: "1", chainId, verifyingContract: pollManagerAddress };
}

export interface BallotMessage {
  pollId: bigint;
  votes: number[];
  voter: string;
  deadline: number;
}

export function ballotDigest(chainId: bigint, pollsAddress: string, message: BallotMessage): string {
  return TypedDataEncoder.hash(ballotDomain(chainId, pollsAddress), BALLOT_TYPES, message);
}
