import { randomBytes } from "node:crypto";
import { ageOn, deriveIdentityKeys, type PostalAddress, type VerifiedIdentity } from "./identity.js";
import { jurisdictionCodes, type PlaceAssignment } from "./jurisdictions.js";
import { UniqueViolation, type Account, type Store } from "./store.js";

/** Resolves a verified address to districts (e.g. the US Census Geocoder in production). */
export interface DistrictLookup {
  lookup(address: PostalAddress): Promise<PlaceAssignment | null>;
}

/** Writes voters to the on-chain VoterRegistry. */
export interface VoterRegistrar {
  /**
   * Registers the voter and returns the transaction hash, or null if this exact
   * voterId-to-wallet binding is already on chain. Must be safe to retry.
   */
  register(input: { wallet: string; voterId: string; jurisdictions: string[]; expiresAt: number }): Promise<string | null>;
}

/** Checks that a wallet signed a plain-text message (regular or smart-contract wallet). */
export interface WalletSignatureVerifier {
  verifyWalletMessage(wallet: string, message: string, signature: string): Promise<boolean>;
}

export type VerificationOutcome =
  | { status: "verified"; jurisdictions: string[] }
  | { status: "duplicate" }
  | { status: "manual_review"; reason: "person_match" | "no_district" }
  | { status: "ineligible"; reason: "underage" | "no_address" | "unsupported_country" };

export type RegistrationErrorCode =
  | "not_found"
  | "not_verified"
  | "already_bound"
  | "wallet_in_use"
  | "challenge_missing"
  | "bad_signature";

export class RegistrationError extends Error {
  constructor(
    readonly code: RegistrationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RegistrationError";
  }
}

export interface RegistrationDeps {
  store: Store;
  hashSecret: Uint8Array;
  districts: DistrictLookup;
  registrar: VoterRegistrar;
  signatures: WalletSignatureVerifier;
  registrationYears?: number;
  minimumAge?: number;
  supportedCountries?: string[];
  now?: () => Date;
  newVoterId?: () => string;
}

const WALLET_CHALLENGE_TTL_MS = 10 * 60 * 1000;

export class RegistrationService {
  private readonly registrationYears: number;
  private readonly minimumAge: number;
  private readonly supportedCountries: Set<string>;
  private readonly now: () => Date;
  private readonly newVoterId: () => string;

  constructor(private readonly deps: RegistrationDeps) {
    this.registrationYears = deps.registrationYears ?? 2;
    this.minimumAge = deps.minimumAge ?? 18;
    this.supportedCountries = new Set((deps.supportedCountries ?? ["US"]).map((c) => c.toUpperCase()));
    this.now = deps.now ?? (() => new Date());
    this.newVoterId = deps.newVoterId ?? (() => `0x${randomBytes(32).toString("hex")}`);
  }

  /**
   * Handles a confirmed ID check. The raw identity is used here and then dropped: only the
   * keyed hashes and jurisdiction codes are stored. Safe to call again for a retried webhook.
   */
  async onIdentityVerified(accountId: string, identity: VerifiedIdentity): Promise<VerificationOutcome> {
    const account = await this.requireAccount(accountId);
    if (account.status === "verified") {
      return { status: "verified", jurisdictions: account.jurisdictions ?? [] };
    }

    // Ineligible people store nothing, so they can register once eligible.
    if (ageOn(identity.dateOfBirth, this.now()) < this.minimumAge) {
      return this.markIneligible(account, "underage");
    }
    const address = identity.address;
    if (!address) return this.markIneligible(account, "no_address");
    if (!this.supportedCountries.has(address.country.toUpperCase())) {
      return this.markIneligible(account, "unsupported_country");
    }

    const keys = deriveIdentityKeys(this.deps.hashSecret, identity);

    const documentOwner = await this.deps.store.findAccountByDocumentKey(keys.documentKey);
    if (documentOwner && documentOwner.id !== account.id) return this.markDuplicate(account);

    account.documentKey = keys.documentKey;
    account.personKey = keys.personKey;

    const personOwner = await this.deps.store.findVerifiedAccountByPersonKey(keys.personKey);
    if (personOwner && personOwner.id !== account.id) {
      return this.markForReview(account, "person_match");
    }

    const place = await this.deps.districts.lookup(address);
    if (!place) return this.markForReview(account, "no_district");

    const jurisdictions = jurisdictionCodes(place);
    account.status = "verified";
    account.jurisdictions = jurisdictions;
    account.verifiedAt = this.now().toISOString();
    try {
      await this.deps.store.saveAccount(account);
    } catch (error) {
      if (error instanceof UniqueViolation) return this.markDuplicate(account);
      throw error;
    }
    return { status: "verified", jurisdictions };
  }

