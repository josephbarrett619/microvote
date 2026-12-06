import { MIN_HASH_SECRET_BYTES } from "./core/identity.js";
import { parseExpectedOrigins } from "./origins.js";

export interface ChainConfig {
  rpcUrl: string;
  registryAddress: string;
  pollsAddress: string;
  /** Holds REGISTRAR_ROLE on the VoterRegistry. Use a KMS-backed signer in production. */
  registrarKey: string;
  /** Pays gas for relayed ballots; needs no role. */
  relayerKey: string;
}

export interface Config {
  port: number;
  production: boolean;
  /** origins: every WebAuthn origin accepted (web, iOS, Android apk-key-hash). */
  rp: { id: string; name: string; origins: string[] };
  /** Express "trust proxy" setting, so rate limits see the client IP behind a load balancer. */
  trustProxy: number | false;
  /** Upper bound on gas the relayer will spend on one ballot. */
  relayMaxGas: bigint;
  hashSecret: Buffer;
  identityProvider: "mock" | "stripe";
  stripe?: { key: string; webhookSecret: string; redactAfterUse: boolean };
  chain: ChainConfig;
  registrationYears: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === "production";

  const identityProvider = env.IDENTITY_PROVIDER ?? "mock";
  if (identityProvider !== "mock" && identityProvider !== "stripe") {
    throw new Error(`IDENTITY_PROVIDER must be "mock" or "stripe", got "${identityProvider}"`);
  }
  if (production && identityProvider === "mock") {
    throw new Error("the mock ID provider accepts any identity and can't run in production");
  }

  const hashSecretHex = required(env, "HASH_SECRET").trim();
  // Buffer.from(..., "hex") silently stops at the first bad character, so check the format first.
  if (!/^(?:[0-9a-fA-F]{2})+$/.test(hashSecretHex)) {
    throw new Error("HASH_SECRET must be hex (an even number of 0-9a-f characters); try: openssl rand -hex 32");
  }
  const hashSecret = Buffer.from(hashSecretHex, "hex");
  if (hashSecret.length < MIN_HASH_SECRET_BYTES) {
    throw new Error(`HASH_SECRET must be at least ${MIN_HASH_SECRET_BYTES} bytes of hex; try: openssl rand -hex 32`);
  }

  const rpId = (env.RP_ID ?? "localhost").trim().toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(rpId) || rpId.startsWith(".") || rpId.endsWith(".")) {
    throw new Error(`RP_ID must be a bare domain like microvote.app, got "${env.RP_ID}"`);
  }
  // EXPECTED_ORIGINS is the full list; RP_ORIGIN (single web origin) is still honoured for older .env files.
  const originList = [env.RP_ORIGIN, env.EXPECTED_ORIGINS].filter(Boolean).join(",") || "http://localhost:5173";
  const origins = parseExpectedOrigins(originList, rpId, production);

  return {
    port: positiveInt(env, "PORT", 8787),
    production,
    rp: {
      id: rpId,
      name: env.RP_NAME ?? "MicroVote",
      origins,
    },
    trustProxy: env.TRUST_PROXY ? positiveInt(env, "TRUST_PROXY", 1) : false,
    relayMaxGas: BigInt(positiveInt(env, "RELAY_MAX_GAS", 500_000)),
    hashSecret,
    identityProvider,
    stripe:
      identityProvider === "stripe"
        ? {
            key: required(env, "STRIPE_RESTRICTED_KEY"),
            webhookSecret: required(env, "STRIPE_WEBHOOK_SECRET"),
            redactAfterUse: env.STRIPE_REDACT_AFTER_VERIFY !== "false",
          }
        : undefined,
    chain: {
      rpcUrl: required(env, "CHAIN_RPC_URL"),
      registryAddress: required(env, "REGISTRY_ADDRESS"),
      pollsAddress: required(env, "POLLS_ADDRESS"),
      registrarKey: required(env, "REGISTRAR_PRIVATE_KEY"),
      relayerKey: required(env, "RELAYER_PRIVATE_KEY"),
    },
    registrationYears: positiveInt(env, "REGISTRATION_YEARS", 2),
  };
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^[1-9][0-9]*$/.test(raw.trim()) || !Number.isSafeInteger(Number(raw))) {
    throw new Error(`${name} must be a positive whole number, got "${raw}"`);
  }
  return Number(raw);
}
