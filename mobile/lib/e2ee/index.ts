// End-to-end encryption for the app: this member's keys, the keys they trust for other people, and locking and opening
// messages. The store keeps messages locked; screens open them when they draw them, so the text is never written to disk.
// See docs/superpowers/specs/2026-12-28-end-to-end-encryption-design.md.

import { create } from "zustand";
import * as Crypto from "expo-crypto";
import { ApiError, apiJson } from "../api";
import type { Message } from "../types";
import { openAccount, resetAccount, restoreAccount, type Account, type AccountDeps } from "./account";
import {
  conversationKey, messageContext, messageEditContext, normalizeRecoveryCode, noteContext, openText, parseEnvelope, publicKeyOf, revealKey, safetyNumber,
  sealPhoto, sealText, sealVoice,
} from "./core";
import { openVault, type Trusted } from "./vault";

/** Another member, with the public keys the server lists for them (oldest first). */
export interface Partner { id: string; public_keys?: string[] | null }

type Status =
  | "off" // signed out, or the offline demo
  | "loading"
  | "ready"
  | "needs-code" // this account has keys, but not on this device
  | "error";

interface EncryptionState {
  userId: string | null;
  isDemo: boolean;
  status: Status;
  keys: string[];
  code: string | null;
  codeSaved: boolean;
  trusted: Trusted;
  /** This device's saved keys have been read. Until then `trusted` is incomplete. */
  vaultLoaded: boolean;
  /** Safe to call again: it checks whether another device changed the key. */
  start: (userId: string, isDemo: boolean) => Promise<void>;
  stop: () => void;
  restore: (code: string) => Promise<void>;
  reset: () => Promise<void>;
  confirmCodeSaved: () => Promise<void>;
  /** Trusts the keys of people seen for the first time. A key that changes later must be accepted by the member. */
  remember: (people: (Partner | undefined)[]) => void;
  accept: (partner: Partner) => void;
  setVerified: (partnerId: string, verified: boolean) => void;
}

// Not getRandomBytes: in development it may fall back to Math.random.
const random = (length: number) => Crypto.getRandomValues(new Uint8Array(length));

const depsFor = (userId: string, isDemo: boolean): AccountDeps => ({
  ...openVault(userId, isDemo),
  random,
  fetchServer: () => apiJson("/api/keys/me"),
  putServer: async body => {
    try {
      await apiJson("/api/keys/me", { method: "PUT", body: JSON.stringify(body) });
      return "saved";
    } catch (e) {
      if (e instanceof ApiError && e.code === "key_conflict") return "conflict";
      throw e;
    }
  },
});

const OFF = { userId: null, isDemo: false, status: "off" as Status, keys: [], code: null, codeSaved: false, trusted: {}, vaultLoaded: false };
let starting: { userId: string; done: Promise<void> } | null = null;

