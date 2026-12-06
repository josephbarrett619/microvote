import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import type { Me, PollView } from "../../src/lib/api";
import { checkBallot, pickOne } from "../../src/lib/ballot";
import { jurisdictionHash } from "../../src/lib/jurisdiction";
import { useSession } from "../../src/lib/session";
import { signBallot } from "../../src/lib/wallet";
import { Button, Card, colors, ErrorText, H, P, Screen, UnofficialBanner } from "../../src/ui/kit";

const DEADLINE_SECONDS = 10 * 60; // server allows at most 1h

/** Native (Base) path. One person, one vote. */
export default function PollScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { api } = useSession();
  const [poll, setPoll] = useState<PollView | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      setPoll(await api.poll(id));
      setMe(await api.me());
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load"); }
    finally { setRefreshing(false); }
  }, [api, id]);

  useEffect(() => { void load(); const t = setInterval(() => { api.poll(id).then(setPoll).catch(() => {}); }, 8000); return () => clearInterval(t); }, [load, api, id]);

  const votes = useMemo(() => (poll && picked !== null ? pickOne(poll.optionCount, picked) : []), [poll, picked]);
  if (!poll) return <Screen><ScrollView contentContainerStyle={{ padding: 16 }}><ErrorText error={error} /><P mute>Loading…</P></ScrollView></Screen>;

  const now = Math.floor(Date.now() / 1000);
  const open = now >= poll.opensAt && now < poll.closesAt;
  const eligible = me?.jurisdictions.some((c) => jurisdictionHash(c).toLowerCase() === poll.jurisdiction.toLowerCase()) ?? false;
  const supported = poll.mode === 0;
  const valid = supported && checkBallot(poll, votes).ok;
  const tally = poll.tally.map(Number);
  const total = tally.reduce((a, b) => a + b, 0);

  async function submit() {
    if (!poll || !me?.wallet || !valid) return;
    setBusy(true); setError(null);
    try {
      const deadline = Math.floor(Date.now() / 1000) + DEADLINE_SECONDS;
      const signature = await signBallot({ pollId: BigInt(poll.id), votes, voter: me.wallet, deadline });
      const res = await api.relayVote({ pollId: Number(poll.id), votes, voter: me.wallet, deadline, signature });
      setSent(res.txHash);
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn't submit your ballot"); }
    finally { setBusy(false); }
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} />}>
        <UnofficialBanner />
        <H>Advisory poll #{poll.id}</H>
        <P mute>One person, one vote. {open ? "Open" : now < poll.opensAt ? "Not open yet" : "Closed"} · closes {new Date(poll.closesAt * 1000).toLocaleString()}</P>
        {!supported && <P style={{ color: colors.bad }}>This poll uses a weighted format MicroVote no longer supports. Results only.</P>}
        {me && !eligible && <P style={{ color: colors.bad }}>This poll isn't for your area, so you can view results but not vote.</P>}
        <Card>
          <Text style={{ fontWeight: "700", marginBottom: 8 }}>Your ballot</Text>
          {Array.from({ length: poll.optionCount }, (_, i) => (
            <Pressable key={i} onPress={() => { setPicked(i); setSent(null); }} accessibilityRole="radio" accessibilityState={{ selected: picked === i }}
              style={{ flexDirection: "row", alignItems: "center", paddingVertical: 10, borderBottomWidth: 1, borderColor: colors.line }}>
              <Text style={{ flex: 1, fontSize: 16 }}>Option {i + 1}</Text>
              <View style={{ width: 26, height: 26, borderRadius: 13, borderWidth: 2, borderColor: colors.brand, alignItems: "center", justifyContent: "center" }}>
                {picked === i && <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: colors.brand }} />}
              </View>
            </Pressable>
          ))}
          <ErrorText error={error} />
          {sent && <P style={{ color: colors.ok }}>Ballot submitted. Transaction {sent.slice(0, 10)}…{"\n"}Votes are one-time and can't be changed.</P>}
          <Button title="Approve with biometrics and submit" onPress={submit} busy={busy} disabled={!valid || !open || !eligible || !me?.wallet} />
        </Card>
        <Card>
          <Text style={{ fontWeight: "700", marginBottom: 8 }}>Live results</Text>
          {tally.map((t, i) => (
            <Text key={i} style={{ marginBottom: 6 }}>Option {i + 1}: {t}{total ? ` (${Math.round((100 * t) / total)}%)` : ""}</Text>
          ))}
          <P mute>Unofficial results. Every ballot is a public record anyone can recount.</P>
        </Card>
      </ScrollView>
    </Screen>
  );
}
