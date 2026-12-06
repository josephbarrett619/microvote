import type { VerifiedIdentity } from "./identity.js";

export interface VerificationStart {
  sessionId: string;
  /** For the vendor's in-app SDK (Stripe: VerificationSession.client_secret). */
  clientSecret?: string;
  /** For a hosted verification page. */
  url?: string;
}

export interface VerifiedEvent {
  accountId: string;
  sessionId: string;
  identity: VerifiedIdentity;
}

/** An ID verification vendor: document photo plus a live selfie, checked on their side. */
export interface IdentityProvider {
  start(accountId: string): Promise<VerificationStart>;
  /**
   * Authenticates and parses a vendor webhook. Returns null for events that need no action.
   * Throws when the webhook is not authentic.
   */
  parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<VerifiedEvent | null>;
  /** Asks the vendor to delete the session's images and data once we've derived what we need. */
  redact?(sessionId: string): Promise<void>;
}
