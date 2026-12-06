/**
 * The wallet-binding message format from server/src/core/registration.ts (walletChallenge).
 * The app refuses to sign anything else with the voting key, so a compromised or spoofed API
 * can't get the key to sign arbitrary text, and an unexpired challenge is required.
 */
const CHALLENGE = /^MicroVote wallet binding\nAccount: ([A-Za-z0-9_-]{1,64})\nNonce: [0-9a-f]{32}\nExpires: (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)$/;

export function assertWalletChallenge(message: string, accountId: string, now: number = Date.now()): void {
  const match = CHALLENGE.exec(message);
  if (!match) throw new Error("Unexpected wallet challenge from the server; not signing it.");
  if (match[1] !== accountId) throw new Error("This wallet challenge is for a different account; not signing it.");
  if (Date.parse(match[2]!) <= now) throw new Error("This wallet challenge has expired; try again.");
}
