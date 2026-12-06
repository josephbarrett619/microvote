import type { IdentityProvider, VerificationStart, VerifiedEvent } from "../core/identity-provider.js";

/**
 * Development stand-in for the ID vendor: the "webhook" body simply states who you are.
 * Anyone can claim any identity, so loadConfig refuses it in production.
 */
export class MockIdentityProvider implements IdentityProvider {
  async start(accountId: string): Promise<VerificationStart> {
    return { sessionId: `mock_${accountId}` };
  }

  async parseWebhook(rawBody: Buffer): Promise<VerifiedEvent | null> {
    const event = JSON.parse(rawBody.toString("utf8")) as Partial<VerifiedEvent>;
    if (!event.accountId || !event.identity) {
      throw new Error("mock webhook body needs accountId and identity");
    }
    return { accountId: event.accountId, sessionId: event.sessionId ?? `mock_${event.accountId}`, identity: event.identity };
  }
}
