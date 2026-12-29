import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Switch, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { ArrowLeft, Download, LogOut, PauseCircle, ShieldCheck, Trash2 } from "lucide-react-native";
import {
  acceptCurrentPolicies,
  cancelAccountDeletion,
  deactivateAccount,
  exportAccountData,
  getAccountStatus,
  logoutAllDevices,
  reactivateAccount,
  requestAccountDeletion,
  updatePrivacySettings,
  type AccountStatusResponse,
} from "@/lib/accountApi";
import {
  listBlockedMembers,
  listMutedMembers,
  listMyAppeals,
  submitAppeal,
  unblockMember,
  unmuteMember,
  type BlockedMember,
  type MutedMember,
  type SafetyAppeal,
} from "@/lib/safetyApi";
import { IS_WEB } from "@/lib/config";
import { useAppStore } from "@/lib/store";
import type { PrivacySettings } from "@/lib/types";

export default function PrivacyAccountScreen() {
  const { signOut, refreshProfile, user, isDemo } = useAppStore();
  const [data, setData] = useState<AccountStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deletePassword, setDeletePassword] = useState("");
  const [showDeleteForm, setShowDeleteForm] = useState(false);
  const [blocks, setBlocks] = useState<BlockedMember[]>([]);
  const [mutes, setMutes] = useState<MutedMember[]>([]);
  const [appeals, setAppeals] = useState<SafetyAppeal[]>([]);
  const [appealReason, setAppealReason] = useState("");
  const [appealType, setAppealType] = useState<"account_status" | "moderation_item">("account_status");

  const load = useCallback(async () => {
    if (isDemo || user?.is_demo) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const status = await getAccountStatus();
      setData(status);
      const [bRes, mRes, aRes] = await Promise.all([
        listBlockedMembers().catch(() => ({ blocks: [] })),
        listMutedMembers().catch(() => ({ mutes: [] })),
        listMyAppeals().catch(() => ({ appeals: [] })),
      ]);
      setBlocks(bRes.blocks);
      setMutes(mRes.mutes);
      setAppeals(aRes.appeals);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load account settings.");
    } finally {
      setLoading(false);
    }
  }, [isDemo, user?.is_demo]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/profile");
  };

  const togglePrivacy = async (key: keyof PrivacySettings, value: boolean) => {
    if (!data) return;
    setError(null);
    setNotice(null);
    const prev = data.privacy_settings;
    setData({ ...data, privacy_settings: { ...prev, [key]: value } });
    try {
      const updated = await updatePrivacySettings({ [key]: value });
      setData((cur) => (cur ? { ...cur, privacy_settings: updated.privacy_settings } : cur));
    } catch (e) {
      setData((cur) => (cur ? { ...cur, privacy_settings: prev } : cur));
      setError(e instanceof Error ? e.message : "Could not save privacy setting.");
    }
  };

  const handleExport = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const archive = await exportAccountData();
      if (IS_WEB && typeof window !== "undefined") {
        const blob = new Blob([JSON.stringify(archive, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "dateza-account-export.json";
        link.click();
        URL.revokeObjectURL(url);
        setNotice("Your account export (dateza-account-export.json) has been downloaded.");
      } else {
        setNotice(`Account export ready (${Object.keys(archive).length} sections generated).`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not export account data.");
    } finally {
      setBusy(false);
    }
  };

  const handleLogoutAll = async () => {
    setBusy(true);
    setError(null);
    try {
      await logoutAllDevices();
      await signOut();
      router.replace("/auth/sign-in");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not sign out of all devices.");
      setBusy(false);
    }
  };

  const handleDeactivateToggle = async () => {
    if (!data) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (data.deactivated) {
        await reactivateAccount();
        await refreshProfile();
        await load();
        setNotice("Your account is active again.");
      } else {
        await deactivateAccount();
        await signOut();
        router.replace("/auth/sign-in");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update account status.");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRequest = async () => {
    if (!deletePassword) {
      setError("Enter your current password to confirm account deletion.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await requestAccountDeletion(deletePassword);
      await signOut();
      router.replace("/auth/sign-in");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not schedule account deletion.");
      setBusy(false);
    }
  };

  const handleCancelDeletion = async () => {
    setBusy(true);
    setError(null);
    try {
      await cancelAccountDeletion();
      await refreshProfile();
      await load();
      setNotice("Scheduled account deletion has been cancelled.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not cancel deletion.");
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptPolicies = async () => {
    if (!data) return;
    setBusy(true);
    setError(null);
    try {
      const consents = await acceptCurrentPolicies(data.consents.required.terms, data.consents.required.privacy);
      setData((cur) => (cur ? { ...cur, consents } : cur));
      await refreshProfile();
      setNotice("Policy acceptance recorded.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not record policy acceptance.");
    } finally {
      setBusy(false);
    }
  };

  const handleUnblock = async (userId: string) => {
    setBusy(true);
    setError(null);
    try {
      await unblockMember(userId);
      setBlocks((prev) => prev.filter((b) => b.user_id !== userId));
      setNotice("Member unblocked.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not unblock member.");
    } finally {
      setBusy(false);
    }
  };

  const handleUnmute = async (userId: string) => {
    setBusy(true);
    setError(null);
    try {
      await unmuteMember(userId);
      setMutes((prev) => prev.filter((m) => m.user_id !== userId));
      setNotice("Member unmuted.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not unmute member.");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitAppeal = async () => {
    if (appealReason.trim().length < 10) {
      setError("Please describe your appeal in at least 10 characters.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await submitAppeal({ target_type: appealType, reason: appealReason.trim() });
      setAppeals((prev) => [created, ...prev]);
      setAppealReason("");
      setNotice("Your appeal has been submitted for human staff review.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not submit appeal.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <View className="flex-row items-center justify-between px-4 py-3 border-b border-white/5">
        <Pressable onPress={handleBack} hitSlop={12} className="w-10 h-10 rounded-full items-center justify-center active:bg-white/5">
          <ArrowLeft size={24} color="#FFFFFF" />
        </Pressable>
        <Text className="text-white font-display font-bold text-lg flex-1 text-center pr-10">
          Privacy & Account
        </Text>
        <View className="w-10" />
      </View>

      <ScrollView className="flex-1 px-5 py-5" contentContainerStyle={{ paddingBottom: 48 }} showsVerticalScrollIndicator={false}>
        {isDemo || user?.is_demo ? (
          <View className="bg-bg-surface/40 border border-white/10 rounded-2xl p-5">
            <Text className="text-white font-sans font-semibold text-base mb-1">Demo Account</Text>
            <Text className="text-text-secondary font-sans text-[13px] leading-5">
              Account privacy, data export, and deletion controls are only available for registered member accounts.
            </Text>
          </View>
        ) : loading ? (
          <View className="py-16 items-center">
            <ActivityIndicator color="#7C5CFF" />
          </View>
        ) : (
          <>
            {notice ? (
              <View accessibilityRole="alert" accessibilityLiveRegion="polite" className="bg-primary/15 border border-primary/30 rounded-xl px-4 py-3 mb-4">
                <Text className="text-white font-sans text-[13px]">{notice}</Text>
              </View>
            ) : null}
            {error ? (
              <View accessibilityRole="alert" accessibilityLiveRegion="polite" className="bg-like/15 border border-like/30 rounded-xl px-4 py-3 mb-4">
                <Text className="text-like font-sans text-[13px]">{error}</Text>
              </View>
            ) : null}

            {data ? (
              <>
                {/* Verification Status (Truthful, Non-Conflated) */}
                <Text className="text-text-secondary font-display text-[12px] font-bold uppercase tracking-wider mb-3 pl-1">
                  Verification Status
                </Text>
                <View className="bg-bg-surface/35 border border-white/5 rounded-2xl p-4 mb-5">
                  <View className="flex-row items-center mb-2">
                    <ShieldCheck size={18} color="#7C5CFF" />
                    <Text className="text-white font-sans font-semibold text-[15px] ml-2">Account Checks</Text>
                  </View>
                  <Text className="text-text-secondary font-sans text-[13px] leading-5">
                    Email: <Text className="text-white">{data.verification.email_verified ? "Verified" : "Not verified"}</Text>
                  </Text>
                  <Text className="text-text-secondary font-sans text-[13px] leading-5">
                    Age assurance: <Text className="text-white">{data.verification.age_assurance_status.replace("_", " ")}</Text>
                  </Text>
                  <Text className="text-text-secondary font-sans text-[13px] leading-5">
                    Identity verification: <Text className="text-white">{data.verification.identity_status}</Text>
                  </Text>
                  {!data.verification.provider_configured ? (
                    <Text className="text-text-secondary font-sans text-[12px] mt-2 leading-4">
                      External identity verification is not enabled yet. Dateza never displays a verified identity badge without verified evidence.
                    </Text>
                  ) : null}
                </View>

                {/* Privacy Controls */}
                <Text className="text-text-secondary font-display text-[12px] font-bold uppercase tracking-wider mb-3 pl-1">
                  Privacy Controls
                </Text>
                {(
                  [
                    ["discoverable", "Show me in Discovery", "Allow eligible members to discover your profile."],
                    ["show_online_status", "Show Online Status", "Display when you are actively online to matches."],
                    ["show_city", "Show City on Profile", "Display your city to other members."],
                    ["read_receipts", "Send Read Receipts", "Let matches see when you have read their messages."],
                    ["stories_matches_only", "Limit Stories to Active Matches", "Only show your statuses to members you have mutually matched with."],
                    ["recommendation_personalization", "Improve Recommendations", "Use your discovery impressions and match outcomes (never private chats) to improve recommendations."],
                    ["allow_calls", "Allow Audio & Video Calls", "Let active matches invite you to WebRTC audio or video calls."],
                    ["call_relay_only", "Relay Calls Only (Hide IP)", "Force calls through TURN relay servers to prevent peer IP disclosure. Requires server TURN configuration."],
                  ] as [keyof PrivacySettings, string, string][]
                ).map(([key, title, subtitle]) => (
                  <View
                    key={key}
                    className="flex-row items-center justify-between bg-bg-surface/35 border border-white/5 px-4 py-3.5 rounded-2xl mb-3"
                  >
                    <View className="flex-1 pr-3">
                      <Text className="text-white font-sans font-semibold text-[15px]">{title}</Text>
                      <Text className="text-text-secondary font-sans text-[12px] mt-0.5">{subtitle}</Text>
                    </View>
                    <Switch
                      value={
                        key === "stories_matches_only" || key === "call_relay_only"
                          ? data.privacy_settings[key] === true
                          : data.privacy_settings[key] !== false
                      }
                      onValueChange={(val) => void togglePrivacy(key, val)}
                      trackColor={{ false: "#2A1F47", true: "#7C5CFF" }}
                      thumbColor="#FFFFFF"
                    />
                  </View>
                ))}

                {/* Blocked & Muted Members */}
                <Text className="text-text-secondary font-display text-[12px] font-bold uppercase tracking-wider mb-3 mt-4 pl-1">
                  Safety Controls (Blocked & Muted)
                </Text>
                <View className="bg-bg-surface/35 border border-white/5 rounded-2xl p-4 mb-4">
                  <Text className="text-white font-sans font-semibold text-[14px] mb-2">
                    Blocked Members ({blocks.length})
                  </Text>
                  {blocks.length === 0 ? (
                    <Text className="text-text-secondary font-sans text-[12px] mb-3">No blocked members.</Text>
                  ) : (
                    blocks.map((b) => (
                      <View key={b.user_id} className="flex-row items-center justify-between py-2 border-b border-white/5">
                        <Text className="text-white font-sans text-[13px]">{b.name || b.user_id}</Text>
                        <Pressable
                          disabled={busy}
                          onPress={() => void handleUnblock(b.user_id)}
                          className="px-3 py-1.5 rounded-lg bg-white/10"
                        >
                          <Text className="text-white font-sans text-[12px] font-semibold">Unblock</Text>
                        </Pressable>
                      </View>
                    ))
                  )}

                  <Text className="text-white font-sans font-semibold text-[14px] mt-3 mb-2">
                    Muted / Hidden Members ({mutes.length})
                  </Text>
                  {mutes.length === 0 ? (
                    <Text className="text-text-secondary font-sans text-[12px]">No muted or hidden members.</Text>
                  ) : (
                    mutes.map((m) => (
                      <View key={m.user_id} className="flex-row items-center justify-between py-2 border-b border-white/5">
                        <Text className="text-white font-sans text-[13px]">{m.name || m.user_id} ({m.kind})</Text>
                        <Pressable
                          disabled={busy}
                          onPress={() => void handleUnmute(m.user_id)}
                          className="px-3 py-1.5 rounded-lg bg-white/10"
                        >
                          <Text className="text-white font-sans text-[12px] font-semibold">Unmute</Text>
                        </Pressable>
                      </View>
                    ))
                  )}
                </View>

                {/* Moderation & Account Appeals */}
                <Text className="text-text-secondary font-display text-[12px] font-bold uppercase tracking-wider mb-3 mt-2 pl-1">
                  Moderation Appeals
                </Text>
                <View className="bg-bg-surface/35 border border-white/5 rounded-2xl p-4 mb-4">
                  <Text className="text-text-secondary font-sans text-[12px] leading-4 mb-3">
                    Believe a moderation decision or account restriction was a mistake? Submit an appeal for human staff review.
                  </Text>
                  <View className="flex-row gap-2 mb-3">
                    {(
                      [
                        ["account_status", "Account restriction"],
                        ["moderation_item", "Content quarantine"],
                      ] as const
                    ).map(([t, label]) => (
                      <Pressable
                        key={t}
                        onPress={() => setAppealType(t)}
                        className="px-3 py-1.5 rounded-full border"
                        style={{
                          backgroundColor: appealType === t ? "rgba(124,92,255,0.25)" : "rgba(255,255,255,0.05)",
                          borderColor: appealType === t ? "#7C5CFF" : "rgba(255,255,255,0.1)",
                        }}
                      >
                        <Text className="text-white text-[12px] font-semibold">{label}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <TextInput
                    value={appealReason}
                    onChangeText={setAppealReason}
                    placeholder="Explain why you think this decision should be reviewed (10–1,000 chars)"
                    placeholderTextColor="#9A8FB8"
                    multiline
                    maxLength={1000}
                    className="bg-bg-base/70 border border-white/10 rounded-xl px-3 py-2.5 text-white font-sans text-[13px] mb-3"
                    style={{ minHeight: 72, textAlignVertical: "top" }}
                  />
                  <Pressable
                    disabled={busy || appealReason.trim().length < 10}
                    onPress={() => void handleSubmitAppeal()}
                    className="bg-primary py-2.5 rounded-xl items-center"
                    style={{ opacity: busy || appealReason.trim().length < 10 ? 0.5 : 1 }}
                  >
                    <Text className="text-white font-sans font-semibold text-[13px]">Submit Appeal for Review</Text>
                  </Pressable>
                  {appeals.length > 0 ? (
                    <View className="mt-4 pt-3 border-t border-white/10">
                      <Text className="text-white font-sans font-semibold text-[13px] mb-2">Your Appeals</Text>
                      {appeals.map((ap) => (
                        <View key={ap.id} className="mb-2 pb-2 border-b border-white/5">
                          <Text className="text-white font-sans text-[12px] font-semibold">
                            {ap.target_type.replace("_", " ")} · {ap.status.toUpperCase()}
                          </Text>
                          <Text className="text-text-secondary font-sans text-[12px]">{ap.reason}</Text>
                          {ap.review_note ? (
                            <Text className="text-primary font-sans text-[11px] mt-1">Staff note: {ap.review_note}</Text>
                          ) : null}
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>

                {/* Policy Consents */}
                {data.consents.needs_reacceptance ? (
                  <View className="bg-primary/15 border border-primary/35 rounded-2xl p-4 my-3">
                    <Text className="text-white font-sans font-semibold text-[14px] mb-1">
                      Updated Policies Require Acceptance
                    </Text>
                    <Text className="text-text-secondary font-sans text-[12px] mb-3">
                      Terms ({data.consents.required.terms}) and Privacy Policy ({data.consents.required.privacy}).
                    </Text>
                    <Pressable
                      onPress={() => void handleAcceptPolicies()}
                      disabled={busy}
                      className="bg-primary py-2.5 px-4 rounded-xl items-center"
                    >
                      <Text className="text-white font-sans font-semibold text-[14px]">Accept Updated Policies</Text>
                    </Pressable>
                  </View>
                ) : null}

                {/* Sessions & Data */}
                <Text className="text-text-secondary font-display text-[12px] font-bold uppercase tracking-wider mb-3 mt-4 pl-1">
                  Sessions & Data
                </Text>
                <Pressable
                  onPress={() => void handleExport()}
                  disabled={busy}
                  className="flex-row items-center justify-center bg-bg-surface/40 border border-white/10 px-4 py-3.5 rounded-2xl mb-3 active:bg-bg-surface/60"
                >
                  <Download size={16} color="#FFFFFF" />
                  <Text className="text-white font-sans font-semibold text-[14px] ml-2">Export My Account Data</Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleLogoutAll()}
                  disabled={busy}
                  className="flex-row items-center justify-center bg-bg-surface/40 border border-white/10 px-4 py-3.5 rounded-2xl mb-3 active:bg-bg-surface/60"
                >
                  <LogOut size={16} color="#FFFFFF" />
                  <Text className="text-white font-sans font-semibold text-[14px] ml-2">Sign Out of All Devices</Text>
                </Pressable>

                {/* Account Lifecycle */}
                <Text className="text-text-secondary font-display text-[12px] font-bold uppercase tracking-wider mb-3 mt-4 pl-1">
                  Account Lifecycle
                </Text>
                {data.status === "pending_deletion" ? (
                  <View className="bg-like/10 border border-like/30 rounded-2xl p-4 mb-3">
                    <Text className="text-white font-sans font-semibold text-[15px] mb-1">
                      Deletion Scheduled
                    </Text>
                    <Text className="text-text-secondary font-sans text-[12px] mb-3">
                      Scheduled for purge on {data.deletion_scheduled_for ? new Date(data.deletion_scheduled_for).toLocaleDateString() : "soon"}.
                    </Text>
                    <Pressable
                      onPress={() => void handleCancelDeletion()}
                      disabled={busy}
                      className="bg-primary py-3 rounded-xl items-center"
                    >
                      <Text className="text-white font-sans font-semibold text-[14px]">Cancel Account Deletion</Text>
                    </Pressable>
                  </View>
                ) : (
                  <>
                    <Pressable
                      onPress={() => void handleDeactivateToggle()}
                      disabled={busy}
                      className="flex-row items-center justify-center bg-bg-surface/40 border border-white/10 px-4 py-3.5 rounded-2xl mb-3 active:bg-bg-surface/60"
                    >
                      <PauseCircle size={16} color="#FFFFFF" />
                      <Text className="text-white font-sans font-semibold text-[14px] ml-2">
                        {data.deactivated ? "Reactivate Account" : "Deactivate Account"}
                      </Text>
                    </Pressable>

                    {!showDeleteForm ? (
                      <Pressable
                        onPress={() => setShowDeleteForm(true)}
                        disabled={busy}
                        className="flex-row items-center justify-center bg-like/10 border border-like/25 px-4 py-3.5 rounded-2xl active:bg-like/20"
                      >
                        <Trash2 size={16} color="#FF2E6E" />
                        <Text className="text-like font-sans font-semibold text-[14px] ml-2">Request Account Deletion</Text>
                      </Pressable>
                    ) : (
                      <View className="bg-like/10 border border-like/30 rounded-2xl p-4">
                        <Text className="text-white font-sans font-semibold text-[14px] mb-1">
                          Confirm Account Deletion
                        </Text>
                        <Text className="text-text-secondary font-sans text-[12px] mb-3 leading-4">
                          Your profile will be hidden immediately and permanently purged after the grace window unless you sign in to cancel.
                        </Text>
                        <TextInput
                          value={deletePassword}
                          onChangeText={setDeletePassword}
                          placeholder="Enter current password"
                          placeholderTextColor="#6F648A"
                          secureTextEntry
                          className="bg-bg-base/80 border border-white/10 rounded-xl px-3.5 py-3 text-white font-sans text-[14px] mb-3"
                        />
                        <View className="flex-row gap-2">
                          <Pressable
                            onPress={() => { setShowDeleteForm(false); setDeletePassword(""); }}
                            className="flex-1 bg-bg-surface/60 py-3 rounded-xl items-center"
                          >
                            <Text className="text-white font-sans font-medium text-[14px]">Cancel</Text>
                          </Pressable>
                          <Pressable
                            onPress={() => void handleDeleteRequest()}
                            disabled={busy}
                            className="flex-1 bg-like py-3 rounded-xl items-center"
                          >
                            <Text className="text-white font-sans font-semibold text-[14px]">Confirm Delete</Text>
                          </Pressable>
                        </View>
                      </View>
                    )}
                  </>
                )}
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
