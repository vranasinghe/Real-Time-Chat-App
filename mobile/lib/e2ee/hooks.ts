import { useCallback, useEffect } from "react";
import { useAppStore } from "../store";
import type { Message, Profile } from "../types";
import { type Partner, partnerStatus, readMessage, readNote, useEncryption } from "./index";

/** Mounted once, at the root: gets the member's keys ready as soon as the server lets them use dating features. */
export function useEncryptionSetup() {
  const user = useAppStore(s => s.user);
  const active = useAppStore(s => s.session && !s.isDemo && s.profileSetupComplete);
  const matches = useAppStore(s => s.matches);
  const setUpFor = useEncryption(s => s.userId);
  const vaultLoaded = useEncryption(s => s.vaultLoaded);
  const userId = active ? user?.id : undefined;
  const isDemo = !!user?.is_demo;

  useEffect(() => {
    if (userId && setUpFor !== userId) void useEncryption.getState().start(userId, isDemo);
  }, [userId, isDemo, setUpFor]);

  // Only once the saved keys are loaded, or a changed key would be taken for a first one.
  useEffect(() => {
    if (vaultLoaded && setUpFor === userId) useEncryption.getState().remember(matches.map(match => match.other_user));
  }, [vaultLoaded, setUpFor, userId, matches]);
}

/** Returns a function that opens a message with a match: its text, or null if this device cannot open it. */
export function useReadMessage() {
  const keys = useEncryption(s => s.keys);
  const trusted = useEncryption(s => s.trusted);
  const me = useAppStore(s => s.user?.id);
  return useCallback((message: Message, partner?: Partner) => readMessage({ keys, trusted }, message, me, partner), [keys, trusted, me]);
}

/** Returns a function that opens the note a member sent with their like: null if there is none or this device cannot open it. */
export function useReadNote() {
  const keys = useEncryption(s => s.keys);
  const trusted = useEncryption(s => s.trusted);
  const me = useAppStore(s => s.user?.id);
  return useCallback((from: Profile) => readNote({ keys, trusted }, from, me), [keys, trusted, me]);
}

export type ChatBlock = "loading" | "error" | "needs-code" | "no-key" | "changed";

/** Why the member cannot write to this person right now, or null if they can. */
export function useChatBlock(partner: Partner | undefined): ChatBlock | null {
  const offlineDemo = useAppStore(s => s.isDemo);
  const status = useEncryption(s => s.status);
  const trusted = useEncryption(s => s.trusted);
  if (offlineDemo || !partner) return null;
  if (status !== "ready") return status === "off" ? "loading" : status;
  const theirs = partnerStatus({ trusted }, partner);
  return theirs === "ok" ? null : theirs;
}