  /** Issues a one-time message the voter signs to prove they control a wallet. */
  async walletChallenge(accountId: string): Promise<{ message: string; expiresAt: string }> {
    const account = await this.requireBindable(accountId);
    const nonce = randomBytes(16).toString("hex");
    const expiresAt = new Date(this.now().getTime() + WALLET_CHALLENGE_TTL_MS).toISOString();
    const message = [
      "MicroVote wallet binding",
      `Account: ${account.id}`,
      `Nonce: ${nonce}`,
      `Expires: ${expiresAt}`,
    ].join("\n");
    await this.deps.store.putSecret(walletChallengeKey(account.id), message, WALLET_CHALLENGE_TTL_MS);
    return { message, expiresAt };
  }

  /**
   * Binds a wallet and writes the voter to the registry. The voterId and wallet are
   * reserved before the chain write and never change, so a failed write can be retried
   * without ever creating a second on-chain identity for the same person.
   */
  async bindWallet(
    accountId: string,
    wallet: string,
    signature: string,
  ): Promise<{ voterId: string; txHash: string | null; expiresAt: number }> {
    const account = await this.requireBindable(accountId);
    const normalized = wallet.toLowerCase();
    if (account.wallet && account.wallet !== normalized) {
      throw new RegistrationError("already_bound", "finish binding the wallet you started with");
    }

    const message = await this.deps.store.takeSecret(walletChallengeKey(account.id));
    if (!message) throw new RegistrationError("challenge_missing", "request a new wallet challenge");
    if (!(await this.deps.signatures.verifyWalletMessage(wallet, message, signature))) {
      throw new RegistrationError("bad_signature", "the signature doesn't match this wallet");
    }

    const holder = await this.deps.store.findAccountByWallet(normalized);
    if (holder && holder.id !== account.id) {
      throw new RegistrationError("wallet_in_use", "this wallet belongs to another voter");
    }

    account.voterId ??= this.newVoterId();
    account.wallet = normalized;
    try {
      await this.deps.store.saveAccount(account);
    } catch (error) {
      if (error instanceof UniqueViolation) {
        throw new RegistrationError("wallet_in_use", "this wallet belongs to another voter");
      }
      throw error;
    }

    const expiresAt = Math.floor(addYears(this.now(), this.registrationYears).getTime() / 1000);
    const txHash = await this.deps.registrar.register({
      wallet,
      voterId: account.voterId,
      jurisdictions: account.jurisdictions ?? [],
      expiresAt,
    });
    account.registrationTx = txHash ?? "already-on-chain";
    await this.deps.store.saveAccount(account);
    return { voterId: account.voterId, txHash, expiresAt };
  }

  private async requireAccount(accountId: string): Promise<Account> {
    const account = await this.deps.store.getAccount(accountId);
    if (!account) throw new RegistrationError("not_found", "no such account");
    return account;
  }

  private async requireBindable(accountId: string): Promise<Account> {
    const account = await this.requireAccount(accountId);
    if (account.status !== "verified" || !account.jurisdictions) {
      throw new RegistrationError("not_verified", "verify your ID before binding a wallet");
    }
    if (account.registrationTx) {
      throw new RegistrationError("already_bound", "this account already has a registered wallet");
    }
    return account;
  }

  private async markIneligible(
    account: Account,
    reason: "underage" | "no_address" | "unsupported_country",
  ): Promise<VerificationOutcome> {
    account.status = "ineligible";
    await this.deps.store.saveAccount(account);
    return { status: "ineligible", reason };
  }

  private async markDuplicate(account: Account): Promise<VerificationOutcome> {
    account.status = "duplicate";
    delete account.documentKey;
    delete account.personKey;
    await this.deps.store.saveAccount(account);
    return { status: "duplicate" };
  }

  /** Keeps the keys, so the same document can't start a second registration during review. */
  private async markForReview(
    account: Account,
    reason: "person_match" | "no_district",
  ): Promise<VerificationOutcome> {
    account.status = "manual_review";
    try {
      await this.deps.store.saveAccount(account);
    } catch (error) {
      if (error instanceof UniqueViolation) return this.markDuplicate(account);
      throw error;
    }
    return { status: "manual_review", reason };
  }
}

function walletChallengeKey(accountId: string) {
  return `wallet-challenge:${accountId}`;
}

function addYears(date: Date, years: number): Date {
  const result = new Date(date.getTime());
  result.setUTCFullYear(result.getUTCFullYear() + years);
  return result;
}
