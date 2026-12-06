# MicroVote security review (partial, 2026-10-20)

Scope: server, contracts, mobile. The review was cut short when priorities moved to the XRPL testnet demo. Below are the fixes made, with tests, and the findings still open.

## Fixed (with tests)

| Sev | Area | Fix |
| --- | --- | --- |
| High | Passkeys | Native apps couldn't sign in: the server only accepted one origin. Added `EXPECTED_ORIGINS` (comma list: web/iOS `https://<rpId or subdomain>`, `android:apk-key-hash:<43 base64url>`), validated at startup (https only, except localhost outside production; host must be on RP_ID; no paths). `RP_ORIGIN` is still merged in. `test/origins.test.ts` |
| Medium | Passkeys | Challenges were keyed by username alone, so anyone could invalidate another user's sign-up or sign-in by requesting options for that username. They're now keyed by username plus challenge, and single use. Sign-up also re-checks at verify time that the username has no passkey yet, so no second credential can be added to an existing account. `test/app.test.ts` |
| Medium | Relayer | Duplicate or concurrent copies of a valid ballot passed simulation until the first one was mined, so the relayer paid gas for each copy. Now each (poll, voter) slot is claimed before any await and held for 10 min after submit. |
| Medium | Relayer | No gas cap: an ERC-1271 smart-wallet voter's check runs on relayer gas. Now there is an `estimateGas` check and a `gasLimit` capped at `RELAY_MAX_GAS` (default 500k). Covered by the local e2e. |
| Medium | Abuse | No rate limits existed. Added in-memory limits: `/auth/*` 20/min per IP, `/identity/start` 3/h per account, `/wallet/*` 10/min per account, relay 30/min per IP and 5/min per voter. `TRUST_PROXY` setting added. |
| Medium | Cost | `/identity/start` opened a new billable vendor session even for verified accounts. It now returns 409 for them. |
| Low | Webhook | A bad signature or malformed body returned 500, which Stripe would retry. It now returns 400 `bad_webhook` without detail. Stripe events are also ignored unless the retrieved session's status is `verified`. |
| Low | Config | `HASH_SECRET` was hex-decoded with `Buffer.from`, which silently truncates at the first bad character. It's now validated as strict hex. PORT, REGISTRATION_YEARS, RELAY_MAX_GAS and TRUST_PROXY are validated too. |
| Low | Sessions | There was no logout. Added `POST /auth/logout`, which the mobile sign-out now calls. Malformed bearer tokens are rejected without a store lookup. |
| Low | Input | Malformed JSON and oversized bodies returned 500; they now return 400/413. Malformed passkey responses return 401 instead of 500. |
| Low | Logging | Unhandled error messages could include RPC URLs (with API keys) and long hex. They're now redacted and truncated. |
| Low | Store | Expired secrets were only deleted on read. Puts now sweep them, so floods of unused challenges can't pile up. |
| Low | Mobile | The voting key is now `WHEN_PASSCODE_SET_THIS_DEVICE_ONLY` and the session token `WHEN_UNLOCKED_THIS_DEVICE_ONLY`. Set `android.allowBackup=false`. The key only `personal_sign`s a well-formed, unexpired binding challenge for this account. Release builds refuse an http API URL. The mock-ID button is compiled out of release builds. |
| Info | Contracts | No contract changes were needed. Added tests for cross-poll and cross-contract replay, high-s malleability, revoked voters, uint32 overflow in quadratic voting, and role administration. |

## Open (needs a design decision; not changed)

1. **Key custody and centralization.** One admin EOA holds `DEFAULT_ADMIN_ROLE` on both contracts. The registrar key (hot, on the server) can register any wallet as a voter and revoke anyone. Options: multisig or `AccessControlDefaultAdminRules` with a delay, a KMS-held registrar, and on-chain registration rate limits or monitoring.
2. **Mock identity provider.** Anyone can mark any account verified through `/identity/webhook`. It's refused only when `NODE_ENV=production`, so a publicly reachable staging server is fully open. Consider an explicit `ALLOW_MOCK_IDENTITY=1` plus a shared secret.
3. **Rate limits and dedupe are per process.** With several replicas they need a shared store (Redis) or edge limits. The relay hold also blocks a voter's retry for 10 min if their transaction reverts on chain.
4. **Relayer nonce handling.** If a send fails, `NonceManager` can desync. Production needs a transaction queue with replacement, monitoring and a balance alarm.
5. **Username enumeration.** Login options return `unknown_user`. Use a uniform response with fake options if this matters.
6. **Sessions.** These are 12h bearer tokens with no rotation or device binding, and no per-account cap on concurrent sessions.
7. **Wallet binding message.** It's free-text EIP-191 with no domain or chain ID. Consider an EIP-4361 (SIWE) or EIP-712 binding message.
8. **Ballot privacy.** By design every vote is public and linked to a stable voterId and wallet, so coercion and vote buying are possible. That's a product decision (or use MACI-style encrypted ballots).
9. **Device wallet.** It's an EOA with no recovery, not the passkey smart wallet from the design. Biometric prompts allow passcode fallback. One key per phone, shared across accounts.
10. **Signed-ballot lifetime.** The contract doesn't cap `deadline`. A signed but unsubmitted ballot stays usable by anyone until then. The server caps it at 1h and the app uses 10 min.
11. **Dependencies.** Server: 0 vulnerabilities. Contracts: 0 in production, many in dev tooling (hardhat/mocha), with no non-breaking fixes. Mobile: 21 reported (braces, node-forge, uuid via `expo`/`react-native` CLI tooling). npm's "fix" is a major downgrade, so none were applied. These are build-time, not app runtime. Re-check after Expo SDK updates.
12. **CORS and security headers** aren't set. Not needed by the native app; required before a web app ships.
13. **Account deletion and data retention** (HMAC keys kept forever, manual-review queue) need a policy.

## XRPL testnet demo (added later; demo-grade, not reviewed in depth)

- Registrar trust: whoever holds the registrar seed can mint voters. Production needs real ID checks, a multi-signed registrar (XRPL SignerList) and published registrar keys.
- Relay censorship: the relay can drop ballots (it can't forge them). Voters could submit their own Payment, which the indexer accepts from any sender.
- Web voting key in localStorage (DEMO only).
- The demo server has no CSRF exposure (bearer tokens), in-memory sessions, and IP rate limits behind `trust proxy`.
- Indexer completeness depends on full ledger history; testnet nodes prune, so the server keeps a local cache.
