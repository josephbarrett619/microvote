import React from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

export const colors = { bg: "#F7F8FA", card: "#fff", ink: "#111827", mute: "#6B7280", brand: "#2F5BEA", ok: "#15803D", bad: "#B91C1C", line: "#E5E7EB" };

export function Screen({ children }: { children: React.ReactNode }) {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={["bottom"]}>
      {/* Phone-width column, so the web demo looks like the app. */}
      <View style={{ flex: 1, width: "100%", maxWidth: 560, alignSelf: "center" }}>{children}</View>
    </SafeAreaView>
  );
}
export function Card({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  return <View style={[s.card, style]}>{children}</View>;
}
export function H({ children }: { children: React.ReactNode }) {
  return <Text style={s.h}>{children}</Text>;
}
export function P({ children, mute, style }: { children: React.ReactNode; mute?: boolean; style?: object }) {
  return <Text style={[s.p, mute && { color: colors.mute }, style]}>{children}</Text>;
}
export function Button({ title, onPress, disabled, busy, kind = "primary" }: { title: string; onPress(): void; disabled?: boolean; busy?: boolean; kind?: "primary" | "ghost" }) {
  const off = disabled || busy;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} disabled={off} style={[s.btn, kind === "ghost" && s.ghost, off && { opacity: 0.5 }]}>
      {busy ? <ActivityIndicator color={kind === "ghost" ? colors.brand : "#fff"} /> : <Text style={[s.btnText, kind === "ghost" && { color: colors.brand }]}>{title}</Text>}
    </Pressable>
  );
}
/** Opens an external link (new tab on web). */
export function ExtLink({ url, children }: { url: string; children: React.ReactNode }) {
  return (
    <Text accessibilityRole="link" onPress={() => void Linking.openURL(url)} style={{ color: colors.brand, textDecorationLine: "underline" }}>
      {children}
    </Text>
  );
}

export function ErrorText({ error }: { error: string | null }) {
  return error ? <Text style={{ color: colors.bad, marginVertical: 8 }}>{error}</Text> : null;
}
/** Shown on every main screen. These polls are advisory and carry no legal weight. */
export function UnofficialBanner() {
  return (
    <View style={s.banner}>
      <Text style={s.bannerText}>Unofficial advisory poll. Not an election; results are non-binding.</Text>
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: 14, padding: 16, marginBottom: 14, borderWidth: 1, borderColor: colors.line },
  h: { fontSize: 22, fontWeight: "700", color: colors.ink, marginBottom: 8 },
  p: { fontSize: 15, lineHeight: 21, color: colors.ink, marginBottom: 8 },
  btn: { backgroundColor: colors.brand, paddingVertical: 14, borderRadius: 12, alignItems: "center", marginTop: 6 },
  ghost: { backgroundColor: "transparent", borderWidth: 1, borderColor: colors.brand },
  btnText: { color: "#fff", fontWeight: "600", fontSize: 16 },
  banner: { backgroundColor: "#FEF3C7", paddingVertical: 8, paddingHorizontal: 12, borderRadius: 10, marginBottom: 14 },
  bannerText: { color: "#92400E", fontSize: 13, textAlign: "center" },
});
