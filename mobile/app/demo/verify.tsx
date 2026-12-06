import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView } from "react-native";
import type { DemoMe } from "../../src/lib/demoApi";
import { demoKeypair, demoVoterId } from "../../src/lib/demoKey";
import { useSession } from "../../src/lib/session";
import { useDemoApi } from "../../src/lib/useDemo";
import { Button, Card, colors, ErrorText, ExtLink, H, P, Screen, UnofficialBanner } from "../../src/ui/kit";

export default function DemoVerify() {
  const api = useDemoApi();
  const { ready, token } = useSession();
  const router = useRouter();
  const [me, setMe] = useState<DemoMe | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    if (!token) return void router.replace("/demo");
    api.me().then(setMe).catch((e) => setError(e.message));
  }, [api, ready, token, router]);

  async function verify() {
    setBusy(true); setError(null);
    try {
      const keys = await demoKeypair(true);
      const updated = await api.verify(keys!.publicKey);
      if (updated.voterId) await demoVoterId.set(updated.voterId);
      setMe(updated);
    } catch (e) { setError(e instanceof Error ? e.message : "Verification failed"); }
    finally { setBusy(false); }
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <UnofficialBanner />
        <H>Verify your identity</H>
        {me?.verified ? (
          <Card>
            <P style={{ color: colors.ok, fontWeight: "700" }}>Verified (mock). You can vote in polls for {me.jurisdictions.at(-1)}.</P>
            <P mute>Voter ID {me.voterId}</P>
            {me.registrationUrl && <P>Your registration is public on the ledger: <ExtLink url={me.registrationUrl}>view on testnet.xrpl.org</ExtLink></P>}
            <Button title="See polls" onPress={() => router.replace("/demo/polls")} />
          </Card>
        ) : (
          <Card>
            <P>In the real app this is a government-ID photo and live selfie check. <P style={{ fontWeight: "700" }}>In this demo it's mocked</P>: everyone is placed in the example district (US-CA-CD50).</P>
            <P mute>Your browser creates a voting key (ed25519) that stays on this device. Only its public key goes to the registrar, which publishes it on the XRPL testnet with a random voter ID. No name, ID number or address is stored.</P>
            <ErrorText error={error} />
            <Button title="Run mock ID check and create my voting key" onPress={verify} busy={busy} />
            {busy && <P mute style={{ marginTop: 8 }}>Publishing your registration to the XRPL testnet (about 5 seconds)…</P>}
          </Card>
        )}
      </ScrollView>
    </Screen>
  );
}
