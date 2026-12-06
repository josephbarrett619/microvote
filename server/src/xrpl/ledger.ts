import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Client, convertHexToString, convertStringToHex, type SubmittableTransaction, type Wallet } from "xrpl";
import type { LedgerTx } from "./indexer.js";

/** Ripple epoch (2000-01-01) to unix seconds. */
const RIPPLE_EPOCH = 946_684_800;

/**
 * Thin xrpl.js wrapper. Public testnet nodes keep only a few hours of history, so every
 * validated transaction seen is also kept in a local JSON cache; tallies stay complete after the
 * node forgets old ledgers (anyone with a full-history node can recompute them from scratch).
 */
export class XrplLedger {
  readonly client: Client;
  private cache: Record<string, Record<string, LedgerTx>> = {};

  constructor(url: string, private readonly cacheFile?: string) {
    this.client = new Client(url, { connectionTimeout: 15_000 });
    if (cacheFile) {
      try {
        this.cache = JSON.parse(readFileSync(cacheFile, "utf8"));
      } catch {
        this.cache = {};
      }
    }
  }

  async connect() {
    if (!this.client.isConnected()) await this.client.connect();
  }

  async disconnect() {
    if (this.client.isConnected()) await this.client.disconnect();
  }

  /** All validated transactions touching `account` (cache plus whatever the node still has). */
  async accountTxs(account: string): Promise<LedgerTx[]> {
    await this.connect();
    const known = (this.cache[account] ??= {});
    let marker: unknown = undefined;
    for (let page = 0; page < 50; page++) {
      const res: any = await this.client.request({
        command: "account_tx",
        account,
        ledger_index_min: -1,
        ledger_index_max: -1,
        limit: 200,
        forward: true,
        marker,
      } as any);
      for (const item of res.result.transactions ?? []) {
        const tx = normalize(item);
        if (tx) known[tx.hash] = tx;
      }
      marker = res.result.marker;
      if (!marker) break;
    }
    this.save();
    return Object.values(known);
  }

  /** Signs, submits and waits for validation; returns the tx hash. Throws unless tesSUCCESS. */
  async submit(wallet: Wallet, tx: SubmittableTransaction): Promise<string> {
    await this.connect();
    const res: any = await this.client.submitAndWait(tx, { wallet, autofill: true });
    const result = res.result.meta?.TransactionResult;
    if (result !== "tesSUCCESS") throw new Error(`transaction failed: ${result}`);
    return res.result.hash as string;
  }

  /** AccountSet carrying one JSON memo: how polls and registrations are published. */
  publish(wallet: Wallet, memoType: string, payload: unknown): Promise<string> {
    return this.submit(wallet, { TransactionType: "AccountSet", Account: wallet.address, Memos: [memo(memoType, payload)] });
  }

  /** 1-drop Payment to the poll account carrying the ballot memo. */
  sendBallot(relay: Wallet, pollAccount: string, payload: unknown): Promise<string> {
    return this.submit(relay, { TransactionType: "Payment", Account: relay.address, Destination: pollAccount, Amount: "1", Memos: [memo("microvote/ballot/v1", payload)] });
  }

  private save() {
    if (!this.cacheFile) return;
    mkdirSync(dirname(this.cacheFile), { recursive: true });
    writeFileSync(this.cacheFile, JSON.stringify(this.cache));
  }
}

export function memo(type: string, payload: unknown) {
  return { Memo: { MemoType: convertStringToHex(type), MemoData: convertStringToHex(JSON.stringify(payload)), MemoFormat: convertStringToHex("application/json") } };
}

function normalize(item: any): LedgerTx | null {
  if (!item.validated) return null;
  const tx = item.tx_json ?? item.tx;
  const meta = item.meta;
  if (!tx || typeof meta !== "object") return null;
  const memos = (tx.Memos ?? []).map((m: any) => ({
    type: m.Memo?.MemoType ? safeHex(m.Memo.MemoType) : "",
    data: m.Memo?.MemoData ? safeHex(m.Memo.MemoData) : "",
  }));
  return {
    hash: item.hash ?? tx.hash,
    ledgerIndex: item.ledger_index ?? tx.ledger_index,
    txIndex: meta.TransactionIndex ?? 0,
    closeTime: typeof tx.date === "number" ? tx.date + RIPPLE_EPOCH : Math.floor(Date.parse(item.close_time_iso ?? "") / 1000) || 0,
    type: tx.TransactionType,
    account: tx.Account,
    destination: tx.Destination,
    result: meta.TransactionResult,
    memos,
  };
}

function safeHex(hex: string): string {
  try {
    return convertHexToString(hex);
  } catch {
    return "";
  }
}
