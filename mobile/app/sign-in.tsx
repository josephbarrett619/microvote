import { useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, Text, TextInput } from "react-native";
import { ApiError } from "../src/lib/api";
import { createPasskey, getPasskey, passkeysSupported } from "../src/lib/passkeys";
import { useSession } from "../src/lib/session";
import { Button, Card, colors, ErrorText, H, P, Screen } from "../src/ui/kit";

function explain(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return "Something went wrong.";
}

export default function SignIn() {
  const { api, signIn } = useSession();
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState<"up" | "in" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const valid = /^[A-Za-z0-9_.-]{3,32}$/.test(username);
  const supported = passkeysSupported();

  async function run(kind: "up" | "in") {
    setBusy(kind);
    setError(null);
    try {
      let session;
      if (kind === "up") {
        const options = await api.registerOptions(username);
        session = await api.registerVerify(username, await createPasskey(options));
      } else {
        const options = await api.loginOptions(username);
        session = await api.loginVerify(username, await getPasskey(options));
      }
      await signIn(session.token, username);
      router.replace("/");
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
        <H>Welcome to MicroVote</H>
        <P mute>Unofficial, verified, advisory polling. Your phone's Face ID or fingerprint is your password; no password is stored anywhere.</P>
        <Card>
          <P>Username</P>
          <TextInput
            value={username}
            onChangeText={setUsername}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="3-32 letters, digits, . - _"
            style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 12, fontSize: 16, marginBottom: 8 }}
          />
          <ErrorText error={error} />
          {!supported && <Text style={{ color: colors.bad, marginBottom: 8 }}>Passkeys aren't available here. Use a development build (not Expo Go) on a device with a screen lock.</Text>}
          <Button title="Create account with passkey" onPress={() => run("up")} busy={busy === "up"} disabled={!valid || !supported || busy !== null} />
          <Button title="Sign in with passkey" kind="ghost" onPress={() => run("in")} busy={busy === "in"} disabled={!valid || !supported || busy !== null} />
        </Card>
      </ScrollView>
    </Screen>
  );
}
