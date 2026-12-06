/**
 * Storage interface plus an in-memory implementation for development and tests.
 * Production swaps in Postgres with UNIQUE constraints on document_key and wallet, so the
 * duplicate checks hold under concurrent requests exactly as MemoryStore enforces them here.
 */

export type AccountStatus = "new" | "verified" | "duplicate" | "manual_review" | "ineligible";

export interface PasskeyCredential {
  /** Base64url credential ID. */
  id: string;
  /** Base64url COSE public key. */
  publicKey: string;
  counter: number;
  transports?: string[];
}

export interface Account {
  id: string;
  username: string;
  credentials: PasskeyCredential[];
  status: AccountStatus;
  documentKey?: string;
  personKey?: string;
  jurisdictions?: string[];
  /** Random bytes32 hex, issued once and never regenerated. */
  voterId?: string;
  /** Lowercase address, reserved before the on-chain write. */
  wallet?: string;
  /** Set once the registry write succeeds. */
  registrationTx?: string;
  createdAt: string;
  verifiedAt?: string;
}

export class UniqueViolation extends Error {
  constructor(readonly field: "username" | "documentKey" | "wallet") {
    super(`another account already holds this ${field}`);
    this.name = "UniqueViolation";
  }
}

export interface Store {
  createAccount(username: string): Promise<Account>;
  getAccount(id: string): Promise<Account | undefined>;
  getAccountByUsername(username: string): Promise<Account | undefined>;
  /** Persists the account. Throws UniqueViolation if another account holds its documentKey or wallet. */
  saveAccount(account: Account): Promise<void>;
  findAccountByDocumentKey(key: string): Promise<Account | undefined>;
  /** The verified account with this person key, if any. */
  findVerifiedAccountByPersonKey(key: string): Promise<Account | undefined>;
  findAccountByWallet(wallet: string): Promise<Account | undefined>;

  /** Short-lived values: challenges, sessions. */
  putSecret(key: string, value: string, ttlMs: number): Promise<void>;
  getSecret(key: string): Promise<string | undefined>;
  /** Reads and deletes in one step, so a challenge can be used only once. */
  takeSecret(key: string): Promise<string | undefined>;
}

export class MemoryStore implements Store {
  private readonly accounts = new Map<string, Account>();
  private readonly secrets = new Map<string, { value: string; expiresAt: number }>();
  private nextId = 1;
  private lastSweep = 0;

  constructor(private readonly now: () => number = Date.now) {}

  async createAccount(username: string): Promise<Account> {
    if (await this.getAccountByUsername(username)) throw new UniqueViolation("username");
    const account: Account = {
      id: `acct_${this.nextId++}`,
      username,
      credentials: [],
      status: "new",
      createdAt: new Date(this.now()).toISOString(),
    };
    this.accounts.set(account.id, structuredClone(account));
    return account;
  }

  async getAccount(id: string) {
    return clone(this.accounts.get(id));
  }

  async getAccountByUsername(username: string) {
    const wanted = username.toLowerCase();
    return clone([...this.accounts.values()].find((a) => a.username.toLowerCase() === wanted));
  }

  async saveAccount(account: Account) {
    for (const other of this.accounts.values()) {
      if (other.id === account.id) continue;
      if (account.documentKey && other.documentKey === account.documentKey) throw new UniqueViolation("documentKey");
      if (account.wallet && other.wallet === account.wallet.toLowerCase()) throw new UniqueViolation("wallet");
    }
    const stored = structuredClone(account);
    if (stored.wallet) stored.wallet = stored.wallet.toLowerCase();
    this.accounts.set(account.id, stored);
  }

  async findAccountByDocumentKey(key: string) {
    return clone([...this.accounts.values()].find((a) => a.documentKey === key));
  }

  async findVerifiedAccountByPersonKey(key: string) {
    return clone([...this.accounts.values()].find((a) => a.personKey === key && a.status === "verified"));
  }

  async findAccountByWallet(wallet: string) {
    const wanted = wallet.toLowerCase();
    return clone([...this.accounts.values()].find((a) => a.wallet === wanted));
  }

  async putSecret(key: string, value: string, ttlMs: number) {
    const now = this.now();
    // Expired entries are otherwise only dropped when read; sweep so unused challenges can't pile up.
    if (this.secrets.size >= 1000 && now - this.lastSweep > 10_000) {
      this.lastSweep = now;
      for (const [k, entry] of this.secrets) if (entry.expiresAt <= now) this.secrets.delete(k);
    }
    this.secrets.set(key, { value, expiresAt: now + ttlMs });
  }

  async getSecret(key: string) {
    const entry = this.secrets.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.secrets.delete(key);
      return undefined;
    }
    return entry.value;
  }

  async takeSecret(key: string) {
    const value = await this.getSecret(key);
    this.secrets.delete(key);
    return value;
  }
}

function clone<T>(value: T | undefined): T | undefined {
  return value === undefined ? undefined : structuredClone(value);
}
