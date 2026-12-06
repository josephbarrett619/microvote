import {
  Contract,
  JsonRpcProvider,
  NonceManager,
  TypedDataEncoder,
  Wallet,
  ZeroAddress,
  getAddress,
  hashMessage,
  id,
  recoverAddress,
} from "ethers";
import type { ChainConfig } from "../config.js";
import type { Mode } from "../core/ballot.js";
import { BALLOT_TYPES, ballotDomain } from "../core/eip712.js";
import type { VoterRegistrar, WalletSignatureVerifier } from "../core/registration.js";
import {
  RelayError,
  type BallotSignatureVerifier,
  type BallotSubmitter,
  type PollInfo,
  type PollReader,
  type SignedBallot,
} from "../core/relay.js";

// Human-readable ABI fragments, so the server needs no compiled artifacts.
// Each must match contracts/contracts/*.sol exactly.
const REGISTRY_ABI = [
  "function register(address wallet, bytes32 voterId, bytes32[] jurisdictions, uint64 expiresAt)",
  "function walletOf(bytes32 voterId) view returns (address)",
  "error WalletAlreadyUsed(address wallet)",
  "error VoterIdAlreadyUsed(bytes32 voterId)",
];

const POLLS_ABI = [
  "function castVoteBySig(uint256 pollId, uint32[] votes, address voter, uint256 deadline, bytes signature)",
  "function getPoll(uint256 pollId) view returns (tuple(bytes32 jurisdiction, uint64 opensAt, uint64 closesAt, uint32 creditsPerVoter, uint32 ballotCount, uint8 optionCount, uint8 mode, string metadataURI))",
  "function tallyOf(uint256 pollId) view returns (uint256[])",
  "error UnknownPoll(uint256 pollId)",
  "error PollNotOpen(uint256 pollId)",
  "error PollClosed(uint256 pollId)",
  "error NotEligible(address voter)",
  "error AlreadyVoted(uint256 pollId, bytes32 voterId)",
  "error WrongOptionCount(uint256 given, uint256 expected)",
  "error InvalidAllocation()",
  "error OverBudget(uint256 spent, uint256 budget)",
  "error SignatureExpired(uint256 deadline)",
  "error InvalidSignature(address voter)",
];

const ERC1271_ABI = ["function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)"];
const ERC1271_MAGIC_VALUE = "0x1626ba7e";

/** Everything the server does on chain, through ethers v6. */
export class EthersChain implements VoterRegistrar, PollReader, BallotSubmitter, BallotSignatureVerifier, WalletSignatureVerifier {
  private readonly provider: JsonRpcProvider;
  private readonly registry: Contract;
  private readonly polls: Contract;
  private readonly pollsAddress: string;
  private chainId?: bigint;
  private readonly maxRelayGas: bigint;

  constructor(config: ChainConfig, options: { maxRelayGas?: bigint } = {}) {
    this.maxRelayGas = options.maxRelayGas ?? 500_000n;
    this.provider = new JsonRpcProvider(config.rpcUrl);
    const registrar = new NonceManager(new Wallet(config.registrarKey, this.provider));
    const relayer = new NonceManager(new Wallet(config.relayerKey, this.provider));
    this.pollsAddress = getAddress(config.pollsAddress);
    this.registry = new Contract(getAddress(config.registryAddress), REGISTRY_ABI, registrar);
    this.polls = new Contract(this.pollsAddress, POLLS_ABI, relayer);
  }

  // ------------------------------------------------------------- registrar

  async register(input: { wallet: string; voterId: string; jurisdictions: string[]; expiresAt: number }): Promise<string | null> {
    const wallet = getAddress(input.wallet);
    const bound: string = await this.registry.getFunction("walletOf")(input.voterId);
    if (bound !== ZeroAddress) {
      if (bound === wallet) return null; // An earlier attempt already landed.
      throw new Error("this voter ID is already bound to a different wallet on chain");
    }
    const jurisdictionHashes = input.jurisdictions.map((code) => id(code));
    const tx = await this.registry.getFunction("register")(wallet, input.voterId, jurisdictionHashes, input.expiresAt);
    const receipt = await tx.wait();
    return receipt?.hash ?? tx.hash;
  }

