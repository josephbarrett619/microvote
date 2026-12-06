/**
 * MicroVote-on-XRPL demo protocol (testnet). Strictly one person, one vote.
 *
 * Everything lives in memos on ordinary XRPL transactions:
 *  - Poll definition: an AccountSet sent BY the poll account, memo type POLL.
 *  - Voter registration: an AccountSet sent BY the registrar account, memo type VOTER.
 *  - Ballot: a 1-drop Payment TO the poll account (sent by the relay, so voters need no XRP),
 *    memo type BALLOT carrying the ballot and the voter's own signature over it.
 *
 * The mobile app keeps a byte-identical copy of the ballot message format (mobile/src/lib/xrplBallot.ts);
 * a mobile test checks parity.
 */
import { verify as verifySignature } from "ripple-keypairs";

export const NETWORK = "xrpl-testnet";
export const MEMO_TYPES = {
  poll: "microvote/poll/v1",
  voter: "microvote/voter/v1",
  ballot: "microvote/ballot/v1",
} as const;

export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 5;
export const MAX_LABEL = 60;
export const MAX_TITLE = 140;

const POLL_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
const VOTER_ID = /^[0-9a-f]{32}$/;
const NONCE = /^[0-9a-f]{16,32}$/;
const JURISDICTION = /^[A-Z]{2}(?:-[A-Z0-9-]{1,40})?$/;
/** ed25519 ("ED" + 32 bytes) or compressed secp256k1 (02/03 + 32 bytes), as ripple-keypairs emits them. */
const PUBLIC_KEY = /^(?:ED[0-9A-F]{64}|0[23][0-9A-F]{64})$/;
const SIGNATURE = /^[0-9A-F]{128,146}$/;

export interface PollDefinition {
  pollId: string;
  title: string;
  /** 2 to 5 labels; a ballot's `choice` is an index into this list. */
  options: string[];
  /** Voters registered in this jurisdiction may vote, e.g. "US-CA-CD50". */
  jurisdiction: string;
  /** Unix seconds; the ballot transaction's ledger close time must fall in [opensAt, closesAt). */
  opensAt: number;
  closesAt: number;
}

export interface VoterRegistration {
  voterId: string;
  publicKey: string;
  jurisdictions: string[];
}

export interface Ballot {
  pollId: string;
  choice: number;
  voterId: string;
  /** Unix seconds; the ballot must be in a ledger that closed at or before this. */
  deadline: number;
  nonce: string;
}

export interface BallotMemo {
  ballot: Ballot;
  /** Voter's signature (hex) over ballotMessage(ballot, pollAccount). */
  signature: string;
}

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isUnix = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x > 0;

export function validatePollDefinition(x: unknown): PollDefinition {
  if (!isObject(x)) throw new ProtocolError("poll must be an object");
  const { pollId, title, options, jurisdiction, opensAt, closesAt } = x;
  if (typeof pollId !== "string" || !POLL_ID.test(pollId)) throw new ProtocolError("pollId must be 2-40 lowercase letters, digits or dashes");
  if (typeof title !== "string" || title.trim().length === 0 || title.length > MAX_TITLE) throw new ProtocolError(`title must be 1-${MAX_TITLE} characters`);
  if (!Array.isArray(options) || options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) {
    throw new ProtocolError(`a poll needs ${MIN_OPTIONS} to ${MAX_OPTIONS} options`);
  }
  for (const o of options) {
    if (typeof o !== "string" || o.trim().length === 0 || o.length > MAX_LABEL) throw new ProtocolError(`option labels must be 1-${MAX_LABEL} characters`);
  }
  if (new Set(options.map((o: string) => o.trim().toLowerCase())).size !== options.length) throw new ProtocolError("option labels must be distinct");
  if (typeof jurisdiction !== "string" || !JURISDICTION.test(jurisdiction)) throw new ProtocolError("jurisdiction must look like US or US-CA-CD50");
  if (!isUnix(opensAt) || !isUnix(closesAt) || closesAt <= opensAt) throw new ProtocolError("closesAt must be after opensAt (unix seconds)");
  return { pollId, title, options: options as string[], jurisdiction, opensAt, closesAt };
}

/** The standard Yes/No template. */
export function yesNoPoll(input: Omit<PollDefinition, "options">): PollDefinition {
  return validatePollDefinition({ ...input, options: ["Yes", "No"] });
}

export function validateRegistration(x: unknown): VoterRegistration {
  if (!isObject(x)) throw new ProtocolError("registration must be an object");
  const { voterId, publicKey, jurisdictions } = x;
  if (typeof voterId !== "string" || !VOTER_ID.test(voterId)) throw new ProtocolError("voterId must be 32 lowercase hex characters");
  if (typeof publicKey !== "string" || !PUBLIC_KEY.test(publicKey)) throw new ProtocolError("publicKey must be an ed25519 or secp256k1 public key (uppercase hex)");
  if (!Array.isArray(jurisdictions) || jurisdictions.length === 0 || jurisdictions.length > 16 || !jurisdictions.every((j) => typeof j === "string" && JURISDICTION.test(j))) {
    throw new ProtocolError("jurisdictions must be 1-16 codes");
  }
  return { voterId, publicKey, jurisdictions: jurisdictions as string[] };
}

export function validateBallotMemo(x: unknown): BallotMemo {
  if (!isObject(x) || !isObject(x.ballot)) throw new ProtocolError("ballot memo must be {ballot, signature}");
  const { pollId, choice, voterId, deadline, nonce } = x.ballot;
  if (typeof pollId !== "string" || !POLL_ID.test(pollId)) throw new ProtocolError("bad pollId");
  if (typeof choice !== "number" || !Number.isInteger(choice) || choice < 0 || choice >= MAX_OPTIONS) throw new ProtocolError("bad choice");
  if (typeof voterId !== "string" || !VOTER_ID.test(voterId)) throw new ProtocolError("bad voterId");
  if (!isUnix(deadline)) throw new ProtocolError("bad deadline");
  if (typeof nonce !== "string" || !NONCE.test(nonce)) throw new ProtocolError("bad nonce");
  if (typeof x.signature !== "string" || !SIGNATURE.test(x.signature)) throw new ProtocolError("bad signature encoding");
  return { ballot: { pollId, choice, voterId, deadline, nonce }, signature: x.signature };
}

/**
 * The exact text a voter signs. Fixed field order; bound to the network and the poll account,
 * so a signature can't be replayed on mainnet or against a look-alike poll.
 */
export function ballotMessage(ballot: Ballot, pollAccount: string): string {
  return `MicroVote ballot v1\n${JSON.stringify([NETWORK, pollAccount, ballot.pollId, ballot.choice, ballot.voterId, ballot.deadline, ballot.nonce])}`;
}

export function utf8Hex(text: string): string {
  return Buffer.from(text, "utf8").toString("hex").toUpperCase();
}

export function verifyBallotSignature(memo: BallotMemo, pollAccount: string, publicKey: string): boolean {
  try {
    return verifySignature(utf8Hex(ballotMessage(memo.ballot, pollAccount)), memo.signature, publicKey);
  } catch {
    return false;
  }
}

export const explorer = {
  tx: (hash: string) => `https://testnet.xrpl.org/transactions/${hash}`,
  account: (address: string) => `https://testnet.xrpl.org/accounts/${address}`,
};
