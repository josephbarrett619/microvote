import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import type { DemoMe, DemoPoll } from "../../../src/lib/demoApi";
import { demoKeypair, demoVoterId } from "../../../src/lib/demoKey";
import { useSession } from "../../../src/lib/session";
import { useDemoApi } from "../../../src/lib/useDemo";
import { randomNonce, signXrplBallot } from "../../../src/lib/xrplBallot";
import { Button, Card, colors, ErrorText, ExtLink, H, P, Screen, UnofficialBanner } from "../../../src/ui/kit";

const STATUS: Record<string, string> = {
  counted: "counted",
  duplicate: "ignored: voter already voted",
  bad_signature: "ignored: bad signature",
  not_registered: "ignored: not registered",
  not_eligible: "ignored: wrong district",
  outside_window: "ignored: poll not open",
  expired: "ignored: expired",
  malformed: "ignored: malformed",
  wrong_poll: "ignored: other poll",
  bad_choice: "ignored: no such option",
};

export default function DemoPollScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useDemoApi();
  const { ready, token } = useSession();
  const router = useRouter();
  const [poll, setPoll] = useState<DemoPoll | null>(null);
  const [me, setMe] = useState<DemoMe | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ txHash: string; url: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (fresh = false) => {
    try {
      const [p, m] = await Promise.all([api.poll(id, fresh), token ? api.me().catch(() => null) : Promise.resolve(null)]);
      setPoll(p); setMe(m);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load"); }
  }, [api, id, token]);
  // Wait for the stored session to load, or the first /me would go out without a token.
  useEffect(() => { if (!ready) return; void load(true); const t = setInterval(() => void load(), 5000); return () => clearInterval(t); }, [load, ready]);

  const myVote = poll?.ballots.find((b) => b.status === "counted" && b.voterId && b.voterId === me?.voterId);

  async function vote() {
    if (!poll || picked === null) return;
    setBusy(true); setError(null);
    try {
      const keys = await demoKeypair();
      const voterId = me?.voterId ?? (await demoVoterId.get());
      if (!keys || !voterId) throw new Error("Verify (mock) on this device first.");
      const ballot = { pollId: poll.pollId, choice: picked, voterId, deadline: Math.floor(Date.now() / 1000) + 600, nonce: randomNonce() };
      const res = await api.relay(signXrplBallot(ballot, poll.account, keys.privateKey));
      setSent(res);
      await load(true);
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn't submit your ballot"); }
    finally { setBusy(false); }
  }

  if (!poll) return <Screen><ScrollView contentContainerStyle={{ padding: 16 }}><ErrorText error={error} /><P mute>Reading the XRPL testnet…</P></ScrollView></Screen>;
  const max = Math.max(1, ...poll.options.map((o) => o.count));
  const canVote = Boolean(me?.verified) && poll.open && !myVote && !sent;

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(true); setRefreshing(false); }} />}>
        <UnofficialBanner />
        <H>{poll.title}</H>
        <P mute>One person, one vote · {poll.jurisdiction} · {poll.open ? `open until ${new Date(poll.closesAt * 1000).toLocaleString()}` : "closed"}</P>

        <Card>
          {myVote || sent ? (
            <>
              <P style={{ color: colors.ok, fontWeight: "700" }}>Your vote{myVote?.label ? ` (${myVote.label})` : ""} is on the ledger.</P>
              <P>Transaction: <ExtLink url={(sent?.url ?? myVote?.url)!}>{(sent?.txHash ?? myVote?.hash ?? "").slice(0, 16)}…</ExtLink></P>
              <P mute>Votes can't be changed; a second ballot from the same voter is ignored by the count.</P>
            </>
          ) : !token ? (
            <>
              <P>Sign in to vote.</P>
              <Button title="Sign in (demo)" onPress={() => router.push("/demo")} />
            </>
          ) : !me?.verified ? (
            <>
              <P>Verify (mock) to vote.</P>
              <Button title="Verify now" onPress={() => router.push("/demo/verify")} />
            </>
          ) : (
            <>
              <Text style={{ fontWeight: "700", marginBottom: 10 }}>Your vote</Text>
              <View style={{ flexDirection: poll.options.length === 2 ? "row" : "column", gap: 10 }}>
                {poll.options.map((o) => (
                  <Pressable key={o.index} onPress={() => setPicked(o.index)} accessibilityRole="radio" accessibilityState={{ selected: picked === o.index }}
                    style={{ flex: poll.options.length === 2 ? 1 : undefined, paddingVertical: 16, borderRadius: 12, borderWidth: 2, alignItems: "center",
                      borderColor: picked === o.index ? colors.brand : colors.line, backgroundColor: picked === o.index ? "#EEF2FF" : "#fff" }}>
                    <Text style={{ fontSize: 18, fontWeight: "700", color: picked === o.index ? colors.brand : colors.ink }}>{o.label}</Text>
                  </Pressable>
                ))}
              </View>
              <ErrorText error={error} />
              <Button title={picked === null ? "Pick an option" : `Sign and cast "${poll.options[picked]!.label}"`} onPress={vote} busy={busy} disabled={picked === null || !canVote} />
              {busy && <P mute style={{ marginTop: 8 }}>Signing on this device, relaying to the XRPL testnet…</P>}
            </>
          )}
        </Card>

        <Card>
          <Text style={{ fontWeight: "700", marginBottom: 8 }}>Live results · {poll.totalCounted} vote{poll.totalCounted === 1 ? "" : "s"}</Text>
          {poll.options.map((o) => (
            <View key={o.index} style={{ marginBottom: 10 }}>
              <Text>{o.label}: {o.count}{poll.totalCounted ? ` (${Math.round((100 * o.count) / poll.totalCounted)}%)` : ""}</Text>
              <View style={{ height: 10, backgroundColor: colors.line, borderRadius: 5 }}>
                <View style={{ height: 10, width: `${(100 * o.count) / max}%`, backgroundColor: colors.brand, borderRadius: 5 }} />
              </View>
            </View>
          ))}
          <P mute style={{ fontSize: 13 }}>Unofficial results, recounted from the poll account's public history. <ExtLink url={poll.accountUrl}>Poll account</ExtLink> · <ExtLink url={poll.definitionUrl}>poll definition</ExtLink></P>
        </Card>

        <Card>
          <Text style={{ fontWeight: "700", marginBottom: 8 }}>Ballots on the ledger</Text>
          {poll.ballots.length === 0 && <P mute>No ballots yet.</P>}
          {poll.ballots.map((b) => (
            <View key={b.hash} style={{ paddingVertical: 6, borderBottomWidth: 1, borderColor: colors.line }}>
              <Text style={{ fontSize: 13 }}>
                <ExtLink url={b.url}>{b.hash.slice(0, 10)}…</ExtLink>{"  "}{b.label ?? "?"}{"  "}
                <Text style={{ color: b.status === "counted" ? colors.ok : colors.bad }}>{STATUS[b.status] ?? b.status}</Text>
              </Text>
              <Text style={{ fontSize: 11, color: colors.mute }}>voter {b.voterId?.slice(0, 8) ?? "?"}… · {new Date(b.closeTime * 1000).toLocaleString()}</Text>
            </View>
          ))}
        </Card>
      </ScrollView>
    </Screen>
  );
}
