/**
 * The EIP-712 ballot a voter signs for gasless voting.
 * Must match BALLOT_TYPEHASH and the EIP712("MicroVote", "1") domain in PollManager.sol.
 * The phone app imports the same definitions to build the signing request.
 */

export const BALLOT_TYPES: Record<string, Array<{ name: string; type: string }>> = {
  Ballot: [
    { name: "pollId", type: "uint256" },
    { name: "votes", type: "uint32[]" },
    { name: "voter", type: "address" },
    { name: "deadline", type: "uint256" },
  ],
};

export function ballotDomain(chainId: bigint, pollManagerAddress: string) {
  return {
    name: "MicroVote",
    version: "1",
    chainId,
    verifyingContract: pollManagerAddress,
  };
}
