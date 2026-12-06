/**
 * Deterministic tally for one XRPL poll. Pure: same transactions in, same result out, in any
 * input order. Anyone can re-run it against the public ledger to check the server.
 */
import {
  MEMO_TYPES,
  ProtocolError,
  validateBallotMemo,
  validatePollDefinition,
  validateRegistration,
  verifyBallotSignature,
  type Ballot,
  type PollDefinition,
  type VoterRegistration,
} from "./protocol.js";

/** A validated ledger transaction, normalized from xrpl.js account_tx output. */
export interface LedgerTx {
  hash: string;
  ledgerIndex: number;
  /** Position inside its ledger (meta.TransactionIndex): breaks ties within one ledger. */
  txIndex: number;
  /** Ledger close time, unix seconds. */
  closeTime: number;
  type: string;
  account: string;
  destination?: string;
  result: string;
  memos: Array<{ type: string; data: string }>;
}

export type BallotStatus =
  | "counted"
  | "duplicate"
  | "malformed"
  | "wrong_poll"
  | "bad_choice"
  | "not_registered"
  | "not_eligible"
  | "outside_window"
  | "expired"
  | "bad_signature";

export interface IndexedBallot {
  hash: string;
  ledgerIndex: number;
  closeTime: number;
  status: BallotStatus;
  voterId?: string;
  choice?: number;
}

export interface Registry {
  byVoterId: Map<string, VoterRegistration & { ledgerIndex: number; txIndex: number; hash: string }>;
}

export interface PollResult {
  poll: PollDefinition;
  definitionTx: string;
  counts: number[];
  totalCounted: number;
  ballots: IndexedBallot[];
}

const order = (a: LedgerTx, b: LedgerTx) => a.ledgerIndex - b.ledgerIndex || a.txIndex - b.txIndex || (a.hash < b.hash ? -1 : 1);

function memoJson(tx: LedgerTx, type: string): unknown | undefined {
  const memo = tx.memos.find((m) => m.type === type);
  if (!memo) return undefined;
  try {
    return JSON.parse(memo.data);
  } catch {
    return null; // present but not JSON
  }
}

/** Registrations published by the registrar. First registration of a voterId (and of a public key) wins. */
export function buildRegistry(registrar: string, txs: LedgerTx[]): Registry {
  const byVoterId: Registry["byVoterId"] = new Map();
  const usedKeys = new Set<string>();
  for (const tx of [...txs].sort(order)) {
    if (tx.account !== registrar || tx.result !== "tesSUCCESS") continue;
    const raw = memoJson(tx, MEMO_TYPES.voter);
    if (raw === undefined) continue;
    let reg: VoterRegistration;
    try {
      reg = validateRegistration(raw);
    } catch {
      continue;
    }
    if (byVoterId.has(reg.voterId) || usedKeys.has(reg.publicKey)) continue;
    usedKeys.add(reg.publicKey);
    byVoterId.set(reg.voterId, { ...reg, ledgerIndex: tx.ledgerIndex, txIndex: tx.txIndex, hash: tx.hash });
  }
  return { byVoterId };
}

/** The poll definition: the earliest valid POLL memo sent by the poll account itself. */
export function findPollDefinition(pollAccount: string, txs: LedgerTx[]): { poll: PollDefinition; hash: string } | null {
  for (const tx of [...txs].sort(order)) {
    if (tx.account !== pollAccount || tx.result !== "tesSUCCESS") continue;
    const raw = memoJson(tx, MEMO_TYPES.poll);
    if (raw === undefined) continue;
    try {
      return { poll: validatePollDefinition(raw), hash: tx.hash };
    } catch (error) {
      if (error instanceof ProtocolError) continue;
      throw error;
    }
  }
  return null;
}

export function tallyPoll(pollAccount: string, pollTxs: LedgerTx[], registry: Registry): PollResult | null {
  const def = findPollDefinition(pollAccount, pollTxs);
  if (!def) return null;
  const { poll } = def;
  const counts = poll.options.map(() => 0);
  const voted = new Set<string>();
  const ballots: IndexedBallot[] = [];

  for (const tx of [...pollTxs].sort(order)) {
    if (tx.type !== "Payment" || tx.destination !== pollAccount || tx.result !== "tesSUCCESS") continue;
    const raw = memoJson(tx, MEMO_TYPES.ballot);
    if (raw === undefined) continue;
    const entry: IndexedBallot = { hash: tx.hash, ledgerIndex: tx.ledgerIndex, closeTime: tx.closeTime, status: "malformed" };
    ballots.push(entry);

    let memo;
    try {
      memo = validateBallotMemo(raw);
    } catch {
      continue;
    }
    const b: Ballot = memo.ballot;
    entry.voterId = b.voterId;
    entry.choice = b.choice;
    entry.status = check(tx, b);
    if (entry.status !== "counted") continue;
    const reg = registry.byVoterId.get(b.voterId)!;
    if (!verifyBallotSignature(memo, pollAccount, reg.publicKey)) {
      entry.status = "bad_signature";
      continue;
    }
    if (voted.has(b.voterId)) {
      entry.status = "duplicate";
      continue;
    }
    voted.add(b.voterId);
    counts[b.choice]! += 1;
  }

  function check(tx: LedgerTx, b: Ballot): BallotStatus {
    if (b.pollId !== poll.pollId) return "wrong_poll";
    if (b.choice >= poll.options.length) return "bad_choice";
    const reg = registry.byVoterId.get(b.voterId);
    // The registration must be on the ledger no later than the ballot.
    if (!reg || reg.ledgerIndex > tx.ledgerIndex) return "not_registered";
    if (!reg.jurisdictions.includes(poll.jurisdiction)) return "not_eligible";
    if (tx.closeTime < poll.opensAt || tx.closeTime >= poll.closesAt) return "outside_window";
    if (tx.closeTime > b.deadline) return "expired";
    return "counted";
  }

  return { poll, definitionTx: def.hash, counts, totalCounted: voted.size, ballots };
}
