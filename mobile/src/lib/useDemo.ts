import { useMemo, useRef } from "react";
import { DemoApi } from "./demoApi";
import { useSession } from "./session";

export function useDemoApi() {
  const { token } = useSession();
  const ref = useRef(token);
  ref.current = token;
  return useMemo(() => new DemoApi(() => ref.current), []);
}
