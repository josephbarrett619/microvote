import { randomBytes } from "node:crypto";
import { Wallet } from "xrpl";
import { buildRegistry, tallyPoll, type LedgerTx, type PollResult, type Registry } from "./indexer.js";
import { MEMO_TYPES, ProtocolError, explorer, validateBallotMemo, validateRegistration, verifyBallotSignature, type BallotMemo } from "./protocol.js";

export interface DemoState {
  network: string;
  registrar: { address: string; seed: string };
  relay: { address: string; seed: string };
  polls: Array<{ pollId: string; address: string; seed?: string }>;
}

/** What the server needs from the ledger; XrplLedger implements it, tests use a fake. */
export interface LedgerPort {
  accountTxs(account: string): Promise<LedgerTx[]>;
  publish(wallet: Wallet, memoType: string, payload: unknown): Promise<string>;
  sendBallot(relay: Wallet, pollAccount: string, payload: unknown): Promise<string>;
}

export class DemoError extends Error {
  constructor(readonly code: string, message: string, readonly status = 422) {
    super(message);
    this.name = "DemoError";
  }
}

export interface PollView {
  pollId: string;
  title: string;
  account: string;
  accountUrl: string;
  definitionTx: string;
  definitionUrl: string;
  jurisdiction: string;
  opensAt: number;
  closesAt: number;
  open: boolean;
  options: Array<{ index: number; label: string; count: number }>;
  totalCounted: number;
  ballots: Array<{ hash: string; url: string; voterId?: string; choice?: number; label?: string; status: string; closeTime: number }>;
}

const REFRESH_MS = 4_000;
const MAX_DEADLINE_S = 60 * 60;

export class DemoService {
  readonly registrar: Wallet;
  readonly relayWallet: Wallet;
  private cache = new Map<string, { at: number; txs: Promise<LedgerTx[]> }>();
  private submitted = new Set<string>();

  constructor(
    private readonly ledger: LedgerPort,
    readonly state: DemoState,
    private readonly now: () => number = Date.now,
  ) {
    this.registrar = Wallet.fromSeed(state.registrar.seed);
    this.relayWallet = Wallet.fromSeed(state.relay.seed);
  }

  private txs(account: string, fresh = false): Promise<LedgerTx[]> {
    const hit = this.cache.get(account);
    if (hit && !fresh && this.now() - hit.at < REFRESH_MS) return hit.txs;
    const txs = this.ledger.accountTxs(account);
    this.cache.set(account, { at: this.now(), txs });
    txs.catch(() => this.cache.delete(account));
    return txs;
  }

  async registry(fresh = false): Promise<Registry> {
    return buildRegistry(this.state.registrar.address, await this.txs(this.state.registrar.address, fresh));
  }

  private async result(address: string, fresh = false): Promise<PollResult | null> {
    const [registry, txs] = await Promise.all([this.registry(fresh), this.txs(address, fresh)]);
    return tallyPoll(address, txs, registry);
  }

  async listPolls(): Promise<PollView[]> {
    const views = await Promise.all(this.state.polls.map((p) => this.view(p.address)));
    return views.filter((v): v is PollView => v !== null);
  }

  async poll(pollId: string, fresh = false): Promise<PollView | null> {
    const entry = this.state.polls.find((p) => p.pollId === pollId);
    return entry ? this.view(entry.address, fresh) : null;
  }

  private async view(address: string, fresh = false): Promise<PollView | null> {
    const r = await this.result(address, fresh);
    if (!r) return null;
    const nowS = Math.floor(this.now() / 1000);
    return {
      pollId: r.poll.pollId,
      title: r.poll.title,
      account: address,
      accountUrl: explorer.account(address),
      definitionTx: r.definitionTx,
      definitionUrl: explorer.tx(r.definitionTx),
      jurisdiction: r.poll.jurisdiction,
      opensAt: r.poll.opensAt,
      closesAt: r.poll.closesAt,
      open: nowS >= r.poll.opensAt && nowS < r.poll.closesAt,
      options: r.poll.options.map((label, index) => ({ index, label, count: r.counts[index] ?? 0 })),
      totalCounted: r.totalCounted,
      ballots: r.ballots
        .slice()
        .reverse()
        .map((b) => ({
          hash: b.hash,
          url: explorer.tx(b.hash),
          voterId: b.voterId,
          choice: b.choice,
          label: b.choice !== undefined ? r.poll.options[b.choice] : undefined,
          status: b.status,
          closeTime: b.closeTime,
        })),
    };
  }

