import { useEffect, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";

/**
 * Honors OS & browser reduced-motion accessibility preferences across native and web.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    let active = true;
    if (Platform.OS === "web" && typeof window !== "undefined" && typeof window.matchMedia === "function") {
      const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
      setReduced(mq.matches);
      const handler = (e: MediaQueryListEvent) => {
        if (active) setReduced(e.matches);
      };
      mq.addEventListener?.("change", handler);
      return () => {
        active = false;
        mq.removeEventListener?.("change", handler);
      };
    }

    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setReduced(Boolean(enabled));
      })
      .catch(() => {});

    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      if (active) setReduced(Boolean(enabled));
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, []);

  return reduced;
}
