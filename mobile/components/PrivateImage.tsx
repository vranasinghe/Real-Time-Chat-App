import React from "react";
import { Platform } from "react-native";
import { Image, ImageProps } from "expo-image";
import { useAppStore } from "@/lib/store";
import { usePrivateMediaSource } from "@/lib/media";

/** An expo-image for a private /api/media file (chat photos, statuses). Handles every platform's auth. */
export function PrivateImage({ uri, ...props }: Omit<ImageProps, "source"> & { uri: string }) {
  const token = useAppStore(state => state.token);
  const source = usePrivateMediaSource(uri, token, () => props.onError?.({ error: "Could not download the file." }));
  return <Image {...props} source={source} cachePolicy="none" />;
}

// The radius means CSS pixels on web and pixels of the decoded photo on native, so the two need different numbers.
const BLUR = {
  tile: Platform.OS === "web" ? 14 : 40,
  full: Platform.OS === "web" ? 40 : 120,
};

/**
 * A private photo that is always blurred. Only what is drawn is blurred: the original file still reaches the device.
 * enforceEarlyResizing shrinks the photo before blurring on iOS; otherwise a large photo would stay recognisable.
 */
export function BlurredPrivateImage({ size, ...props }: Omit<React.ComponentProps<typeof PrivateImage>, "blurRadius"> & { size: keyof typeof BLUR }) {
  return <PrivateImage {...props} blurRadius={BLUR[size]} enforceEarlyResizing />;
}
