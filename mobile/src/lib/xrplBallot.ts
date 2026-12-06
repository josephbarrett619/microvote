/**
 * Copy of the ballot format in server/src/xrpl/protocol.ts (test/xrpl.test.ts checks parity).
 * The voter's key signs this exact text; the poll account and network are part of it.
 */
import { sign } from "ripple-keypairs";

export const NETWORK = "xrpl-testnet";

export interface XrplBallot {
  pollId: string;
  choice: number;
  voterId: string;
  deadline: number;
  nonce: string;
}

export function ballotMessage(ballot: XrplBallot, pollAccount: string): string {
  return `MicroVote ballot v1\n${JSON.stringify([NETWORK, pollAccount, ballot.pollId, ballot.choice, ballot.voterId, ballot.deadline, ballot.nonce])}`;
}

export function utf8Hex(text: string): string {
  return Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function randomNonce(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function signXrplBallot(ballot: XrplBallot, pollAccount: string, privateKey: string): { ballot: XrplBallot; signature: string } {
  return { ballot, signature: sign(utf8Hex(ballotMessage(ballot, pollAccount)), privateKey) };
}
