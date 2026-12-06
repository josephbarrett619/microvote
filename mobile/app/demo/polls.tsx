import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import type { DemoMe, DemoPoll } from "../../src/lib/demoApi";
import { useSession } from "../../src/lib/session";
import { useDemoApi } from "../../src/lib/useDemo";
import { Button, Card, colors, ErrorText, H, P, Screen, UnofficialBanner } from "../../src/ui/kit";

export default function DemoPolls() {
  const api = useDemoApi();
  const { signOut, ready, token } = useSession();
  const router = useRouter();
  const [polls, setPolls] = useState<DemoPoll[] | null>(null);
  const [me, setMe] = useState<DemoMe | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const [p, m] = await Promise.all([api.polls(), token ? api.me().catch(() => null) : Promise.resolve(null)]);
      setPolls(p); setMe(m); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load"); }
    finally { setRefreshing(false); }
  }, [api, token]);
  useFocusEffect(useCallback(() => { if (ready) void load(); }, [load, ready]));

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} />}>
        <UnofficialBanner />
        <H>Open polls</H>
        {me && !me.verified && (
          <Card><P>Verify (mock) to vote.</P><Button title="Verify now" onPress={() => router.push("/demo/verify")} /></Card>
        )}
        <ErrorText error={error} />
        {!polls && !error && <P mute>Reading the XRPL testnet…</P>}
        {polls?.map((p) => (
          <Pressable key={p.pollId} onPress={() => router.push(`/demo/poll/${p.pollId}`)} accessibilityRole="button">
            <Card>
              <Text style={{ fontSize: 17, fontWeight: "700", color: colors.ink, marginBottom: 6 }}>{p.title}</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 6 }}>
                {p.options.map((o) => (
                  <Text key={o.index} style={{ backgroundColor: "#EEF2FF", color: colors.brand, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, fontSize: 13 }}>
                    {o.label}: {o.count}
                  </Text>
                ))}
              </View>
              <P mute style={{ fontSize: 13, marginBottom: 0 }}>{p.totalCounted} vote{p.totalCounted === 1 ? "" : "s"} · {p.jurisdiction} · {p.open ? `closes ${new Date(p.closesAt * 1000).toLocaleDateString()}` : "closed"}</P>
            </Card>
          </Pressable>
        ))}
        {token ? (
          <Button kind="ghost" title="Sign out" onPress={async () => { await signOut(); router.replace("/demo"); }} />
        ) : (
          <Button kind="ghost" title="Sign in (demo)" onPress={() => router.replace("/demo")} />
        )}
      </ScrollView>
    </Screen>
  );
}
