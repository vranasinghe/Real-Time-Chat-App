// Where the encryption keys live on this device.
//
// Native: the OS secure store, for this device only (never copied into a phone backup).
// Web: there is no secure store, so localStorage; signing out removes them. A live demo keeps them in its tab, because
// each tab is a different person (see tokenStore.ts).
// The keys members have seen for OTHER people are public, so they go in ordinary storage.

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import type { KeyRecord } from "./account";

export interface TrustedKeys {
  /** Every key accepted for this person. Messages locked with any other key are not shown. */
  keys: string[];
  /** The one to lock new messages with. */
  current: string;
  /** The key whose safety number the member compared. */
  verified?: string;
}
export type Trusted = Record<string, TrustedKeys>;

interface TextStorage {
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string) => Promise<void>;
  remove: (key: string) => Promise<void>;
}

const webStorage = (storage: () => Storage): TextStorage => ({
  get: async key => storage().getItem(key),
  set: async (key, value) => storage().setItem(key, value),
  remove: async key => storage().removeItem(key),
});
const secureStorage: TextStorage = {
  get: key => SecureStore.getItemAsync(key),
  set: (key, value) => SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
  remove: key => SecureStore.deleteItemAsync(key),
};
const deviceStorage: TextStorage = {
  get: key => AsyncStorage.getItem(key),
  set: (key, value) => AsyncStorage.setItem(key, value),
  remove: key => AsyncStorage.removeItem(key),
};

export function openVault(userId: string, isDemo: boolean) {
  const isWeb = Platform.OS === "web";
  const web = webStorage(() => (isDemo ? window.sessionStorage : window.localStorage));
  const secrets = isWeb ? web : secureStorage;
  const open = isWeb ? web : deviceStorage;
  const id = userId.replace(/[^\w.-]/g, "_"); // the only characters the secure store accepts
  const read = async <T>(storage: TextStorage, key: string) => {
    const text = await storage.get(key);
    return text ? (JSON.parse(text) as T) : null;
  };
  return {
    load: () => read<KeyRecord>(secrets, `dateza.e2ee.keys.${id}`),
    save: (record: KeyRecord) => secrets.set(`dateza.e2ee.keys.${id}`, JSON.stringify(record)),
    remove: () => secrets.remove(`dateza.e2ee.keys.${id}`),
    loadTrusted: async () => (await read<Trusted>(open, `dateza.e2ee.trusted.${id}`)) ?? {},
    saveTrusted: (trusted: Trusted) => open.set(`dateza.e2ee.trusted.${id}`, JSON.stringify(trusted)),
    removeTrusted: () => open.remove(`dateza.e2ee.trusted.${id}`),
  };
}
