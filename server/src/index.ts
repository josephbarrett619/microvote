import { EXAMPLE_PLACES, StaticDistrictLookup } from "./adapters/districts-static.js";
import { EthersChain } from "./adapters/chain.js";
import { MockIdentityProvider } from "./adapters/identity-mock.js";
import { StripeIdentityProvider } from "./adapters/identity-stripe.js";
import { PasskeyService } from "./adapters/passkeys.js";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { RegistrationService } from "./core/registration.js";
import { RelayService } from "./core/relay.js";
import { SessionService } from "./core/sessions.js";
import { MemoryStore } from "./core/store.js";

const config = loadConfig();

if (config.production) {
  // Phase 0 scaffold: production needs Postgres (UNIQUE document_key and wallet) and an
  // address geocoder in place of the in-memory store and the example ZIP table.
  throw new Error("this scaffold isn't production-ready yet; see README, Phase 1");
}

const store = new MemoryStore();
const chain = new EthersChain(config.chain, { maxRelayGas: config.relayMaxGas });
const identity = config.stripe ? new StripeIdentityProvider(config.stripe) : new MockIdentityProvider();

const app = createApp({
  store,
  passkeys: new PasskeyService(store, config.rp),
  sessions: new SessionService(store),
  identity,
  registration: new RegistrationService({
    store,
    hashSecret: config.hashSecret,
    districts: new StaticDistrictLookup(EXAMPLE_PLACES),
    registrar: chain,
    signatures: chain,
    registrationYears: config.registrationYears,
  }),
  relay: new RelayService({ polls: chain, signatures: chain, submitter: chain }),
  results: chain,
  trustProxy: config.trustProxy,
});

app.listen(config.port, () => {
  console.log(`MicroVote API listening on http://localhost:${config.port} (ID provider: ${config.identityProvider})`);
});
