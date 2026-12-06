# MicroVote

> **Early alpha, in progress.** This is the start of the code for a planned civic polling app. It is a demo and design exploration, not a production system, and has not had a full security audit. Nothing here is binding or official.

Public, verified, advisory polling. Every voter is a unique adult proven by a government ID and a live selfie; every ballot is a public record on the Base blockchain that anyone can recount. Nothing here is binding or official.

## What's in this folder

```
contracts/   Solidity: VoterRegistry (who may vote) and PollManager (ballots and tallies)
  contracts/   the two contracts
  test/        Hardhat tests for every rule
  scripts/     deploy.ts, create-poll.ts
server/      Node + TypeScript API
  src/core/      business rules with no outside dependencies: ballots, recount, identity keys,
                 jurisdictions, registration, vote relay, in-memory store
  src/adapters/  ethers (chain), SimpleWebAuthn (passkeys), Stripe Identity, dev stand-ins
  src/app.ts     HTTP routes
  test/          tests for everything in core
```

## What has been checked, and what hasn't

| Part | Status |
| --- | --- |
| Server core rules (`server/src/core`, validation, config) | 59 tests pass; type-checked with TypeScript 6 in strict mode |
| Server adapters and routes | Written against the current ethers v6, Express 5, Stripe and SimpleWebAuthn v13 APIs; type-checked only against stand-ins, not yet run |
| Contracts and their tests | Written, **not yet compiled**: the build machine couldn't download the Solidity compiler. Run `npm test` in `contracts/` first |

## Run it locally

You need Node 20 or newer.

**1. Contracts**

```bash
cd contracts
npm install
npm test                    # compiles, then runs every contract test
npm run node                # local chain on :8545; leave this running, note the printed keys
# in a second terminal:
npm run deploy:localhost    # prints the VoterRegistry and PollManager addresses
POLLS_ADDRESS=<PollManager address> JURISDICTION=US-CA-CD50 OPTIONS=3 \
  npx hardhat run scripts/create-poll.ts --network localhost
```

**2. Server**

```bash
cd server
npm install
cp .env.example .env
#   HASH_SECRET          openssl rand -hex 32
#   REGISTRY_ADDRESS     from the deploy output
#   POLLS_ADDRESS        from the deploy output
#   REGISTRAR_PRIVATE_KEY  Account #0 from `npm run node` (the deployer holds the registrar role)
#   RELAYER_PRIVATE_KEY    Account #1 (any funded account works)
npm test
npm run typecheck
npm run dev
curl localhost:8787/health
curl localhost:8787/polls/1
```

Sign-up needs a browser, because passkeys do; that arrives with the Phase 1 web app.

## API

| Method | Path | Auth | What it does |
| --- | --- | --- | --- |
| POST | `/auth/register/options` | none | Starts passkey sign-up for `{ username }` |
| POST | `/auth/register/verify` | none | Finishes sign-up; returns a session token |
| POST | `/auth/login/options` | none | Starts passkey sign-in |
| POST | `/auth/login/verify` | none | Finishes sign-in; returns a session token |
| POST | `/auth/logout` | session | Ends the session |
| GET | `/me` | session | Status, jurisdictions, wallet |
| POST | `/identity/start` | session | Opens an ID check with the vendor |
| POST | `/identity/webhook` | vendor signature | Vendor reports a verified ID |
| POST | `/wallet/challenge` | session | One-time message to sign |
| POST | `/wallet/bind` | session | `{ wallet, signature }`; registers the voter on chain |
| POST | `/votes/relay` | ballot signature | `{ pollId, votes, voter, deadline, signature }`; relayer pays gas |
| GET | `/polls/:id` | none | Poll settings and live tally |

## Rules that must stay in sync

- **Ballot rules:** `server/src/core/ballot.ts` mirrors `PollManager._checkAllocation`.
- **Signed ballot format:** `server/src/core/eip712.ts` mirrors `BALLOT_TYPEHASH` and the `EIP712("MicroVote", "1")` domain. The contract test `accepts a ballot the voter signed` checks the digest matches.
- **ABI fragments:** the human-readable ABI in `server/src/adapters/chain.ts` must match the contracts' function signatures and the `Poll` struct order.

## Abuse limits

In-memory, per process (move to Redis or the load balancer with several replicas): `/auth/*` 20/min per IP; `/identity/start` 3/hour per account and refused once verified; `/wallet/*` 10/min per account; `/votes/relay` 30/min per IP and 5/min per voter. The relayer refuses a second ballot for the same poll and voter while the first is pending (10 min), and caps gas per ballot at `RELAY_MAX_GAS`.

## Privacy rules the code enforces

- The server never stores a name, birth date, document number or address. It keeps two HMAC keys for duplicate checks and the list of jurisdiction codes. A test fails if an account record leaks any of them.
- Phone biometrics never leave the phone; the server sees passkey public keys and signatures only.
- With Stripe, document and selfie images stay at Stripe and are redacted after use (`STRIPE_REDACT_AFTER_VERIFY`).
- The chain holds a random voter ID, a wallet and hashed jurisdiction codes per voter. Nothing else.

## Phase 1 checklist

- [ ] Run the contract tests and fix anything the compiler flags
- [ ] Replace `MemoryStore` with Postgres, with UNIQUE constraints on `document_key` and `wallet`
- [ ] Replace the example ZIP table with an address geocoder (the US Census Geocoder is free)
- [ ] Phone web app: passkey sign-up, Stripe Identity SDK, passkey wallet, ballot signing
- [ ] Indexer and results page that recounts every poll with `recount()` and flags mismatches
- [x] Rate limits on `/auth/*` and `/votes/relay` (in-memory; shared store needed for multiple replicas)
- [ ] Registrar key, relayer key and `HASH_SECRET` in a KMS
- [ ] Deploy to Base Sepolia (`npm run deploy:base-sepolia` after `npx hardhat vars set DEPLOYER_PRIVATE_KEY`)
- [ ] Lawyer review before the first real ID check
