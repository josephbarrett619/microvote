import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { Account, Store } from "../core/store.js";

type RegistrationResponse = Parameters<typeof verifyRegistrationResponse>[0]["response"];
type AuthenticationResponse = Parameters<typeof verifyAuthenticationResponse>[0]["response"];
type Transports = Parameters<typeof verifyAuthenticationResponse>[0]["credential"]["transports"];

export interface RelyingParty {
  /** Domain the passkeys are bound to, e.g. "microvote.app" (or "localhost" in development). */
  id: string;
  name: string;
  /**
   * Every origin a passkey response may come from: the web app ("https://microvote.app"),
   * iOS (also "https://<rpId>"), and Android ("android:apk-key-hash:<hash>"). See origins.ts.
   */
  origins: string[];
}

export type AuthErrorCode = "username_taken" | "unknown_user" | "challenge_missing" | "passkey_rejected";

export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/**
 * Passkey sign-up and sign-in. Face ID or a fingerprint unlocks the passkey on the phone;
 * the server only ever sees a public key and signatures, never biometric data.
 */
export class PasskeyService {
  constructor(
    private readonly store: Store,
    private readonly rp: RelyingParty,
  ) {}

  async registrationOptions(username: string) {
    const existing = await this.store.getAccountByUsername(username);
    if (existing && existing.credentials.length > 0) {
      throw new AuthError("username_taken", "that username is taken");
    }
    const options = await generateRegistrationOptions({
      rpName: this.rp.name,
      rpID: this.rp.id,
      userName: username,
      attestationType: "none",
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    });
    // Keyed by the challenge too, so someone requesting options for the same username can't
    // overwrite (and so invalidate) a sign-up already in progress.
    await this.store.putSecret(registrationKey(username, options.challenge), "1", CHALLENGE_TTL_MS);
    return options;
  }

  async verifyRegistration(username: string, response: RegistrationResponse): Promise<Account> {
    requireResponseShape(response);
    const expectedChallenge = challengeOf(response);
    if (!expectedChallenge || !(await this.store.takeSecret(registrationKey(username, expectedChallenge)))) {
      throw new AuthError("challenge_missing", "start sign-up again");
    }
    // Re-check at the finish line: a username that gained a passkey since the options call
    // must never receive a second, attacker-controlled credential.
    const existing = await this.store.getAccountByUsername(username);
    if (existing && existing.credentials.length > 0) {
      throw new AuthError("username_taken", "that username is taken");
    }

    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.rp.origins,
      expectedRPID: this.rp.id,
      requireUserVerification: true,
    });
    if (!verified || !registrationInfo) throw new AuthError("passkey_rejected", "the passkey could not be verified");

    const { credential } = registrationInfo;
    const account = existing ?? (await this.store.createAccount(username));
    account.credentials.push({
      id: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString("base64url"),
      counter: credential.counter,
      transports: credential.transports,
    });
    await this.store.saveAccount(account);
    return account;
  }

  async authenticationOptions(username: string) {
    const account = await this.store.getAccountByUsername(username);
    if (!account || account.credentials.length === 0) {
      throw new AuthError("unknown_user", "no account with that username");
    }
    const options = await generateAuthenticationOptions({
      rpID: this.rp.id,
      userVerification: "required",
      allowCredentials: account.credentials.map((c) => ({ id: c.id, transports: c.transports as Transports })),
    });
    await this.store.putSecret(authenticationKey(username, options.challenge), "1", CHALLENGE_TTL_MS);
    return options;
  }

  async verifyAuthentication(username: string, response: AuthenticationResponse): Promise<Account> {
    const account = await this.store.getAccountByUsername(username);
    if (!account) throw new AuthError("unknown_user", "no account with that username");
    requireResponseShape(response);
    const expectedChallenge = challengeOf(response);
    if (!expectedChallenge || !(await this.store.takeSecret(authenticationKey(username, expectedChallenge)))) {
      throw new AuthError("challenge_missing", "start sign-in again");
    }

    const stored = account.credentials.find((c) => c.id === response.id);
    if (!stored) throw new AuthError("passkey_rejected", "this passkey isn't registered to that account");

    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.rp.origins,
      expectedRPID: this.rp.id,
      requireUserVerification: true,
      credential: {
        id: stored.id,
        publicKey: new Uint8Array(Buffer.from(stored.publicKey, "base64url")),
        counter: stored.counter,
        transports: stored.transports as Transports,
      },
    });
    if (!verified || !authenticationInfo) throw new AuthError("passkey_rejected", "the passkey could not be verified");

    stored.counter = authenticationInfo.newCounter;
    await this.store.saveAccount(account);
    return account;
  }
}

const registrationKey = (username: string, challenge: string) =>
  `webauthn-registration:${username.toLowerCase()}:${challenge}`;
const authenticationKey = (username: string, challenge: string) =>
  `webauthn-authentication:${username.toLowerCase()}:${challenge}`;

/** Rejects bodies that aren't WebAuthn responses before they reach the verifier (400, not 500). */
function requireResponseShape(response: unknown): void {
  const r = response as { id?: unknown; response?: { clientDataJSON?: unknown } } | null;
  if (!r || typeof r !== "object" || typeof r.id !== "string" || typeof r.response?.clientDataJSON !== "string") {
    throw new AuthError("passkey_rejected", "missing or malformed passkey response");
  }
}

/**
 * The challenge the authenticator signed, read from clientDataJSON. It's only used to find the
 * matching one-time challenge we issued; the verifier then checks it against the signature.
 */
export function challengeOf(response: { response: { clientDataJSON: string } }): string | undefined {
  try {
    const data = JSON.parse(Buffer.from(response.response.clientDataJSON, "base64url").toString("utf8")) as { challenge?: unknown };
    return typeof data.challenge === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(data.challenge) ? data.challenge : undefined;
  } catch {
    return undefined;
  }
}
