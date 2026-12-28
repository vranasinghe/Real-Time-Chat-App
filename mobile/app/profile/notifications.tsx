import React, { useState } from "react";
import { View, Text, Pressable, ScrollView, Switch } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import {
  ArrowLeft,
  Bell,
  BellOff,
  Eye,
  Globe,
  Heart,
  MessageSquare,
  RotateCcw,
  Sparkles,
  UserCheck,
} from "lucide-react-native";
import { useAppStore } from "@/lib/store";
import { IS_WEB } from "@/lib/config";
import {
  getWebNotificationPermission,
  requestWebNotificationPermission,
  useNotificationStore,
  type NotificationPrefs,
} from "@/lib/notificationStore";

export default function NotificationSettingsScreen() {
  const user = useAppStore((s) => s.user);
  const accountId = user?.id;
  const accountState = useNotificationStore((s) => s.getAccountState(accountId));
  const updatePrefs = useNotificationStore((s) => s.updatePrefs);
  const resetPrefs = useNotificationStore((s) => s.resetPrefs);
  const clearDismissed = useNotificationStore((s) => s.clearDismissed);
  const pushLiveNotification = useNotificationStore((s) => s.pushLiveNotification);

  const [browserPermission, setBrowserPermission] = useState(() => getWebNotificationPermission());
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const { prefs } = accountState;

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/profile");
    }
  };

  const toggle = (key: keyof NotificationPrefs, value: boolean) => {
    setStatusMessage(null);
    updatePrefs(accountId, { [key]: value });
  };

  const handleBrowserToggle = async (value: boolean) => {
    setStatusMessage(null);
    if (!value) {
      updatePrefs(accountId, { browserNotifications: false });
      return;
    }
    const perm = await requestWebNotificationPermission();
    setBrowserPermission(perm);
    if (perm === "granted") {
      updatePrefs(accountId, { browserNotifications: true });
      setStatusMessage("Browser notifications enabled for background tabs.");
    } else if (perm === "denied") {
      updatePrefs(accountId, { browserNotifications: false });
      setStatusMessage("Browser permission is blocked. Enable notifications in your browser site settings.");
    } else {
      updatePrefs(accountId, { browserNotifications: false });
      setStatusMessage("Browser notification permission was not granted.");
    }
  };

  const handleTestBanner = () => {
    pushLiveNotification(
      accountId,
      {
        type: "message",
        title: "Dateza Notifications",
        body: prefs.showMessagePreview
          ? "Live alerts are working for your account!"
          : "You have a new message",
        avatar: user?.photos?.[0],
      },
      { force: true }
    );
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
        {user?.name ? (
          <Text className="text-text-secondary font-sans text-[13px] mb-5">
            Saved specifically for <Text className="text-white font-semibold">{user.name}</Text>.
          </Text>
        ) : null}

        {/* Quiet Mode */}
        <Text className="text-text-secondary font-display text-[12px] font-bold uppercase tracking-wider mb-3 pl-1">
          Focus
        </Text>
        {renderToggleRow({
          icon: BellOff,
          iconColor: prefs.quietMode ? "#FF2E6E" : "#7C5CFF",
          title: "Quiet Mode",
          subtitle: "Pause live pop-up banners and browser alerts while keeping your inbox updated.",
          value: prefs.quietMode,
          onValueChange: (val) => toggle("quietMode", val),
        })}

        {/* Activity Categories */}
        <Text className="text-text-secondary font-display text-[12px] font-bold uppercase tracking-wider mb-3 mt-4 pl-1">
          Activity Alerts
        </Text>
        {renderToggleRow({
          icon: UserCheck,
          title: "New Matches",
          subtitle: "Get notified when someone matches with you.",
          value: prefs.matches,
          onValueChange: (val) => toggle("matches", val),
        })}
        {renderToggleRow({
          icon: MessageSquare,
          title: "New Messages",
          subtitle: "Get alerted when a match sends you a chat message or photo.",
          value: prefs.messages,
          onValueChange: (val) => toggle("messages", val),
        })}
        {renderToggleRow({
          icon: Heart,
          iconColor: "#FF2E6E",
          title: "New Likes",
          subtitle: "Know when someone likes your profile.",
          value: prefs.likes,
          onValueChange: (val) => toggle("likes", val),
        })}

        {/* Delivery & Privacy */}
        <Text className="text-text-secondary font-display text-[12px] font-bold uppercase tracking-wider mb-3 mt-4 pl-1">
          Delivery & Privacy
        </Text>
        {renderToggleRow({
          icon: Bell,
          title: "In-App Live Banners",
          subtitle: "Show an interactive banner at the top of the screen when new activity arrives.",
          value: prefs.inAppBanners,
          onValueChange: (val) => toggle("inAppBanners", val),
          disabled: prefs.quietMode,
        })}
        {renderToggleRow({
          icon: Eye,
          title: "Show Message Preview",
          subtitle: "Display message text inside notifications. Turn off for extra privacy.",
          value: prefs.showMessagePreview,
          onValueChange: (val) => toggle("showMessagePreview", val),
        })}
        {IS_WEB && browserPermission !== "unsupported"
          ? renderToggleRow({
              icon: Globe,
              title: "Browser Notifications",
              subtitle:
                browserPermission === "denied"
                  ? "Blocked in browser settings — allow notifications for this site to enable."
                  : "Show desktop notifications when this tab is in the background.",
              value: prefs.browserNotifications && browserPermission === "granted",
              onValueChange: handleBrowserToggle,
              disabled: prefs.quietMode,
            })
          : null}

        {statusMessage ? (
          <View className="bg-primary/15 border border-primary/30 rounded-xl px-4 py-3 mb-4">
            <Text className="text-white font-sans text-[13px]">{statusMessage}</Text>
          </View>
        ) : null}

        {/* Actions */}
        <View className="mt-4 gap-3">
          <Pressable
            onPress={handleTestBanner}
            className="flex-row items-center justify-center bg-primary px-4 py-3.5 rounded-2xl active:opacity-85"
          >
            <Sparkles size={17} color="#FFFFFF" />
            <Text className="text-white font-sans font-semibold text-[15px] ml-2">
              Send Test Notification
            </Text>
          </Pressable>

          {accountState.dismissedIds.length > 0 ? (
            <Pressable
              onPress={() => {
                clearDismissed(accountId);
                setStatusMessage("Restored previously dismissed notifications.");
              }}
              className="flex-row items-center justify-center bg-bg-surface/40 border border-white/10 px-4 py-3.5 rounded-2xl active:bg-bg-surface/60"
            >
              <Text className="text-white font-sans font-medium text-[14px]">
                Restore Dismissed Notifications ({accountState.dismissedIds.length})
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => {
              resetPrefs(accountId);
              setStatusMessage("Notification settings reset to defaults.");
            }}
            className="flex-row items-center justify-center bg-bg-surface/25 border border-white/5 px-4 py-3.5 rounded-2xl active:bg-bg-surface/50"
          >
            <RotateCcw size={15} color="#9A8FB8" />
            <Text className="text-text-secondary font-sans font-medium text-[14px] ml-2">
              Reset to Defaults
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
