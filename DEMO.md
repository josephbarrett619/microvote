# MicroVote demo: XRP Ledger TESTNET

Unofficial advisory polls. Not elections. Strictly one person, one vote. Runs in a web browser.

## Start

```bash
./start-demo.sh                # http://localhost:4173
TUNNEL=1 ./start-demo.sh       # also prints a temporary public https URL (Cloudflare quick tunnel, no account)
```
Needs Node 20+ and internet access to `wss://testnet.xrpl-labs.com` (override with `XRPL_URL` when seeding). On the first run, `server/scripts/seed-demo.ts` creates everything below on testnet (about 2 minutes) and saves the accounts in `server/demo-state/` (git-ignored; testnet seeds only). It then builds the Expo web app and serves it plus the API from one port.

The demo flow: sign in (demo) → verify (mock) → polls → pick Yes/No → **Sign and cast** → live results with explorer links. Screenshots: `node scripts/demo-shots.mjs` (needs `playwright-core` and Chrome).

## How it works on the ledger

| What | XRPL transaction | Sent by |
| --- | --- | --- |
| Poll definition: `{pollId, title, options[2..5], jurisdiction, opensAt, closesAt}` | `AccountSet` with memo `microvote/poll/v1` | the poll's own account |
| Voter registration: `{voterId, publicKey, jurisdictions}` | `AccountSet` with memo `microvote/voter/v1` | the registrar account |
| Ballot: `{ballot: {pollId, choice, voterId, deadline, nonce}, signature}` | 1-drop `Payment` to the poll account with memo `microvote/ballot/v1` | the relay account (voters need no XRP) |

- The voter's ed25519 key is created on the device. The voter signs `MicroVote ballot v1\n["xrpl-testnet", <poll account>, pollId, choice, voterId, deadline, nonce]`, so a signature can't be reused on another poll or network.
- **Tally (deterministic, `server/src/xrpl/indexer.ts`):** reads the poll account's history and orders it by (ledger, tx index). A ballot counts if it is a successful Payment to the poll account with a valid memo, the voterId was registered by the registrar in the same or an earlier ledger, the voter's jurisdictions include the poll's, the ledger close time is within [opensAt, closesAt) and ≤ deadline, the choice is a real option, and the signature verifies against the registered key. **The first valid ballot per voterId wins**; later ones show as "ignored: voter already voted".
- The relay pre-checks all of this before paying, and refuses concurrent or repeat ballots per voter and poll.
- `GET /api/polls`, `GET /api/polls/:id`: labels, counts, and every ballot with its status and a `testnet.xrpl.org` link.

## Mocked or simplified for the demo

- **ID check is mocked.** Everyone is placed in US-CA-CD50, and nothing is verified.
- **Sign-in is a username only.** The native app keeps the passkey path.
- **Web voting key in localStorage.** On the web the key sits in localStorage with no biometric gate, so anyone using that browser profile can vote as you. The native demo uses Keychain/Keystore.
- **Single registrar and relay key.** The server holds one registrar key and one relay key. The registrar can register anyone, so trust in the registrar is the main assumption. The relay can censor ballots but can't forge or alter them.
- **Short node history.** Public testnet nodes keep only a few hours of history, so the server caches every validated transaction it has seen (`server/demo-state/tx-cache.json`). A full-history node can recompute everything from scratch.
- **Testnet resets.** Testnet is reset from time to time. Delete `server/demo-state/` and restart to reseed.
- **No privacy.** Ballots are public and linked to a random voterId.
