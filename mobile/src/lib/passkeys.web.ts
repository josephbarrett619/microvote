/** Web build: the native passkey module isn't available; demo mode uses a demo sign-in instead. */
export function passkeysSupported(): boolean {
  return false;
}
export async function createPasskey(_options: unknown): Promise<never> {
  throw new Error("Passkeys need the native app build.");
}
export async function getPasskey(_options: unknown): Promise<never> {
  throw new Error("Passkeys need the native app build.");
}
