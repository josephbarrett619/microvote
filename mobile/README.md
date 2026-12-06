# MicroVote mobile (Expo / React Native, TypeScript)

iPhone and Android app for **unofficial, advisory** MicroVote polls. Not elections; results are non-binding. Talks to `../server`.
MicroVote is direct democracy: **strictly one person, one vote**. The app offers no weighted or quadratic voting.

Two modes:
- **XRPL testnet demo** (`EXPO_PUBLIC_DEMO=1`, also runs in a web browser): see `../DEMO.md`. Screens in `app/demo/`.
- **Native app** (passkeys, Base contracts): the rest of this README.

## What's here

| Screen (`app/`) | What it does | Server calls |
| --- | --- | --- |
| `sign-in` | Passkey sign-up / sign-in (`react-native-passkey`) | `POST /auth/{register,login}/{options,verify}` |
| `index` | Status home: ID, voting key, poll entry | `GET /me` |
| `verify` | Starts the ID check, opens the vendor's hosted URL in the system browser, polls `/me` every 3 s | `POST /identity/start`, `GET /me` |
| `wallet` | Creates a local key (ethers v6) in `expo-secure-store` behind biometrics, signs the challenge, binds it | `POST /wallet/challenge`, `POST /wallet/bind` |
| `poll/[id]` | One-person-one-vote ballot; biometric-approved EIP-712 signature; live results (auto-refresh 8 s) | `GET /polls/:id`, `POST /votes/relay` |

`src/lib/`: `api.ts` (typed client), `ballot.ts` (copy of server ballot rules), `eip712.ts` (copy of server signing types/domain), `wallet.ts`, `passkeys.ts`, `session.tsx`.

## Run it

Needs Node 20+ (Expo SDK 58 prefers 22.13+). **Passkeys and secure-store biometrics need a development build; Expo Go will not work.**

```bash
cd mobile
cp .env.example .env     # edit values, see below
npm install
npm run typecheck && npm test

npx expo prebuild                # generates ios/ and android/
npm run ios                      # or: npm run android   (builds and installs the dev client)
npm start                        # Metro, for the dev client
```

iOS builds need macOS + Xcode; Android needs the Android SDK. Or use EAS: `eas build --profile development --platform ios|android`.

### Env (`.env`, all `EXPO_PUBLIC_*`)
- `EXPO_PUBLIC_API_URL`: server URL. Physical phone: your LAN IP. Android emulator: `http://10.0.2.2:8787`.
- `EXPO_PUBLIC_CHAIN_ID`, `EXPO_PUBLIC_POLLS_ADDRESS`: the server's API doesn't expose these, but the EIP-712 domain needs them. Must match the server's chain and `POLLS_ADDRESS`.
- `EXPO_PUBLIC_DEFAULT_POLL_ID`: poll shown on the home screen.
- `EXPO_PUBLIC_MOCK_IDENTITY=1`: shows a DEV button that calls the server's mock `/identity/webhook`. Ignored in release builds. Never use against Stripe.
- Release builds refuse an `http://` API URL.

### Passkey domain setup (required for sign-up to work on a real phone)
Passkeys bind to a domain you control over HTTPS:
1. Server `.env`: `RP_ID=your.domain` and `EXPECTED_ORIGINS` listing every origin a passkey response can come from (comma-separated):
   - web and **iOS**: `https://your.domain` (iOS native apps report `https://<RP_ID>`)
   - **Android**: `android:apk-key-hash:<hash>`, one per signing key (debug keystore, upload key, Play App Signing key).
   The server validates the list at startup (https only except localhost in development, hosts must be the RP ID or a subdomain, Android hashes must be 43-char base64url).
2. iOS: put `webcredentials:your.domain` in `app.json` (`ios.associatedDomains`; currently the placeholder `example.com`) and host `/.well-known/apple-app-site-association` with `{"webcredentials":{"apps":["<TEAMID>.app.microvote.mobile"]}}`.
3. Android: host `/.well-known/assetlinks.json` with `delegate_permission/common.get_login_creds` (and `handle_all_urls`) for package `app.microvote.mobile` and the signing cert SHA-256 (colon hex form).

