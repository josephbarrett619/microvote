import { Redirect, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { RefreshControl, ScrollView, Text } from "react-native";
import { ApiError, type Me } from "../src/lib/api";
import { config } from "../src/lib/config";
import { useSession } from "../src/lib/session";
import { getWalletAddress } from "../src/lib/wallet";
import { Button, Card, colors, ErrorText, H, P, Screen, UnofficialBanner } from "../src/ui/kit";

const STATUS_TEXT: Record<Me["status"], string> = {
  new: "ID not verified yet",
  verified: "ID verified",
  duplicate: "This ID is already linked to another account",
  manual_review: "Your ID needs a manual review",
  ineligible: "Not eligible (age or country requirement not met)",
};

export default function Home() {
  const { ready, token, api, signOut } = useSession();
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [localWallet, setLocalWallet] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    setRefreshing(true);
    try {
      setMe(await api.me());
      setLocalWallet(await getWalletAddress());
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        await signOut();
      } else {
        setError(e instanceof Error ? e.message : "Failed to load");
      }
    } finally {
      setRefreshing(false);
    }
  }, [api, signOut]);

  useFocusEffect(useCallback(() => { if (token && !config.demo) void load(); }, [token, load]));

  if (config.demo) return <Redirect href="/demo" />;
  if (!ready) return null;
  if (!token) return <Redirect href="/sign-in" />;

  const verified = me?.status === "verified";
  const bound = Boolean(me?.wallet);

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} />}>
        <UnofficialBanner />
        <H>Hi{me ? `, ${me.username}` : ""}</H>
        <ErrorText error={error} />
        {me && (
          <>
            <Card>
              <P>1. Identity: <Text style={{ fontWeight: "700", color: verified ? colors.ok : colors.ink }}>{STATUS_TEXT[me.status]}</Text></P>
              {me.jurisdictions.length > 0 && <P mute>Polls open to you: {me.jurisdictions.join(", ")}</P>}
              {!verified && me.status !== "duplicate" && me.status !== "ineligible" && <Button title={me.status === "manual_review" ? "Check status / retry" : "Verify my ID"} onPress={() => router.push("/verify")} />}
            </Card>
            <Card>
              <P>2. Voting key: <Text style={{ fontWeight: "700", color: bound ? colors.ok : colors.ink }}>{bound ? "linked" : "not linked"}</Text></P>
              {me.wallet && <P mute>{me.wallet}</P>}
              {bound && !localWallet && <P style={{ color: colors.bad }}>This phone doesn't hold the linked key, so it can't vote.</P>}
              {verified && !bound && <Button title="Create and link voting key" onPress={() => router.push("/wallet")} />}
              {!verified && <P mute>Verify your ID first.</P>}
            </Card>
            <Card>
              <P>3. Vote</P>
              <Button title={`Open advisory poll #${config.defaultPollId}`} onPress={() => router.push(`/poll/${config.defaultPollId}`)} disabled={!bound} />
            </Card>
          </>
        )}
        <Button kind="ghost" title="Sign out" onPress={signOut} />
      </ScrollView>
    </Screen>
  );
}
