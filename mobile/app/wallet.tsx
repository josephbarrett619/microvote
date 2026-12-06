import { useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView } from "react-native";
import { useSession } from "../src/lib/session";
import { ensureWallet, signWalletChallenge } from "../src/lib/wallet";
import { Button, Card, ErrorText, H, P, Screen, UnofficialBanner } from "../src/ui/kit";

export default function WalletScreen() {
  const { api } = useSession();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function bind() {
    setBusy(true); setError(null);
    try {
      const address = await ensureWallet(); // biometric prompt on first creation
      const me = await api.me();
      const { message } = await api.walletChallenge();
      const signed = await signWalletChallenge(message, me.id); // second biometric prompt
      if (signed.address !== address) throw new Error("Key mismatch");
      await api.walletBind(signed.address, signed.signature);
      router.replace("/");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't link the voting key");
    } finally { setBusy(false); }
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <UnofficialBanner />
        <H>Your voting key</H>
        <Card>
          <P>We create a key that lives only on this phone, locked behind Face ID or your fingerprint. You approve every ballot with it, and the server can't vote for you.</P>
          <P mute>If you lose this phone you lose this key. Recovery isn't built yet.</P>
          <ErrorText error={error} />
          <Button title="Create and link key" onPress={bind} busy={busy} />
        </Card>
      </ScrollView>
    </Screen>
  );
}
