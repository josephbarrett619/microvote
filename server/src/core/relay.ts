import { checkBallot, type PollRules } from "./ballot.js";

export interface PollInfo extends PollRules {
  jurisdiction: string;
  /** Unix seconds. */
  opensAt: number;
  /** Unix seconds. */
  closesAt: number;
}

export interface SignedBallot {
  pollId: bigint;
  votes: number[];
  voter: string;
  /** Unix seconds after which the signature is void. */
  deadline: number;
  signature: string;
}

export interface PollReader {
  getPoll(pollId: bigint): Promise<PollInfo | null>;
}

export interface BallotSignatureVerifier {
  verifyBallot(ballot: SignedBallot): Promise<boolean>;
}

/** Submits castVoteBySig, simulating first so a ballot the contract would reject costs no gas. */
export interface BallotSubmitter {
  submit(ballot: SignedBallot): Promise<string>;
}

export class RelayError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RelayError";
  }
}

export interface RelayDeps {
  polls: PollReader;
  signatures: BallotSignatureVerifier;
  submitter: BallotSubmitter;
  /** Longest signature lifetime accepted, which limits how long a leaked signed ballot stays usable. */
  maxDeadlineSeconds?: number;
  /**
   * How long a relayed ballot's (poll, voter) pair stays blocked after submission. The contract
   * rejects a second ballot anyway, but until the first one is mined the pre-flight simulation
   * still passes, so without this the relayer would pay gas for every duplicate.
   */
  submittedHoldMs?: number;
  now?: () => number;
}

/**
 * Pays gas for voters. Every check here is a cheap pre-flight; the contract re-checks all of
 * it, so a compromised relayer can delay ballots but never alter or invent them.
 */
export class RelayService {
  private readonly maxDeadlineSeconds: number;
  private readonly now: () => number;
  private readonly submittedHoldMs: number;
  /** "pollId:voter" -> time until which another ballot from that voter for that poll is refused. */
  private readonly busy = new Map<string, number>();

  constructor(private readonly deps: RelayDeps) {
    this.maxDeadlineSeconds = deps.maxDeadlineSeconds ?? 60 * 60;
    this.now = deps.now ?? Date.now;
    this.submittedHoldMs = deps.submittedHoldMs ?? 10 * 60 * 1000;
  }

  async relay(ballot: SignedBallot): Promise<{ txHash: string }> {
    const nowSeconds = Math.floor(this.now() / 1000);
    if (ballot.deadline < nowSeconds) {
      throw new RelayError("SignatureExpired", "this signed ballot has expired; sign it again");
    }
    if (ballot.deadline > nowSeconds + this.maxDeadlineSeconds) {
      throw new RelayError("DeadlineTooFar", `signatures may be valid for at most ${this.maxDeadlineSeconds} seconds`);
    }

    const poll = await this.deps.polls.getPoll(ballot.pollId);
    if (!poll) throw new RelayError("UnknownPoll", `there is no poll ${ballot.pollId}`);
    if (nowSeconds < poll.opensAt) throw new RelayError("PollNotOpen", "this poll hasn't opened yet");
    if (nowSeconds >= poll.closesAt) throw new RelayError("PollClosed", "this poll has closed");

    const check = checkBallot(poll, ballot.votes);
    if (!check.ok) throw new RelayError(check.error, check.detail);

    const key = `${ballot.pollId}:${ballot.voter.toLowerCase()}`;
    this.sweep();
    if ((this.busy.get(key) ?? 0) > this.now()) {
      throw new RelayError("AlreadySubmitted", "a ballot from this wallet for this poll is already being processed");
    }
    // Claim the slot before any await, so concurrent copies of one ballot can't all pass.
    this.busy.set(key, Number.MAX_SAFE_INTEGER);
    try {
      if (!(await this.deps.signatures.verifyBallot(ballot))) {
        throw new RelayError("InvalidSignature", "the signature doesn't match this ballot and voter");
      }
      const txHash = await this.deps.submitter.submit(ballot);
      this.busy.set(key, this.now() + this.submittedHoldMs);
      return { txHash };
    } catch (error) {
      this.busy.delete(key);
      throw error;
    }
  }

  private sweep() {
    if (this.busy.size < 1000) return;
    const now = this.now();
    for (const [key, until] of this.busy) if (until <= now) this.busy.delete(key);
  }
}