  // ----------------------------------------------------------------- polls

  async getPoll(pollId: bigint): Promise<PollInfo | null> {
    try {
      const poll = await this.polls.getFunction("getPoll")(pollId);
      return {
        jurisdiction: poll.jurisdiction as string,
        opensAt: Number(poll.opensAt),
        closesAt: Number(poll.closesAt),
        creditsPerVoter: Number(poll.creditsPerVoter),
        optionCount: Number(poll.optionCount),
        mode: Number(poll.mode) as Mode,
      };
    } catch (error) {
      if (revertName(error) === "UnknownPoll") return null;
      throw error;
    }
  }

  async tallyOf(pollId: bigint): Promise<bigint[]> {
    const tally: bigint[] = await this.polls.getFunction("tallyOf")(pollId);
    return [...tally];
  }

  // --------------------------------------------------------------- relayer

  async submit(ballot: SignedBallot): Promise<string> {
    const castVoteBySig = this.polls.getFunction("castVoteBySig");
    const args = [ballot.pollId, ballot.votes, getAddress(ballot.voter), ballot.deadline, ballot.signature];
    try {
      // Simulate first: a ballot the contract would reject (already voted, not eligible)
      // fails here for free instead of burning gas on chain.
      await castVoteBySig.staticCall(...args);
    } catch (error) {
      const name = revertName(error);
      if (name) throw new RelayError(name, `the contract would reject this ballot (${name})`);
      throw error;
    }
    // A smart-wallet voter's ERC-1271 check runs on our gas. Cap it so one ballot can't drain the relayer.
    const estimate: bigint = await castVoteBySig.estimateGas(...args);
    if (estimate > this.maxRelayGas) {
      throw new RelayError("GasTooHigh", `this ballot needs ${estimate} gas; the relayer pays at most ${this.maxRelayGas}`);
    }
    const gasLimit = (estimate * 12n) / 10n > this.maxRelayGas ? this.maxRelayGas : (estimate * 12n) / 10n;
    const tx = await castVoteBySig(...args, { gasLimit });
    return tx.hash as string;
  }

  // ------------------------------------------------------------ signatures

  async verifyBallot(ballot: SignedBallot): Promise<boolean> {
    const domain = ballotDomain(await this.getChainId(), this.pollsAddress);
    const value = { pollId: ballot.pollId, votes: ballot.votes, voter: ballot.voter, deadline: ballot.deadline };
    return this.isValidSignature(ballot.voter, TypedDataEncoder.hash(domain, BALLOT_TYPES, value), ballot.signature);
  }

  async verifyWalletMessage(wallet: string, message: string, signature: string): Promise<boolean> {
    return this.isValidSignature(wallet, hashMessage(message), signature);
  }

  /**
   * Regular wallets are checked by recovering the signer locally. Contract wallets, such as
   * passkey smart wallets, answer ERC-1271. A smart wallet must be deployed before it can
   * bind; counterfactual (ERC-6492) signatures aren't handled yet.
   */
  private async isValidSignature(signer: string, digest: string, signature: string): Promise<boolean> {
    let address: string;
    try {
      address = getAddress(signer);
    } catch {
      return false;
    }
    const code = await this.provider.getCode(address);
    if (code === "0x") {
      try {
        return recoverAddress(digest, signature) === address;
      } catch {
        return false;
      }
    }
    try {
      const wallet = new Contract(address, ERC1271_ABI, this.provider);
      const result: string = await wallet.getFunction("isValidSignature")(digest, signature);
      return result.toLowerCase() === ERC1271_MAGIC_VALUE;
    } catch {
      return false;
    }
  }

  private async getChainId(): Promise<bigint> {
    if (this.chainId === undefined) {
      const network = await this.provider.getNetwork();
      this.chainId = BigInt(network.chainId);
    }
    return this.chainId;
  }
}

/** The custom error name from a reverted call, when the ABI above declares it. */
function revertName(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("revert" in error)) return undefined;
  const revert = (error as { revert?: { name?: unknown } | null }).revert;
  return revert && typeof revert.name === "string" ? revert.name : undefined;
}
