/**
 * DEMO ONLY: browsers have no secure enclave here, so web builds keep values in localStorage.
 * Anyone with access to this browser profile can read the demo voting key.
 */
export const kv = {
  get: async (key: string) => (typeof localStorage === "undefined" ? null : localStorage.getItem(key)),
  set: async (key: string, value: string) => void localStorage.setItem(key, value),
  del: async (key: string) => void localStorage.removeItem(key),
};