export const useEncryption = create<EncryptionState>()((set, get) => {
  const apply = (userId: string, account: Account) => {
    if (get().userId !== userId) return; // signed out or switched account meanwhile
    set({
      status: account.status,
      keys: account.record?.keys ?? [],
      code: account.record?.code ?? null,
      codeSaved: account.record?.codeSaved ?? false,
    });
  };
  const signedIn = () => {
    const { userId, isDemo } = get();
    if (!userId) throw new Error("Sign in first.");
    return { userId, deps: depsFor(userId, isDemo) };
  };
  const saveTrusted = (trusted: Trusted) => {
    const { userId, isDemo } = get();
    set({ trusted });
    if (userId) openVault(userId, isDemo).saveTrusted(trusted).catch(e => console.warn("Could not save trusted keys", e));
  };

  return {
    ...OFF,

    start: (userId, isDemo) => {
      if (starting?.userId === userId) return starting.done;
      const run = async () => {
        const vault = openVault(userId, isDemo);
        try {
          if (get().userId !== userId || !get().vaultLoaded) {
            set({ ...OFF, userId, isDemo, status: "loading" });
            const [record, trusted] = await Promise.all([vault.load(), vault.loadTrusted()]);
            if (get().userId !== userId) return;
            set({ trusted, vaultLoaded: true });
            // Lets saved messages open without a connection.
            if (record && !record.pending) apply(userId, { status: "ready", record });
          }
          apply(userId, await openAccount(userId, depsFor(userId, isDemo), isDemo));
        } catch (e) {
          console.warn("Could not check the encryption keys", e);
          if (get().userId === userId && get().status === "loading") set({ status: "error" });
        }
      };
      const done = run().finally(() => { if (starting?.done === done) starting = null; });
      starting = { userId, done };
      return done;
    },

    stop: () => {
      starting = null;
      memo = { keys: null, privateKeys: new Map(), conversations: new Map(), texts: new Map() };
      set(OFF);
    },

    restore: async input => {
      const code = normalizeRecoveryCode(input);
      if (!code) throw new Error("A recovery code has 24 letters and numbers. Check it and try again.");
      const { userId, deps } = signedIn();
      apply(userId, await restoreAccount(userId, code, deps));
    },

    reset: async () => {
      const { userId, deps } = signedIn();
      apply(userId, await resetAccount(userId, deps));
    },

    confirmCodeSaved: async () => {
      const { deps } = signedIn();
      const record = await deps.load();
      if (!record) throw new Error("The recovery code is no longer on this device.");
      await deps.save({ ...record, codeSaved: true });
      set({ codeSaved: true });
    },

    remember: people => {
      const { trusted } = get();
      const added: Trusted = {};
      for (const person of people) {
        const keys = person?.public_keys;
        if (person && keys?.length && !trusted[person.id]) added[person.id] = { keys, current: keys[keys.length - 1] };
      }
      if (Object.keys(added).length) saveTrusted({ ...trusted, ...added });
    },

    accept: ({ id, public_keys: keys }) => {
      if (!keys?.length) return;
      const { trusted } = get();
      saveTrusted({ ...trusted, [id]: { ...trusted[id], keys: [...new Set([...(trusted[id]?.keys ?? []), ...keys])], current: keys[keys.length - 1] } });
    },

    setVerified: (partnerId, verified) => {
      const { trusted } = get();
      const known = trusted[partnerId];
      if (known) saveTrusted({ ...trusted, [partnerId]: { ...known, verified: verified ? known.current : undefined } });
    },
  };
});

/** Removes this member's keys from the device. Without the recovery code, their messages cannot be read again here. */
export async function forgetKeys(userId: string, isDemo: boolean) {
  const vault = openVault(userId, isDemo);
  await Promise.all([vault.remove(), vault.removeTrusted()]);
}

// ---- Other people ------------------------------------------------------------------------

type Keys = Pick<EncryptionState, "keys" | "trusted">;

/** Whether messages to this person can be locked. "changed": the server lists a key the member has not accepted. */
export function partnerStatus({ trusted }: Pick<Keys, "trusted">, partner: Partner): "ok" | "changed" | "no-key" {
  const listed = partner.public_keys?.length ? partner.public_keys[partner.public_keys.length - 1] : undefined;
  const known = trusted[partner.id]?.current;
  if (!listed) return known ? "ok" : "no-key";
  return !known || known === listed ? "ok" : "changed";
}

const keyToUse = ({ trusted }: Pick<Keys, "trusted">, partner: Partner) =>
  trusted[partner.id]?.current ?? partner.public_keys?.[partner.public_keys.length - 1] ?? null;

export const isVerified = ({ trusted }: Pick<Keys, "trusted">, partnerId: string) =>
  !!trusted[partnerId]?.verified && trusted[partnerId].verified === trusted[partnerId].current;

export function safetyNumberWith(state: Keys & { userId: string | null }, partner: Partner): string | null {
  const theirs = keyToUse(state, partner);
  if (!state.userId || !state.keys.length || !theirs) return null;
  return safetyNumber({ id: state.userId, key: publicKeyOf(state.keys[state.keys.length - 1]) }, { id: partner.id, key: theirs });
}

// ---- Opening -------------------------------------------------------------------------------

// Agreeing on a key is the slow part, and lists draw the same messages again and again. Kept in memory only, and dropped
// whenever this member's keys change (also on sign-out).
let memo = { keys: null as string[] | null, privateKeys: new Map<string, string>(), conversations: new Map<string, Uint8Array>(), texts: new Map<string, string>() };

function memoFor(keys: string[]) {
  if (memo.keys !== keys) {
    memo = { keys, privateKeys: new Map(keys.map(key => [publicKeyOf(key), key])), conversations: new Map(), texts: new Map() };
  }
  return memo;
}

type StoredText = Pick<Message, "match_id" | "sender_id" | "kind" | "client_id" | "body" | "edit_version" | "deleted_at">;

