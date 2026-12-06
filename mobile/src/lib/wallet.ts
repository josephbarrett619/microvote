import "react-native-get-random-values";
import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import { Wallet } from "ethers";
import { ballotDomain, BALLOT_TYPES, type BallotMessage } from "./eip712";
import { config } from "./config";
import { assertWalletChallenge } from "./challenge";

/**
 * LIMITATION: the design calls for a passkey-secured smart wallet. This is an approximation:
 * a random secp256k1 key held in the OS keystore (Keychain / Android Keystore) with
 * requireAuthentication, plus an explicit biometric prompt before every signature.
 * It is NOT recoverable if the phone is lost, and is not an ERC-1271 smart wallet.
 */
const KEY = "microvote.wallet.pk.v1";
const ADDRESS_KEY = "microvote.wallet.address.v1";
/** Never synced to iCloud Keychain or migrated to a new device; deleted if the passcode is removed. */
const KEY_OPTIONS: SecureStore.SecureStoreOptions = {
  requireAuthentication: true,
  keychainAccessible: SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
};

export class BiometricError extends Error {}

export async function biometricsAvailable(): Promise<boolean> {
  return (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
}

async function requireBiometric(reason: string): Promise<void> {
  if (!(await biometricsAvailable())) throw new BiometricError("Set up Face ID, Touch ID or a fingerprint on this phone first.");
  const res = await LocalAuthentication.authenticateAsync({ promptMessage: reason, cancelLabel: "Cancel", disableDeviceFallback: false });
  if (!res.success) throw new BiometricError("Approval was cancelled.");
}

export async function getWalletAddress(): Promise<string | null> {
  return SecureStore.getItemAsync(ADDRESS_KEY);
}

/** Creates the key once. Reuses the existing one if present. */
export async function ensureWallet(): Promise<string> {
  const existing = await getWalletAddress();
  if (existing) return existing;
  await requireBiometric("Create your voting key");
  const wallet = Wallet.createRandom();
  await SecureStore.setItemAsync(KEY, wallet.privateKey, { ...KEY_OPTIONS, authenticationPrompt: "Create your voting key" });
  await SecureStore.setItemAsync(ADDRESS_KEY, wallet.address, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
  return wallet.address;
}

async function unlock(reason: string): Promise<Wallet> {
  await requireBiometric(reason);
  const pk = await SecureStore.getItemAsync(KEY, { ...KEY_OPTIONS, authenticationPrompt: reason });
  if (!pk) throw new BiometricError("No voting key on this phone. Create one first.");
  return new Wallet(pk);
}

/** EIP-191 personal_sign of the server's /wallet/challenge message. */
export async function signWalletChallenge(message: string, accountId: string): Promise<{ address: string; signature: string }> {
  // Only ever personal_sign the server's binding message for this account, never arbitrary text.
  assertWalletChallenge(message, accountId);
  const wallet = await unlock("Approve linking this voting key to your account");
  return { address: wallet.address, signature: await wallet.signMessage(message) };
}

/** EIP-712 ballot signature, after a biometric approval. */
export async function signBallot(msg: BallotMessage): Promise<string> {
  if (!config.pollsAddress) throw new Error("EXPO_PUBLIC_POLLS_ADDRESS is not set; the signing domain needs the PollManager address.");
  const wallet = await unlock("Approve and sign your ballot");
  if (wallet.address.toLowerCase() !== msg.voter.toLowerCase()) throw new Error("This phone's key is not the wallet bound to your account.");
  return wallet.signTypedData(ballotDomain(config.chainId, config.pollsAddress), BALLOT_TYPES, msg);
}

export async function deleteWallet(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY, KEY_OPTIONS);
  await SecureStore.deleteItemAsync(ADDRESS_KEY);
}
