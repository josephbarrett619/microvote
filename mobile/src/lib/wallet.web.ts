/** Web build: the biometric-gated Base wallet is native only. The XRPL demo uses demoKey.ts. */
import type { BallotMessage } from "./eip712";
export class BiometricError extends Error {}
const nativeOnly = () => Promise.reject(new Error("The voting key needs the native app build."));
export const biometricsAvailable = async () => false;
export const getWalletAddress = async (): Promise<string | null> => null;
export const ensureWallet = (): Promise<string> => nativeOnly();
export const signWalletChallenge = (_m: string, _a: string): Promise<{ address: string; signature: string }> => nativeOnly();
export const signBallot = (_m: BallotMessage): Promise<string> => nativeOnly();
export const deleteWallet = async () => {};
