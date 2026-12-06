declare const __DEV__: boolean | undefined;
const isDev = typeof __DEV__ !== "undefined" ? __DEV__ : process.env.NODE_ENV !== "production";
const apiUrl = (process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:8787").replace(/\/+$/, "");

/** Release builds must talk to the API over https: session tokens and ballots travel in these requests. */
export function assertSecureApiUrl(url: string, dev: boolean): void {
  // A same-origin path ("/api") inherits the page's scheme: fine for the web demo behind https.
  if (!dev && !url.startsWith("https://") && !/^\/(?!\/)/.test(url)) throw new Error(`EXPO_PUBLIC_API_URL must be https in release builds, got ${url}`);
}
assertSecureApiUrl(apiUrl, isDev);

export const config = {
  apiUrl,
  chainId: BigInt(process.env.EXPO_PUBLIC_CHAIN_ID ?? "31337"),
  pollsAddress: process.env.EXPO_PUBLIC_POLLS_ADDRESS ?? "",
  defaultPollId: process.env.EXPO_PUBLIC_DEFAULT_POLL_ID ?? "1",
  /** The mock ID shortcut is compiled out of release builds regardless of env. */
  mockIdentity: isDev && process.env.EXPO_PUBLIC_MOCK_IDENTITY === "1",
  /** XRPL TESTNET demo: demo sign-in, mock ID check, ballots relayed to XRPL testnet. */
  demo: process.env.EXPO_PUBLIC_DEMO === "1",
};
