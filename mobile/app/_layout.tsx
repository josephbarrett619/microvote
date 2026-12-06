import "react-native-get-random-values";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SessionProvider } from "../src/lib/session";

export default function Layout() {
  return (
    <SessionProvider>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerTitleStyle: { fontWeight: "700" } }}>
        <Stack.Screen name="index" options={{ title: "MicroVote" }} />
        <Stack.Screen name="sign-in" options={{ title: "Sign in", headerBackVisible: false }} />
        <Stack.Screen name="verify" options={{ title: "Verify your ID" }} />
        <Stack.Screen name="wallet" options={{ title: "Voting key" }} />
        <Stack.Screen name="poll/[id]" options={{ title: "Advisory poll" }} />
        <Stack.Screen name="demo/index" options={{ title: "MicroVote demo", headerBackVisible: false }} />
        <Stack.Screen name="demo/verify" options={{ title: "Verify (mock)" }} />
        <Stack.Screen name="demo/polls" options={{ title: "Polls", headerBackVisible: false }} />
        <Stack.Screen name="demo/poll/[id]" options={{ title: "Poll" }} />
      </Stack>
    </SessionProvider>
  );
}
