import { deriveKeypair, generateSeed } from "ripple-keypairs";
import { kv } from "./kv";

/**
 * DEMO voting key (ed25519) for the XRPL testnet demo. Generated and kept on this device;
 * only the public key is sent to the server. Native: Keychain / Keystore (no biometric gate in
 * the demo). Web: localStorage (see kv.web.ts).
 */
const SEED = "microvote.demo.ed25519.v1";
const VOTER = "microvote.demo.voterId.v1";

export async function demoKeypair(create = false): Promise<{ publicKey: string; privateKey: string } | null> {
  let seed = await kv.get(SEED);
  if (!seed && create) {
    seed = generateSeed({ algorithm: "ed25519" });
    await kv.set(SEED, seed);
  }
  return seed ? deriveKeypair(seed) : null;
}

export const demoVoterId = {
  get: () => kv.get(VOTER),
  set: (id: string) => kv.set(VOTER, id),
};

export async function forgetDemoKey() {
  await kv.del(SEED);
  await kv.del(VOTER);
}
