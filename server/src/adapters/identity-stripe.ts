import Stripe from "stripe";
import type { VerifiedIdentity } from "../core/identity.js";
import type { IdentityProvider, VerificationStart, VerifiedEvent } from "../core/identity-provider.js";

export interface StripeIdentityConfig {
  /**
   * A restricted key with "Identity Verification Results" and "Recent Detailed Verification
   * Results" set to Read. Sensitive fields (birth date, document number) need it.
   */
  key: string;
  webhookSecret: string;
  /** Delete the document and selfie images at Stripe once the duplicate keys are derived. */
  redactAfterUse: boolean;
}

/** Stripe Identity: document photo plus a matching live selfie, $1.50 per US verification. */
export class StripeIdentityProvider implements IdentityProvider {
  private readonly stripe: Stripe;

  constructor(private readonly config: StripeIdentityConfig) {
    this.stripe = new Stripe(config.key);
  }

  async start(accountId: string): Promise<VerificationStart> {
    const session = await this.stripe.identity.verificationSessions.create({
      type: "document",
      metadata: { accountId },
      options: {
        document: {
          allowed_types: ["driving_license", "passport", "id_card"],
          require_live_capture: true,
          require_matching_selfie: true,
        },
      },
    });
    return {
      sessionId: session.id,
      clientSecret: session.client_secret ?? undefined,
      url: session.url ?? undefined,
    };
  }

  async parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<VerifiedEvent | null> {
    const signature = headers["stripe-signature"];
    if (typeof signature !== "string") throw new Error("missing Stripe-Signature header");
    // Throws unless Stripe signed this exact body.
    const event = this.stripe.webhooks.constructEvent(rawBody, signature, this.config.webhookSecret);
    if (event.type !== "identity.verification_session.verified") return null;

    const sessionId = (event.data.object as { id: string }).id;
    const session = await this.stripe.identity.verificationSessions.retrieve(sessionId, {
      expand: [
        "verified_outputs",
        "verified_outputs.dob",
        "last_verification_report",
        "last_verification_report.document.number",
      ],
    });
    // Act on the session's current state, not just the event type: a later re-check may have changed it.
    if (session.status !== "verified") return null;
    const accountId = session.metadata?.accountId;
    if (!accountId) throw new Error(`verification session ${session.id} has no accountId`);
    return { accountId, sessionId: session.id, identity: toVerifiedIdentity(session) };
  }

  async redact(sessionId: string): Promise<void> {
    if (this.config.redactAfterUse) await this.stripe.identity.verificationSessions.redact(sessionId);
  }
}

function toVerifiedIdentity(session: Stripe.Identity.VerificationSession): VerifiedIdentity {
  const outputs = session.verified_outputs;
  const report = session.last_verification_report;
  if (!outputs || !report || typeof report === "string" || !report.document) {
    throw new Error("verification results were not expanded");
  }
  const document = report.document;
  const dob = outputs.dob;
  if (
    !document.number || !document.type || !document.issuing_country ||
    !outputs.first_name || !outputs.last_name ||
    !dob?.year || !dob.month || !dob.day
  ) {
    throw new Error("verification results are incomplete");
  }

  const address = outputs.address;
  return {
    documentType: document.type,
    issuingCountry: document.issuing_country,
    // US license numbers are only unique within the issuing state.
    issuingState: document.type === "driving_license" ? (document.address?.state ?? undefined) : undefined,
    documentNumber: document.number,
    firstName: outputs.first_name,
    lastName: outputs.last_name,
    dateOfBirth: { year: dob.year, month: dob.month, day: dob.day },
    address: address?.country
      ? {
          line1: address.line1 ?? undefined,
          line2: address.line2 ?? undefined,
          city: address.city ?? undefined,
          state: address.state ?? undefined,
          postalCode: address.postal_code ?? undefined,
          country: address.country,
        }
      : undefined,
  };
}
