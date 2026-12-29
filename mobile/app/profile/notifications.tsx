import React, { useCallback, useEffect, useState } from "react";
import { View, Text, Pressable, ScrollView, Switch, ActivityIndicator } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import {
  ArrowLeft,
  Bell,
  BellOff,
  Eye,
  Globe,
  Heart,
  Image as ImageIcon,
  MessageSquare,
  Smartphone,
  Trash2,
  UserCheck,
} from "lucide-react-native";
import { useAppStore } from "@/lib/store";
import { IS_WEB } from "@/lib/config";
import {
  fetchServerNotificationPrefs,
  listPushDevices,
  removePushDevice,
  updateServerNotificationPrefs,
  type PushDeviceRecord,
  type ServerNotificationPrefs,
} from "@/lib/notificationsApi";
import { useNotificationStore } from "@/lib/notificationStore";
import { isWebPushCapable, registerNativePushDevice, registerWebPushDevice } from "@/lib/pushRegistration";

const DEFAULT_SERVER_PREFS: ServerNotificationPrefs = {
  new_message: true,
  new_match: true,
  new_like: true,
  calls: true,
  private_photo_share: true,
  security_alert: true,
  moderation_update: true,
  push_enabled: true,
  web_push_enabled: false,
  quiet_mode: false,
  show_previews: false,
};

