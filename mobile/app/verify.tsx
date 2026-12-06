import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView } from "react-native";
import type { IdentityStart } from "../src/lib/api";
import { config } from "../src/lib/config";
import { useSession } from "../src/lib/session";
import { Button, Card, ErrorText, H, P, Screen, UnofficialBanner } from "../src/ui/kit";

export default function Verify() {
  const { api } = useSession();
  const router = useRouter();
  const [start, setStart] = useState<IdentityStart | null>(null);
  const [status, setStatus] = useState<string>("new");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const polling = useRef(false);

  const refresh = useCallback(async () => {
    const me = await api.me();
    setStatus(me.status);
    return me;
  }, [api]);

  // Poll /me every 3s after the vendor flow starts, until the status leaves "new".
  useEffect(() => {
    if (!start) return;
    polling.current = true;
    const t = setInterval(() => { refresh().catch(() => {}); }, 3000);
    return () => { polling.current = false; clearInterval(t); };
  }, [start, refresh]);

  useEffect(() => { if (status === "verified") { const t = setTimeout(() => router.replace("/"), 1200); return () => clearTimeout(t); } }, [status, router]);

  async function begin() {
    setBusy(true); setError(null);
    try {
      const s = await api.identityStart();
      setStart(s);
      if (s.url) {
        // Hosted vendor page. Stripe's hosted flow can't be framed reliably, so use the system browser.
        await WebBrowser.openBrowserAsync(s.url);
        await refresh();
      }
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn't start the ID check"); }
    finally { setBusy(false); }
  }

  async function simulate() {
    setBusy(true); setError(null);
    try {
      const me = await api.me();
      // Development only; the server's mock provider trusts this body. Example ZIP 92064 is in the server's static district table.
      await api.mockIdentityWebhook(me.id, {
        documentType: "driving_license", issuingCountry: "US", issuingState: "CA",
        documentNumber: `DEV${Date.now()}`, firstName: "Dev", lastName: me.username,
        dateOfBirth: { year: 1990, month: 1, day: 1 },
        address: { line1: "1 Dev St", city: "Poway", state: "CA", postalCode: "92064", country: "US" },
      });
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Simulation failed"); }
    finally { setBusy(false); }
  }

  const msg: Record<string, string> = {
    new: start ? "Waiting for the ID check to finish…" : "We check a photo of your government ID and a live selfie with our verification partner. We never store your name, birth date or document number.",
    verified: "Verified. Taking you back…",
    duplicate: "This ID is already linked to another account.",
    manual_review: "We couldn't confirm you automatically. A person needs to review it.",
    ineligible: "You aren't eligible to take part.",
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <UnofficialBanner />
        <H>Verify your ID</H>
        <Card>
          <P>{msg[status] ?? status}</P>
          <ErrorText error={error} />
          {status === "new" && <Button title={start ? "Open the check again" : "Start ID check"} onPress={begin} busy={busy} />}
          {start?.clientSecret && !start.url && (
            <P mute>This server returned a Stripe client secret rather than a hosted URL. Native Stripe Identity SDK support is not wired in; see README.</P>
          )}
          {start && !start.url && !start.clientSecret && <P mute>The server returned no vendor URL (mock provider).</P>}
          {config.mockIdentity && status === "new" && <Button kind="ghost" title="DEV: simulate a passed ID check" onPress={simulate} disabled={busy} />}
          <Button kind="ghost" title="Refresh status" onPress={() => refresh().catch((e) => setError(String(e.message)))} />
        </Card>
      </ScrollView>
    </Screen>
  );
}
