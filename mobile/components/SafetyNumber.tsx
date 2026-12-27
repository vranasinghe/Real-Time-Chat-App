import React, { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { isVerified, type Partner, partnerStatus, safetyNumberWith, useEncryption } from "@/lib/e2ee";

type Props = { partner: Partner & { name: string }; onClose: () => void };

/** Lets two people check that nobody replaced a key between them. */
export function SafetyNumber({ partner, onClose }: Props) {
  const { userId, keys, trusted, setVerified } = useEncryption();
  const changed = partnerStatus({ trusted }, partner) === "changed";
  // While a new key waits to be accepted, compare that one: it is what the other person sees on their side.
  const number = useMemo(
    () => safetyNumberWith({ userId, keys, trusted: changed ? {} : trusted }, partner),
    [userId, keys, trusted, changed, partner]
  );
  const verified = !changed && isVerified({ trusted }, partner.id);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text accessibilityRole="header" style={styles.heading}>Safety number</Text>
      {number ? (
        <>
          <Text style={styles.text}>
            Ask {partner.name} to open this same screen, then compare the numbers in person or on a call. If they match, only the two of you can read this chat.
          </Text>
          <View style={styles.numbers} accessible accessibilityLabel={`Safety number ${number}`}>
            {number.split(" ").map((group, index) => <Text key={index} style={styles.group}>{group}</Text>)}
          </View>
          <Text style={styles.text}>If they are different, do not share anything private here.</Text>
          {!changed && (
            <Pressable accessibilityRole="button" onPress={() => setVerified(partner.id, !verified)} style={[styles.button, !verified && styles.primary]}>
              <Text style={styles.buttonText}>{verified ? "Remove verification" : "They match"}</Text>
            </Pressable>
          )}
        </>
      ) : (
        <Text style={styles.text}>There is no safety number yet. Both of you need to open the latest version of Dateza first.</Text>
      )}
      <Pressable accessibilityRole="button" onPress={onClose} style={styles.button}><Text style={styles.buttonText}>Close</Text></Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 14 },
  heading: { color: "#FFFFFF", fontSize: 21, fontWeight: "700" },
  text: { color: "#FFFFFF", fontSize: 15, lineHeight: 22 },
  numbers: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", backgroundColor: "#0E0720", borderRadius: 12, paddingVertical: 12 },
  group: { width: "33%", textAlign: "center", color: "#FFFFFF", fontSize: 19, lineHeight: 34, fontVariant: ["tabular-nums"] },
  button: { minHeight: 46, alignItems: "center", justifyContent: "center", borderRadius: 12, padding: 11, backgroundColor: "#382850" },
  primary: { backgroundColor: "#7C5CFF" },
  buttonText: { color: "#FFFFFF", fontSize: 15, fontWeight: "600" },
});
