// A member's own keys: created once, restored with the recovery code, or replaced when the code is lost.
// Storage, network and randomness are passed in, so every path can be tested in Node.

import { newPrivateKey, newRecoveryCode, openBackup, publicKeyOf, sealBackup, type RandomBytes } from "./core.ts";

/** What this device keeps. The last key is the current one; older ones only open older messages. */
export interface KeyRecord {
  keys: string[];
  code: string | null;
  /** The member confirmed that they wrote the code down. */
  codeSaved: boolean;
  /** Saved here, but the server has not confirmed it yet. */
  pending: boolean;
}

export interface AccountDeps {
  load: () => Promise<KeyRecord | null>;
  save: (record: KeyRecord) => Promise<void>;
  remove: () => Promise<void>;
  fetchServer: () => Promise<{ public_keys: string[]; backup: string | null }>;
  putServer: (body: { public_key: string; backup: string; replaces: string | null }) => Promise<"saved" | "conflict">;
  random: RandomBytes;
}

export type Account = { status: "ready"; record: KeyRecord } | { status: "needs-code"; record: KeyRecord | null };

const currentPublicKey = (record: KeyRecord | null) => (record ? publicKeyOf(record.keys[record.keys.length - 1]) : null);
const lastOf = (list: string[]) => (list.length ? list[list.length - 1] : null);

async function publish(userId: string, deps: AccountDeps, keys: string[], code: string, replaces: string | null, replaceMissing: boolean): Promise<Account> {
  const record: KeyRecord = { keys, code, codeSaved: false, pending: true };
  // On the device first: a key the server knows but nobody holds would make messages unreadable for good.
  await deps.save(record);
  const result = await deps.putServer({ public_key: currentPublicKey(record)!, backup: sealBackup(code, userId, keys, deps.random), replaces });
  if (result === "conflict") return openAccount(userId, deps, replaceMissing); // another device was faster
  const confirmed = { ...record, pending: false };
  await deps.save(confirmed);
  return { status: "ready", record: confirmed };
}

/**
 * Finds this member's keys, creating the first ones if they have none.
 * `replaceMissing` (live demos only) makes a new key instead of asking for a recovery code.
 */
export async function openAccount(userId: string, deps: AccountDeps, replaceMissing = false): Promise<Account> {
  let record = await deps.load();
  const current = lastOf((await deps.fetchServer()).public_keys);

  if (record && currentPublicKey(record) === current) {
    if (record.pending) await deps.save((record = { ...record, pending: false }));
    return { status: "ready", record };
  }
  if (!current) {
    return publish(userId, deps, record?.keys ?? [newPrivateKey(deps.random)], record?.code ?? newRecoveryCode(deps.random), null, replaceMissing);
  }
  if (record?.pending) {
    // Another device set the key first, so nobody ever used this one.
    record = record.keys.length > 1 ? { ...record, keys: record.keys.slice(0, -1), code: null, pending: false } : null;
    await (record ? deps.save(record) : deps.remove());
  }
  if (replaceMissing) return resetAccount(userId, deps, true);
  return { status: "needs-code", record };
}

/** Throws an Error with a message for the member if the code does not work. */
export async function restoreAccount(userId: string, code: string, deps: AccountDeps): Promise<Account> {
  const server = await deps.fetchServer();
  let keys: string[];
  try {
    keys = openBackup(code, userId, server.backup ?? "");
  } catch {
    throw new Error("That recovery code is not right. Check it and try again.");
  }
  const current = lastOf(server.public_keys);
  if (!keys.length || publicKeyOf(keys[keys.length - 1]) !== current) {
    throw new Error("That code belongs to an older key. Use the newest recovery code.");
  }
  // Keep keys only this device has: they open messages the backup cannot.
  const local = await deps.load();
  const extra = (local?.pending ? local.keys.slice(0, -1) : local?.keys ?? []).filter(key => !keys.includes(key));
  const record: KeyRecord = { keys: [...extra, ...keys], code, codeSaved: true, pending: false };
  await deps.save(record);
  if (extra.length) {
    // Only improves the backup, so a failure must not undo a successful restore.
    await deps.putServer({ public_key: current, backup: sealBackup(code, userId, record.keys, deps.random), replaces: current }).catch(() => {});
  }
  return { status: "ready", record };
}

/** "I lost my code": a new key and a new code. Messages locked with keys this device does not have stay unreadable. */
export async function resetAccount(userId: string, deps: AccountDeps, replaceMissing = false): Promise<Account> {
  const current = lastOf((await deps.fetchServer()).public_keys);
  const local = await deps.load();
  return publish(userId, deps, [...(local?.keys ?? []), newPrivateKey(deps.random)], newRecoveryCode(deps.random), current, replaceMissing);
}
