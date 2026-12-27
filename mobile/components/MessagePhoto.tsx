import React from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Image, ImageProps } from "expo-image";
import { PrivateImage } from "@/components/PrivateImage";
import { useChatPhoto } from "@/lib/media";
import type { Message } from "@/lib/types";

type Props = Omit<ImageProps, "source"> & {
  message: Message;
  /** The opened message (useReadMessage), or null if this device cannot open it */
  content: string | null;
};

/** A chat photo. Encrypted ones are downloaded locked and opened on this device. */
export function MessagePhoto({ message, content, ...props }: Props) {
  if (!message.encrypted) return <PrivateImage uri={message.body} {...props} />;
  return <EncryptedPhoto content={content} {...props} />;
}

function EncryptedPhoto({ content, ...props }: Omit<Props, "message">) {
  const { uri, failed } = useChatPhoto(content);
  if (uri) return <Image {...props} source={{ uri }} cachePolicy="none" />;
  return (
    <View style={[props.style, styles.placeholder]}>
      {failed ? <Text style={styles.text}>This photo can’t be opened on this device.</Text> : <ActivityIndicator color="#FFFFFF" accessibilityLabel="Loading photo" />}
    </View>
  );
}

const styles = StyleSheet.create({
  placeholder: { alignItems: "center", justifyContent: "center", padding: 16 },
  text: { color: "#FFFFFF", fontSize: 14, lineHeight: 20, textAlign: "center", fontFamily: "Inter_400Regular" },
});
