import * as SecureStore from "expo-secure-store";

/** Small key-value store. Native: Keychain / Keystore, this device only. Web: see kv.web.ts. */
export const kv = {
  get: (key: string) => SecureStore.getItemAsync(key),
  set: (key: string, value: string) => SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
  del: (key: string) => SecureStore.deleteItemAsync(key),
};