Android hash from a keystore's SHA-256 fingerprint (`keytool -list -v -keystore … | grep SHA256`, or Play Console > App integrity):
```bash
FP="AB:CD:...:EF"   # SHA-256 fingerprint, colon hex
node -e 'console.log("android:apk-key-hash:" + Buffer.from(process.argv[1].replace(/:/g, ""), "hex").toString("base64url"))' "$FP"
```

## Local end-to-end with the server (mock identity)

```bash
cd contracts && npm install && npm run node            # terminal 1
cd contracts && npm run deploy:localhost               # note PollManager / VoterRegistry
POLLS_ADDRESS=<PollManager> JURISDICTION=US-CA-CD50 OPTIONS=3 npx hardhat run scripts/create-poll.ts --network localhost
# server/.env per ../README.md (IDENTITY_PROVIDER=mock), then: cd server && npm run dev
```
The mock identity uses ZIP 92064, which maps to `US-CA-CD50`, the jurisdiction of the example polls.

`npx tsx test/e2e.local.mts` (with `POLLS_ADDRESS`, `REGISTRY_ADDRESS` set) boots the server code in-process with a fake passkey service and drives the app's `ApiClient` through verify, wallet bind, a one-person-one-vote ballot and double-vote rejection.

## Tests
`npm test` (10 tests): one-person-one-vote rules, identical to the server's on sample inputs; XRPL ballot message byte-parity with the server and app-signed ballots verifying on the server; EIP-712 types and domain identical to the server's; digest equals a hand-built Solidity-style hash (`keccak(0x1901 ‖ domainSeparator ‖ structHash)`, with `votesHash = keccak(abi.encodePacked(uint32[]))` as in `PollManager.ballotDigest`); signature recovers to the signer; wallet-challenge guard accepts a real server challenge and rejects other text, other accounts and expired ones; release builds reject http API URLs.

## Device security
- Voting key: Keychain / Keystore item with `requireAuthentication` and `WHEN_PASSCODE_SET_THIS_DEVICE_ONLY` (never in iCloud Keychain or backups; erased if the passcode is removed), plus a biometric prompt before each signature.
- Session token: `WHEN_UNLOCKED_THIS_DEVICE_ONLY`; sign-out also revokes it on the server (`POST /auth/logout`).
- `android.allowBackup=false`.
- The key only signs (a) EIP-712 ballots for the bound wallet and configured PollManager, and (b) `personal_sign` of a server wallet-binding message that matches the expected format, this account, and is unexpired (`src/lib/challenge.ts`).

## Honest limitations
- **Not a passkey-secured smart wallet.** The voting key is a random secp256k1 key in Keychain / Android Keystore (`requireAuthentication`), plus an explicit biometric prompt before every signature. If the phone is lost or wiped, the key is gone; no recovery. It is a plain EOA, not ERC-1271.
- **Not run on a device or simulator.** Verified: typecheck, unit tests, Android JS bundle (`expo export`), and API/signing flow against a real local server and chain. Not verified: native passkey create/get, biometric prompts, secure-store behaviour, UI layout.
- Biometric prompts allow the device passcode as a fallback (`disableDeviceFallback: false`); on some devices the key read and the explicit check may prompt twice.
- One voting key per phone: a second account signing in on the same phone reuses it, and binding then fails with `wallet_in_use`.
- **Server not run against real Stripe.** Hosted URL flow is opened in the system browser; Stripe's native `clientSecret` SDK flow is not integrated (the screen says so). The DEV simulate button only works with the mock provider.
- Native (Base) path: options are shown as "Option 1..N", because the server's `GET /polls/:id` doesn't return labels. The XRPL demo has labels. The old Base contracts still contain a quadratic mode; the app refuses to vote in such polls.
- Poll eligibility is checked by hashing your jurisdiction codes against the poll's `jurisdiction`; the server and contract remain the authority.
- Vote deadline is 10 minutes (server cap is 1 hour). Votes can't be changed once cast.
- Session token is kept in SecureStore; no refresh/expiry UI beyond sign-out on 401.
- `.npmrc` sets `legacy-peer-deps` because of an Expo SDK 58 / react-dom peer conflict.