export default function NotificationSettingsScreen() {
  const user = useAppStore((s) => s.user);
  const accountId = user?.id;
  const updateLocalPrefs = useNotificationStore((s) => s.updatePrefs);

  const [prefs, setPrefs] = useState<ServerNotificationPrefs>(DEFAULT_SERVER_PREFS);
  const [devices, setDevices] = useState<PushDeviceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accountId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [prefRes, devRes] = await Promise.all([
        fetchServerNotificationPrefs(),
        listPushDevices().catch(() => ({ devices: [] })),
      ]);
      setPrefs(prefRes.preferences);
      setDevices(devRes.devices);
      updateLocalPrefs(accountId, {
        quietMode: prefRes.preferences.quiet_mode,
        matches: prefRes.preferences.new_match,
        messages: prefRes.preferences.new_message,
        likes: prefRes.preferences.new_like,
        showMessagePreview: prefRes.preferences.show_previews,
        browserNotifications: prefRes.preferences.web_push_enabled,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load notification settings.");
    } finally {
      setLoading(false);
    }
  }, [accountId, updateLocalPrefs]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/profile");
  };

  const toggle = async (key: keyof ServerNotificationPrefs, value: boolean) => {
    setStatusMessage(null);
    setError(null);
    const prev = prefs;
    setPrefs({ ...prefs, [key]: value });
    try {
      const res = await updateServerNotificationPrefs({ [key]: value });
      setPrefs(res.preferences);
      updateLocalPrefs(accountId, {
        quietMode: res.preferences.quiet_mode,
        matches: res.preferences.new_match,
        messages: res.preferences.new_message,
        likes: res.preferences.new_like,
        showMessagePreview: res.preferences.show_previews,
        browserNotifications: res.preferences.web_push_enabled,
      });
    } catch (e) {
      setPrefs(prev);
      setError(e instanceof Error ? e.message : "Could not save notification preference.");
    }
  };

  const handleEnablePush = async () => {
    setBusy(true);
    setStatusMessage(null);
    setError(null);
    try {
      const outcome = IS_WEB ? await registerWebPushDevice() : await registerNativePushDevice();
      if (outcome.status === "registered") {
        await updateServerNotificationPrefs(
          outcome.provider === "web_push" ? { web_push_enabled: true } : { push_enabled: true }
        );
        await load();
        setStatusMessage("Push notifications enabled for this device.");
      } else {
        setStatusMessage(outcome.reason);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not register this device for push notifications.");
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveDevice = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await removePushDevice(id);
      setDevices((prev) => prev.filter((d) => d.id !== id));
      setStatusMessage("Push device removed.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not remove device.");
    } finally {
      setBusy(false);
    }
  };

  const renderToggleRow = (opts: {
    icon: React.ComponentType<{ size?: number; color?: string }>;
    iconColor?: string;
    title: string;
    subtitle: string;
    value: boolean;
    onValueChange: (val: boolean) => void;
    disabled?: boolean;
  }) => {
    const Icon = opts.icon;
    return (
      <View
        className={`flex-row items-center justify-between bg-bg-surface/35 border border-white/5 px-4 py-4 rounded-2xl mb-3 ${
          opts.disabled ? "opacity-45" : ""
        }`}
      >
        <View className="flex-row items-center flex-1 pr-3">
          <View className="w-10 h-10 bg-primary/10 rounded-xl items-center justify-center mr-3.5">
            <Icon size={18} color={opts.iconColor ?? "#7C5CFF"} />
          </View>
          <View className="flex-1">
            <Text className="text-white font-sans font-semibold text-[15px]">{opts.title}</Text>
            <Text className="text-text-secondary font-sans text-[12px] mt-0.5 leading-4">
              {opts.subtitle}
            </Text>
          </View>
        </View>
        <Switch
          value={opts.value}
          onValueChange={opts.onValueChange}
          disabled={opts.disabled}
          trackColor={{ false: "#2A1F47", true: "#7C5CFF" }}
          thumbColor="#FFFFFF"
        />
      </View>
    );
  };

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <View className="flex-row items-center justify-between px-4 py-3 border-b border-white/5">
        <Pressable
          onPress={handleBack}
          hitSlop={{ top: 15, bottom: 15, left: 15, right: 15 }}
          className="w-10 h-10 rounded-full items-center justify-center active:bg-white/5"
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={24} color="#FFFFFF" />
        </Pressable>
        <Text className="text-white font-display font-bold text-lg flex-1 text-center pr-10">
          Notification Settings
        </Text>
        <View className="w-10" />
      </View>

      <ScrollView
        className="flex-1 px-5 py-5"
        contentContainerStyle={{ paddingBottom: 48 }}
        showsVerticalScrollIndicator={false}
      >
        {loading ? (
          <View className="py-16 items-center">
            <ActivityIndicator color="#7C5CFF" />
          </View>
        ) : (
          <>
            {error ? (
              <View className="bg-like/15 border border-like/30 rounded-xl px-4 py-3 mb-4">
                <Text className="text-like font-sans text-[13px]">{error}</Text>
              </View>
            ) : null}
            {statusMessage ? (
              <View className="bg-primary/15 border border-primary/30 rounded-xl px-4 py-3 mb-4">
                <Text className="text-white font-sans text-[13px]">{statusMessage}</Text>
              </View>
            ) : null}

            <Text className="text-text-secondary font-display text-[12px] font-bold uppercase tracking-wider mb-3 pl-1">
              Focus & Push Privacy
            </Text>
            {renderToggleRow({
              icon: BellOff,
              iconColor: prefs.quiet_mode ? "#FF2E6E" : "#7C5CFF",
              title: "Quiet Mode",
              subtitle: "Pause non-security push alerts while keeping your Notification Center updated.",
              value: prefs.quiet_mode,
              onValueChange: (val) => void toggle("quiet_mode", val),
            })}
            {renderToggleRow({
              icon: Eye,
              title: "E2EE Privacy (Generic Push Alerts)",
              subtitle: "Push notifications never include decrypted chat text, keys, or private photos.",
              value: !prefs.show_previews,
              onValueChange: (val) => void toggle("show_previews", !val),
            })}

            <Text className="text-text-secondary font-display text-[12px] font-bold uppercase tracking-wider mb-3 mt-4 pl-1">
              Categories
            </Text>
            {renderToggleRow({
              icon: UserCheck,
              title: "New Mutual Matches",
              subtitle: "Alert when both members like each other.",
              value: prefs.new_match,
              onValueChange: (val) => void toggle("new_match", val),
            })}
            {renderToggleRow({
              icon: MessageSquare,
              title: "New Messages",
              subtitle: "Alert when a match sends a new encrypted message or voice note.",
              value: prefs.new_message,
              onValueChange: (val) => void toggle("new_message", val),
            })}
            {renderToggleRow({
              icon: Heart,
              iconColor: "#FF2E6E",
              title: "New Likes",
              subtitle: "Alert when an eligible member likes your profile.",
              value: prefs.new_like,
              onValueChange: (val) => void toggle("new_like", val),
            })}
            {renderToggleRow({
              icon: ImageIcon,
              title: "Private Photo Shares",
              subtitle: "Alert when a match shares their private album with you.",
              value: prefs.private_photo_share,
              onValueChange: (val) => void toggle("private_photo_share", val),
            })}
            {renderToggleRow({
              icon: Bell,
              title: "Push Delivery Enabled",
              subtitle: "Deliver alerts to your registered mobile or browser devices.",
              value: prefs.push_enabled,
              onValueChange: (val) => void toggle("push_enabled", val),
            })}

            <Text className="text-text-secondary font-display text-[12px] font-bold uppercase tracking-wider mb-3 mt-4 pl-1">
              Registered Devices ({devices.length})
            </Text>
            <View className="bg-bg-surface/35 border border-white/5 rounded-2xl p-4 mb-4">
              <Pressable
                disabled={busy || (IS_WEB && !isWebPushCapable())}
                onPress={() => void handleEnablePush()}
                className="flex-row items-center justify-center bg-primary px-4 py-3 rounded-xl mb-3"
                style={{ opacity: busy || (IS_WEB && !isWebPushCapable()) ? 0.5 : 1 }}
              >
                {IS_WEB ? <Globe size={16} color="#FFFFFF" /> : <Smartphone size={16} color="#FFFFFF" />}
                <Text className="text-white font-sans font-semibold text-[14px] ml-2">
                  {IS_WEB
                    ? isWebPushCapable()
                      ? "Register This Browser for Web Push"
                      : "Web Push Unsupported in This Browser"
                    : "Register This Device for Mobile Push"}
                </Text>
              </Pressable>

              {devices.length === 0 ? (
                <Text className="text-text-secondary font-sans text-[12px]">
                  No push devices registered for this account yet.
                </Text>
              ) : (
                devices.map((d) => (
                  <View key={d.id} className="flex-row items-center justify-between py-2.5 border-t border-white/5">
                    <View className="flex-1 pr-2">
                      <Text className="text-white font-sans font-semibold text-[13px]">
                        {d.device_label || `${d.platform.toUpperCase()} (${d.provider})`}
                      </Text>
                      <Text className="text-text-secondary font-sans text-[11px]">
                        {d.platform} · {d.provider}
                      </Text>
                    </View>
                    <Pressable
                      disabled={busy}
                      onPress={() => void handleRemoveDevice(d.id)}
                      accessibilityLabel="Remove push device"
                      className="p-2 rounded-lg bg-white/5"
                    >
                      <Trash2 size={15} color="#FF6B9A" />
                    </Pressable>
                  </View>
                ))
              )}
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
