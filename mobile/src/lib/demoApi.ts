import { config } from "./config";
import { ApiError } from "./api";
import type { XrplBallot } from "./xrplBallot";

export interface DemoMe {
  username: string;
  verified: boolean;
  voterId: string | null;
  publicKey: string | null;
  jurisdictions: string[];
  registrationTx: string | null;
  registrationUrl: string | null;
}

export interface DemoPoll {
  pollId: string;
  title: string;
  account: string;
  accountUrl: string;
  definitionTx: string;
  definitionUrl: string;
  jurisdiction: string;
  opensAt: number;
  closesAt: number;
  open: boolean;
  options: Array<{ index: number; label: string; count: number }>;
  totalCounted: number;
  ballots: Array<{ hash: string; url: string; voterId?: string; choice?: number; label?: string; status: string; closeTime: number }>;
}

/** Typed client for the XRPL demo server (server/src/xrpl/app.ts). */
export class DemoApi {
  constructor(private readonly getToken: () => string | null, private readonly base = config.apiUrl, private readonly fetchImpl: typeof fetch = (...a) => fetch(...a)) {}

  private async req<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const token = this.getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new ApiError(0, "network", "Can't reach the MicroVote demo server");
    }
    const json: any = await res.json().catch(() => undefined);
    if (!res.ok) throw new ApiError(res.status, json?.error ?? "http_error", json?.message ?? json?.error ?? `HTTP ${res.status}`);
    return json as T;
  }

  signIn(username: string) { return this.req<{ token: string; user: DemoMe }>("POST", "/demo/signin", { username }); }
  me() { return this.req<DemoMe>("GET", "/me"); }
  verify(publicKey: string) { return this.req<DemoMe>("POST", "/demo/verify", { publicKey }); }
  polls() { return this.req<DemoPoll[]>("GET", "/polls"); }
  poll(id: string, fresh = false) { return this.req<DemoPoll>("GET", `/polls/${encodeURIComponent(id)}${fresh ? "?fresh=1" : ""}`); }
  relay(signed: { ballot: XrplBallot; signature: string }) { return this.req<{ txHash: string; url: string }>("POST", "/votes/relay", signed); }
}