const contextOf = (message: StoredText, recipientId: string) => {
  // Only the note sent with a like has no client id.
  if (!message.client_id) return noteContext(message.sender_id, recipientId);
  const ver = message.edit_version ?? 0;
  return ver > 0
    ? messageEditContext({ ...message, client_id: message.client_id }, ver)
    : messageContext({ ...message, client_id: message.client_id });
};

/** Throws unless this device holds the member's key and trusts the other person's. */
function unlock(state: Keys, message: StoredText, myId: string, partner: Partner) {
  const envelope = parseEnvelope(message.body);
  const fromMe = message.sender_id === myId;
  const [mine, theirs] = fromMe ? [envelope.senderKey, envelope.recipientKey] : [envelope.recipientKey, envelope.senderKey];
  const { privateKeys, conversations } = memoFor(state.keys);
  const privateKey = privateKeys.get(mine);
  if (!privateKey) throw new Error("This device does not have the key");
  if (!(state.trusted[partner.id]?.keys ?? partner.public_keys ?? []).includes(theirs)) throw new Error("Not a trusted key");
  const id = `${mine}|${theirs}`;
  const conversation = conversations.get(id) ?? conversationKey(privateKey, theirs);
  conversations.set(id, conversation);
  return { envelope, conversation, context: contextOf(message, fromMe ? partner.id : myId) };
}

/** The message's text, or null if it is locked and cannot be opened on this device. */
export function readMessage(state: Keys, message: StoredText & { encrypted?: boolean }, myId: string | undefined, partner: Partner | undefined): string | null {
  if (message.deleted_at) return "";
  if (!message.encrypted) return message.body;
  if (!myId || !partner) return null;
  try {
    const { envelope, conversation, context } = unlock(state, message, myId, partner);
    const { texts } = memoFor(state.keys);
    const id = `${context}|${message.body}`;
    const text = texts.get(id) ?? openText(conversation, envelope, context);
    texts.set(id, text);
    return text;
  } catch {
    return null;
  }
}

/** The key that opens this one message, for a report. Undefined if it is not encrypted or cannot be opened here. */
export function keyForReport(message: Message, myId: string, partner: Partner): string | undefined {
  const state = useEncryption.getState();
  if (!message.encrypted || readMessage(state, message, myId, partner) === null) return undefined;
  const { envelope, conversation } = unlock(state, message, myId, partner);
  return revealKey(conversation, envelope);
}

/** The note another member sent with their like. */
export const readNote = (state: Keys, from: Partner & { swipe_message?: string | null; swipe_message_encrypted?: boolean | null }, myId: string | undefined) =>
  from.swipe_message
    ? readMessage(state, { body: from.swipe_message, encrypted: !!from.swipe_message_encrypted, sender_id: from.id, match_id: "", kind: "text", client_id: null }, myId, from)
    : null;

// ---- Locking --------------------------------------------------------------------------------

/** Throws an Error with a message for the member if this cannot be locked. It is never sent unlocked instead. */
function seal(partner: Partner, name: string, text: string, context: string): string {
  const state = useEncryption.getState();
  if (state.status !== "ready") throw new Error("Encryption is not ready on this device yet.");
  const status = partnerStatus(state, partner);
  if (status === "no-key") throw new Error(`${name} needs to open the latest version of Dateza first.`);
  if (status === "changed") throw new Error(`${name}'s encryption key changed. Check it in the chat first.`);
  state.remember([partner]);
  return sealText(state.keys[state.keys.length - 1], keyToUse(state, partner)!, text, context, random);
}

export const sealMessage = (message: Omit<StoredText, "body"> & { client_id: string }, partner: Partner, name: string, text: string) =>
  seal(partner, name, text, messageContext(message));

export const sealMessageEdit = (
  message: Omit<StoredText, "body"> & { client_id: string },
  nextEditVersion: number,
  partner: Partner,
  name: string,
  text: string
) => seal(partner, name, text, messageEditContext(message, nextEditVersion));

export const sealNote = (myId: string, partner: Partner, name: string, text: string) => seal(partner, name, text, noteContext(myId, partner.id));

/** Whether a locked message still uses both people's current keys. If not, the server will not accept it. */
export function usesCurrentKeys(body: string, partner: Partner): boolean {
  const state = useEncryption.getState();
  const envelope = parseEnvelope(body);
  return !!state.keys.length && envelope.senderKey === publicKeyOf(state.keys[state.keys.length - 1]) && envelope.recipientKey === keyToUse(state, partner);
}

export const lockPhoto = (photo: Uint8Array) => sealPhoto(photo, random);
export const lockVoice = (audio: Uint8Array) => sealVoice(audio, random);
