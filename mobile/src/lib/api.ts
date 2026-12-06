import { config } from "./config";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

/** WebAuthn JSON as produced by @simplewebauthn/server and consumed by it again. */
export interface RegistrationOptions {
  challenge: string;
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: Array<{ type: "public-key"; alg: number }>;
  timeout?: number;
  excludeCredentials?: Array<{ id: string; type: "public-key"; transports?: string[] }>;
  authenticatorSelection?: {
    authenticatorAttachment?: "platform" | "cross-platform";
    residentKey?: "discouraged" | "preferred" | "required";
    userVerification?: "discouraged" | "preferred" | "required";
  };
  attestation?: "none" | "indirect" | "direct" | "enterprise";
}
export interface AuthenticationOptions {
  challenge: string;
  rpId?: string;
  timeout?: number;
  allowCredentials?: Array<{ id: string; type: "public-key"; transports?: string[] }>;
  userVerification?: "discouraged" | "preferred" | "required";
}

export interface SessionResponse { token: string; accountId: string }

export type AccountStatus = "new" | "verified" | "duplicate" | "manual_review" | "ineligible";
export interface Me {
  id: string;
  username: string;
  status: AccountStatus;
  jurisdictions: string[];
  wallet: string | null;
  voterId: string | null;
  registered: boolean;
}
export interface IdentityStart { sessionId: string; clientSecret?: string; url?: string }
export interface WalletChallenge { message: string; expiresAt: string }
export interface BindResult { voterId: string; txHash: string | null; expiresAt: number }

/** Shape of GET /polls/:id. Numbers are unix seconds; tally entries are decimal strings. */
export interface PollView {
  id: string;
  jurisdiction: string;
  opensAt: number;
  closesAt: number;
  creditsPerVoter: number;
  optionCount: number;
  /** 0 = one person, one vote. The Base contract also knows a weighted mode the app doesn't offer. */
  mode: number;
  tally: string[];
}

export interface RelayRequest {
  pollId: number | string;
  votes: number[];
  voter: string;
  deadline: number;
  signature: string;
}

export class ApiClient {
  constructor(private readonly baseUrl: string = config.apiUrl, private readonly getToken: () => string | null = () => null, private readonly fetchImpl: typeof fetch = fetch) {}

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown, auth = false): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth) {
      const token = this.getToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    }
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new ApiError(0, "network", `Can't reach the server at ${this.baseUrl}`);
    }
    const text = await res.text();
    let json: any = undefined;
    try { json = text ? JSON.parse(text) : undefined; } catch { /* non-JSON error page */ }
    if (!res.ok) throw new ApiError(res.status, json?.error ?? "http_error", json?.message ?? json?.error ?? `HTTP ${res.status}`);
    return json as T;
  }

  health() { return this.request<{ ok: boolean }>("GET", "/health"); }
  registerOptions(username: string) { return this.request<RegistrationOptions>("POST", "/auth/register/options", { username }); }
  registerVerify(username: string, response: unknown) { return this.request<SessionResponse>("POST", "/auth/register/verify", { username, response }); }
  loginOptions(username: string) { return this.request<AuthenticationOptions>("POST", "/auth/login/options", { username }); }
  loginVerify(username: string, response: unknown) { return this.request<SessionResponse>("POST", "/auth/login/verify", { username, response }); }
  logout() { return this.request<{ ok: boolean }>("POST", "/auth/logout", {}, true); }
  me() { return this.request<Me>("GET", "/me", undefined, true); }
  identityStart() { return this.request<IdentityStart>("POST", "/identity/start", {}, true); }
  walletChallenge() { return this.request<WalletChallenge>("POST", "/wallet/challenge", {}, true); }
  walletBind(wallet: string, signature: string) { return this.request<BindResult>("POST", "/wallet/bind", { wallet, signature }, true); }
  relayVote(req: RelayRequest) { return this.request<{ txHash: string }>("POST", "/votes/relay", req); }
  poll(id: string | number) { return this.request<PollView>("GET", `/polls/${id}`); }
  /** Dev only: the mock ID provider's webhook trusts the body. Fails against Stripe (bad signature). */
  mockIdentityWebhook(accountId: string, identity: unknown) {
    return this.request<{ received: boolean }>("POST", "/identity/webhook", { accountId, identity });
  }
}