  /** Mock-verified voter: the registrar publishes voterId + device public key + jurisdictions. */
  async register(publicKey: string, jurisdictions: string[]): Promise<{ voterId: string; txHash: string; url: string }> {
    const voterId = randomBytes(16).toString("hex");
    let reg;
    try {
      reg = validateRegistration({ voterId, publicKey, jurisdictions });
    } catch (e) {
      throw new DemoError("bad_request", (e as Error).message, 400);
    }
    const registry = await this.registry(true);
    for (const r of registry.byVoterId.values()) {
      if (r.publicKey === publicKey) throw new DemoError("key_in_use", "this public key is already registered", 409);
    }
    const txHash = await this.ledger.publish(this.registrar, MEMO_TYPES.voter, reg);
    this.cache.delete(this.state.registrar.address);
    return { voterId, txHash, url: explorer.tx(txHash) };
  }

  /** Pre-checks everything the indexer will check, so the relay never pays for a ballot that won't count. */
  async relay(body: unknown): Promise<{ txHash: string; url: string }> {
    let memo: BallotMemo;
    try {
      memo = validateBallotMemo(body);
    } catch (e) {
      throw new DemoError("bad_request", e instanceof ProtocolError ? e.message : "malformed ballot", 400);
    }
    const { ballot } = memo;
    const entry = this.state.polls.find((p) => p.pollId === ballot.pollId);
    if (!entry) throw new DemoError("unknown_poll", "no such poll", 404);
    const key = `${ballot.pollId}:${ballot.voterId}`;
    if (this.submitted.has(key)) throw new DemoError("already_voted", "this voter has already voted in this poll");

    this.submitted.add(key); // claim before any await: concurrent copies are refused
    try {
      const nowS = Math.floor(this.now() / 1000);
      if (ballot.deadline <= nowS) throw new DemoError("expired", "this signed ballot has expired; sign again");
      if (ballot.deadline > nowS + MAX_DEADLINE_S) throw new DemoError("deadline_too_far", "deadline may be at most 1 hour ahead");

      const result = await this.result(entry.address, true);
      if (!result) throw new DemoError("unknown_poll", "poll definition not found on ledger", 404);
      const { poll } = result;
      if (nowS < poll.opensAt || nowS >= poll.closesAt) throw new DemoError("poll_closed", "this poll isn't open");
      if (ballot.choice >= poll.options.length) throw new DemoError("bad_choice", "no such option");
      const reg = (await this.registry()).byVoterId.get(ballot.voterId);
      if (!reg) throw new DemoError("not_registered", "voter not registered");
      if (!reg.jurisdictions.includes(poll.jurisdiction)) throw new DemoError("not_eligible", "this poll isn't for your jurisdiction");
      if (!verifyBallotSignature(memo, entry.address, reg.publicKey)) throw new DemoError("bad_signature", "signature doesn't match the registered key", 401);
      if (result.ballots.some((b) => b.status === "counted" && b.voterId === ballot.voterId)) {
        throw new DemoError("already_voted", "this voter has already voted in this poll");
      }
      const txHash = await this.ledger.sendBallot(this.relayWallet, entry.address, memo);
      this.cache.delete(entry.address);
      return { txHash, url: explorer.tx(txHash) };
    } catch (error) {
      // Keep the slot only if the voter really has voted; otherwise let them fix and retry.
      if (!(error instanceof DemoError && error.code === "already_voted")) this.submitted.delete(key);
      throw error;
    }
  }
}
