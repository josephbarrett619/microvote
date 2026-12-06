/**
 * WebAuthn origins the server accepts in clientDataJSON.origin.
 *
 * - Web and iOS: "https://<host>[:port]" where host is the RP ID or a subdomain of it.
 *   iOS native apps report "https://<rpId>" once the associated domain is set up.
 * - Android native apps: "android:apk-key-hash:<base64url SHA-256 of the signing cert, no padding>".
 * - Plain http is only allowed for localhost outside production.
 */
export class OriginConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OriginConfigError";
  }
}

const ANDROID_ORIGIN = /^android:apk-key-hash:[A-Za-z0-9_-]{43}$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function parseExpectedOrigins(list: string, rpId: string, production: boolean): string[] {
  const entries = list
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) throw new OriginConfigError("EXPECTED_ORIGINS must list at least one origin");

  const out: string[] = [];
  for (const entry of entries) {
    const origin = entry.startsWith("android:") ? parseAndroid(entry) : parseWeb(entry, rpId, production);
    if (!out.includes(origin)) out.push(origin);
  }
  return out;
}

function parseAndroid(entry: string): string {
  if (!ANDROID_ORIGIN.test(entry)) {
    throw new OriginConfigError(
      `"${entry}" is not a valid Android origin; expected android:apk-key-hash:<43-char base64url SHA-256 of the signing certificate>`,
    );
  }
  return entry;
}

function parseWeb(entry: string, rpId: string, production: boolean): string {
  let url: URL;
  try {
    url = new URL(entry);
  } catch {
    throw new OriginConfigError(`"${entry}" is not a valid origin URL`);
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new OriginConfigError(`"${entry}" must be a bare origin like https://example.com (no path, query or credentials)`);
  }
  if (entry.replace(/\/$/, "") !== url.origin) {
    // Catches case/default-port differences that would make clientDataJSON comparison fail silently.
    throw new OriginConfigError(`"${entry}" should be written exactly as ${url.origin}`);
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol === "http:") {
    if (!local) throw new OriginConfigError(`"${entry}" must use https`);
    if (production) throw new OriginConfigError(`"${entry}": http origins are not allowed in production`);
  } else if (url.protocol !== "https:") {
    throw new OriginConfigError(`"${entry}" must use https`);
  }
  const host = url.hostname.toLowerCase();
  const rp = rpId.toLowerCase();
  if (host !== rp && !host.endsWith(`.${rp}`)) {
    throw new OriginConfigError(`"${entry}" is not on the RP ID domain "${rpId}" (passkeys would never match it)`);
  }
  return url.origin;
}
