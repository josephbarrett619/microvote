import { randomBytes } from "node:crypto";
import type { Store } from "./store.js";

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;

/** Opaque bearer tokens issued after a passkey login. */
export class SessionService {
  constructor(
    private readonly store: Store,
    private readonly ttlMs = DEFAULT_TTL_MS,
  ) {}

  async create(accountId: string): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await this.store.putSecret(`session:${token}`, accountId, this.ttlMs);
    return token;
  }

  /** The account a token belongs to, or undefined when it is unknown or expired. */
  async resolve(token: string): Promise<string | undefined> {
    return this.store.getSecret(`session:${token}`);
  }

  async end(token: string): Promise<void> {
    await this.store.takeSecret(`session:${token}`);
  }
}
