import assert from "node:assert/strict";
import { test } from "node:test";
import { AbiCoder, getAddress, keccak256, toUtf8Bytes, Wallet } from "ethers";
import { checkBallot, pickOne } from "../src/lib/ballot";
import { ballotDigest, BALLOT_TYPES, ballotDomain } from "../src/lib/eip712";
import { checkBallot as serverCheck, Mode } from "../../server/src/core/ballot";
import { BALLOT_TYPES as SERVER_TYPES, ballotDomain as serverDomain } from "../../server/src/core/eip712";

const opov = { optionCount: 3, mode: Mode.OnePersonOneVote, creditsPerVoter: 0 };

test("one person, one vote: exactly one option, value 1", () => {
  assert.equal(checkBallot(opov, [0, 1, 0]).ok, true);
  assert.deepEqual(pickOne(3, 1), [0, 1, 0]);
  for (const bad of [[1, 1, 0], [2, 0, 0], [0, 0, 0], [1, 0], [0.5, 0.5, 0], [-1, 1, 1]]) assert.equal(checkBallot(opov, bad).ok, false, JSON.stringify(bad));
});

test("mobile accepts exactly what the server's one-person-one-vote rules accept", () => {
  const samples: number[][] = [[], [0], [1], [0, 0, 0], [0, 1, 0], [1, 0, 0], [0, 0, 1], [1, 1, 0], [2, 0, 0], [4294967295, 0, 0], [1.5, 0, 0], [-1, 0, 0], [1, 0], [0, 0, 0, 1]];
  for (const s of samples) {
    const server = serverCheck(opov, s);
    const mobile = checkBallot(opov, s);
    assert.equal(mobile.ok, server.ok, JSON.stringify(s));
    if (!mobile.ok && !server.ok) assert.equal(mobile.error, server.error, JSON.stringify(s));
  }
});

test("EIP-712 types and domain are identical to the server's", () => {
  const addr = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
  assert.deepEqual(BALLOT_TYPES, SERVER_TYPES);
  assert.deepEqual(ballotDomain(31337n, addr), serverDomain(31337n, addr));
});

test("ballot digest matches a hand-built Solidity-style EIP-712 hash (what PollManager.ballotDigest computes)", () => {
  const polls = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
  const voter = getAddress("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
  const msg = { pollId: 7n, votes: [3, 0, 4], voter, deadline: 1_900_000_000 };
  const abi = AbiCoder.defaultAbiCoder();
  const k = (s: string) => keccak256(toUtf8Bytes(s));
  const typehash = k("Ballot(uint256 pollId,uint32[] votes,address voter,uint256 deadline)");
  const votesHash = keccak256(abi.encode(msg.votes.map(() => "uint256"), msg.votes)); // = keccak(abi.encodePacked(uint32[]))
  const structHash = keccak256(abi.encode(["bytes32", "uint256", "bytes32", "address", "uint256"], [typehash, msg.pollId, votesHash, voter, msg.deadline]));
  const domainSep = keccak256(abi.encode(["bytes32", "bytes32", "bytes32", "uint256", "address"],
    [k("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"), k("MicroVote"), k("1"), 31337n, polls]));
  const expected = keccak256("0x1901" + domainSep.slice(2) + structHash.slice(2));
  assert.equal(ballotDigest(31337n, polls, msg), expected);
});

test("signTypedData with the mobile definitions recovers to the signer", async () => {
  const w = Wallet.createRandom();
  const polls = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
  const msg = { pollId: 1n, votes: [0, 1], voter: w.address, deadline: 1_900_000_000 };
  const sig = await w.signTypedData(ballotDomain(31337n, polls), BALLOT_TYPES, msg);
  const { verifyTypedData } = await import("ethers");
  assert.equal(verifyTypedData(ballotDomain(31337n, polls), BALLOT_TYPES, msg, sig), w.address);
});
