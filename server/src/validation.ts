import type { SignedBallot } from "./core/relay.js";

/** A request the server refuses before doing any work. */
export class BadRequest extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadRequest";
  }
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HEX = /^0x(?:[0-9a-fA-F]{2})+$/;
const USERNAME = /^[A-Za-z0-9_.-]{3,32}$/;
/** Smart-wallet passkey signatures run to a few hundred bytes; this leaves headroom. */
const MAX_SIGNATURE_BYTES = 4096;
const MAX_OPTIONS = 16;

export function isAddress(value: unknown): value is string {
  return typeof value === "string" && ADDRESS.test(value);
}

export function isSignature(value: unknown): value is string {
  return typeof value === "string" && HEX.test(value) && value.length <= 2 + 2 * MAX_SIGNATURE_BYTES;
}

export function parseUsername(body: unknown): string {
  const username = field(body, "username");
  if (typeof username !== "string" || !USERNAME.test(username)) {
    throw new BadRequest("username must be 3-32 letters, digits, dots, dashes or underscores");
  }
  return username;
}

export function parsePollId(value: unknown): bigint {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return BigInt(value);
  if (typeof value === "string" && /^[1-9][0-9]{0,30}$/.test(value)) return BigInt(value);
  throw new BadRequest("poll id must be a positive whole number");
}

export function parseWalletBinding(body: unknown): { wallet: string; signature: string } {
  const wallet = field(body, "wallet");
  const signature = field(body, "signature");
  if (!isAddress(wallet)) throw new BadRequest("wallet must be a 0x address");
  if (!isSignature(signature)) throw new BadRequest("signature must be 0x hex");
  return { wallet, signature };
}

export function parseBallot(body: unknown): SignedBallot {
  const pollId = parsePollId(field(body, "pollId"));
  const votes = field(body, "votes");
  const voter = field(body, "voter");
  const deadline = field(body, "deadline");
  const signature = field(body, "signature");

  if (
    !Array.isArray(votes) ||
    votes.length === 0 ||
    votes.length > MAX_OPTIONS ||
    !votes.every((v) => typeof v === "number" && Number.isInteger(v) && v >= 0)
  ) {
    throw new BadRequest(`votes must be a list of 1 to ${MAX_OPTIONS} whole numbers`);
  }
  if (!isAddress(voter)) throw new BadRequest("voter must be a 0x address");
  if (typeof deadline !== "number" || !Number.isSafeInteger(deadline) || deadline <= 0) {
    throw new BadRequest("deadline must be a unix timestamp in seconds");
  }
  if (!isSignature(signature)) throw new BadRequest("signature must be 0x hex");

  return { pollId, votes: votes as number[], voter, deadline, signature };
}

function field(body: unknown, name: string): unknown {
  if (typeof body !== "object" || body === null) throw new BadRequest("expected a JSON object");
  return (body as Record<string, unknown>)[name];
}
