import { kv } from "./kv";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ApiClient } from "./api";

const TOKEN_KEY = "microvote.session.v1";
const USER_KEY = "microvote.username.v1";

interface SessionCtx {
  ready: boolean;
  token: string | null;
  username: string | null;
  api: ApiClient;
  signIn(token: string, username: string): Promise<void>;
  signOut(): Promise<void>;
}
const Ctx = createContext<SessionCtx | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [username, setUsername] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  tokenRef.current = token;
  const api = useMemo(() => new ApiClient(undefined, () => tokenRef.current), []);

  useEffect(() => {
    (async () => {
      setToken(await kv.get(TOKEN_KEY));
      setUsername(await kv.get(USER_KEY));
      setReady(true);
    })();
  }, []);

  const signIn = useCallback(async (t: string, u: string) => {
    tokenRef.current = t;
    // Native: this device only, not in backups or iCloud Keychain (kv.ts). Web demo: localStorage.
    await kv.set(TOKEN_KEY, t);
    await kv.set(USER_KEY, u);
    setToken(t);
    setUsername(u);
  }, []);
  const signOut = useCallback(async () => {
    // Revoke on the server too (best effort; a 401 here just means it already expired).
    if (tokenRef.current) await api.logout().catch(() => {});
    tokenRef.current = null;
    await kv.del(TOKEN_KEY);
    setToken(null);
  }, [api]);

  const value = useMemo(() => ({ ready, token, username, api, signIn, signOut }), [ready, token, username, api, signIn, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("SessionProvider missing");
  return v;
}
