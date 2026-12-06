import { Redirect, useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, TextInput } from "react-native";
import { useSession } from "../../src/lib/session";
import { useDemoApi } from "../../src/lib/useDemo";
import { Button, Card, colors, ErrorText, H, P, Screen, UnofficialBanner } from "../../src/ui/kit";

/** DEMO sign-in: username only. The native app signs in with a passkey instead (app/sign-in.tsx). */
export default function DemoSignIn() {
  const { ready, token, signIn } = useSession();
  const api = useDemoApi();
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (ready && token) return <Redirect href="/demo/polls" />;

  async function go() {
    setBusy(true); setError(null);
    try {
      const { token: t, user } = await api.signIn(username.trim());
      await signIn(t, user.username);
      router.replace(user.verified ? "/demo/polls" : "/demo/verify");
    } catch (e) { setError(e instanceof Error ? e.message : "Sign-in failed"); }
    finally { setBusy(false); }
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
        <UnofficialBanner />
        <H>MicroVote</H>
        <P mute>Direct democracy, one person, one vote. Every ballot is public on the XRP Ledger testnet and anyone can recount it.</P>
        <Card>
          <P>Pick a demo username</P>
          <TextInput value={username} onChangeText={setUsername} onSubmitEditing={go} autoCapitalize="none" autoCorrect={false} placeholder="e.g. alex_demo"
            style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 12, fontSize: 16, marginBottom: 8 }} />
          <ErrorText error={error} />
          <Button title="Continue (demo sign-in)" onPress={go} busy={busy} disabled={!/^[A-Za-z0-9_.-]{3,32}$/.test(username.trim())} />
          <P mute style={{ marginTop: 10, fontSize: 13 }}>Demo mode: no password or passkey. The phone app signs in with a passkey.</P>
        </Card>
      </ScrollView>
    </Screen>
  );
}
